import { createHash } from 'node:crypto';
import { posix } from 'node:path';
import { PassThrough, Transform, type Readable } from 'node:stream';
import { createGunzip } from 'node:zlib';
import { Parser } from 'tar';

export const MAX_VOLUME_ARCHIVE_BYTES = 2 * 1024 * 1024 * 1024;
export interface VolumeArchiveEntry {path:string;type:'File'|'Directory'|'SymbolicLink';size:number;mode:number;uid:number;gid:number;mtime:number;sha256:string|null;linkpath:string|null}
export interface VolumeArchiveManifest {version:1;entries:VolumeArchiveEntry[]}

function safePath(value:string):string {
  if(value.length>4096||/[\\\x00-\x1f\x7f]/.test(value)||value.startsWith('/')||/^[a-z]:/i.test(value))throw new Error('The volume archive contains an unsafe path.');
  const path=value.replace(/^(?:\.\/)+/,'').replace(/\/+$/,'');
  if(path==='.'||path==='')return '';
  const parts=path.split('/');
  if(parts.length>64||parts.some(part=>!part||part==='.'||part==='..'))throw new Error('The volume archive contains an unsafe path.');
  return path;
}

/**
 * Unwrap a raw tar or gzip-compressed tar stream while enforcing a strict 2 GiB
 * uncompressed byte limit to protect against gzip bombs.
 */
export function openVolumeTarStream(input: Readable, maxUncompressedBytes = MAX_VOLUME_ARCHIVE_BYTES): Readable {
  let started = false;
  let decided = false;
  let head = Buffer.alloc(0);
  let rawBytes = 0;
  let inflatedBytes = 0;
  let gunzip: ReturnType<typeof createGunzip> | null = null;
  let pendingError: Error | null = null;

  const out = new PassThrough();
  const baseRead = out._read.bind(out);

  const fail = (err: Error) => {
    input.destroy();
    gunzip?.destroy();
    if (!started) {
      pendingError = err;
      return;
    }
    if (!out.destroyed) out.destroy(err);
  };

  input.pause();
  input.on('error', (err) => fail(err instanceof Error ? err : new Error('Volume archive stream failed.')));

  const forwardTarChunk = (chunk: Buffer) => {
    inflatedBytes += chunk.length;
    if (inflatedBytes > maxUncompressedBytes) {
      fail(new Error('Volume archive exceeds 2 GiB uncompressed limit.'));
      return false;
    }
    return out.write(chunk);
  };

  const decide = (buf: Buffer) => {
    decided = true;
    const isGzip = buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b;
    if (isGzip) {
      gunzip = createGunzip();
      gunzip.on('error', (err) => fail(err instanceof Error ? err : new Error('Invalid gzip volume archive.')));
      gunzip.on('data', (chunk: Buffer) => {
        if (!forwardTarChunk(chunk)) gunzip?.pause();
      });
      out.on('drain', () => gunzip?.resume());
      gunzip.once('end', () => { if (!out.destroyed) out.end(); });
      if (!gunzip.write(buf)) input.pause();
      gunzip.on('drain', () => input.resume());
    } else {
      out.on('drain', () => input.resume());
      if (!forwardTarChunk(buf)) input.pause();
    }
  };

  const start = () => {
    if (started) return;
    started = true;
    if (pendingError) {
      if (!out.destroyed) out.destroy(pendingError);
      return;
    }
    input.on('data', (chunk: Buffer) => {
      rawBytes += chunk.length;
      if (rawBytes > maxUncompressedBytes) {
        fail(new Error('Volume archive exceeds 2 GiB.'));
        return;
      }
      if (!decided) {
        head = Buffer.concat([head, chunk]);
        if (head.length >= 2) {
          const buf = head;
          head = Buffer.alloc(0);
          decide(buf);
        }
        return;
      }
      if (gunzip) {
        if (!gunzip.write(chunk)) input.pause();
      } else if (!forwardTarChunk(chunk)) {
        input.pause();
      }
    });
    input.once('end', () => {
      if (!decided) {
        if (head.length > 0) {
          decide(head);
          head = Buffer.alloc(0);
        } else {
          out.end();
          return;
        }
      }
      if (gunzip) gunzip.end();
      else if (!out.destroyed) out.end();
    });
    input.resume();
  };

  out._read = (size: number) => {
    start();
    baseRead(size);
  };

  out.once('close', () => {
    input.destroy();
    gunzip?.destroy();
  });

  return out;
}

/** Validate raw .tar or gzip-compressed .tar.gz before extracting into a fresh volume. */
export async function inspectVolumeArchive(input:Readable):Promise<VolumeArchiveManifest> {
  const entries:VolumeArchiveEntry[]=[],seen=new Set<string>();let total=0;
  const tarStream = openVolumeTarStream(input, MAX_VOLUME_ARCHIVE_BYTES);
  const parser=new Parser({strict:true,maxMetaEntrySize:16*1024,noResume:true,onReadEntry(entry){
    try {
      if(!['File','Directory','SymbolicLink'].includes(entry.type)||entry.invalid||entry.unsupported)throw new Error('Volume archives support regular files, directories and confined relative symbolic links only.');
      const path=safePath(entry.path),canonical=path.normalize('NFC');
      if(!path&&entry.type!=='Directory'||seen.has(canonical)||entries.length>=50_000)throw new Error('The volume archive contains duplicate paths or too many entries.');
      seen.add(canonical);
      if(!Number.isSafeInteger(entry.size)||entry.size<0||(total+=entry.size)>MAX_VOLUME_ARCHIVE_BYTES||!Number.isInteger(entry.mode)||entry.mode!&~0o1777)throw new Error('The volume archive contains unsupported size or permissions.');
      if(!Number.isSafeInteger(entry.uid)||!Number.isSafeInteger(entry.gid)||entry.uid!<0||entry.gid!<0||entry.uid!>0x7fffffff||entry.gid!>0x7fffffff)throw new Error('The volume archive contains unsupported ownership.');
      const linkpath=entry.type==='SymbolicLink'?entry.linkpath??'':null;
      if(linkpath!==null&&(!linkpath||linkpath.startsWith('/')||/[\\\x00-\x1f\x7f]/.test(linkpath)||linkpath.split('/').some(part=>part==='..')||/^[a-z]:/i.test(linkpath)))throw new Error('Symbolic links must use relative targets without parent traversal.');
      const item:VolumeArchiveEntry={path,type:entry.type as VolumeArchiveEntry['type'],size:entry.size,mode:entry.mode!,uid:entry.uid!,gid:entry.gid!,mtime:Math.floor((entry.mtime?.getTime()??0)/1000),sha256:null,linkpath};
      const hash=createHash('sha256');entry.on('data',(chunk:Buffer)=>hash.update(chunk));entry.on('end',()=>{if(item.type==='File')item.sha256=hash.digest('hex');});entries.push(item);entry.resume();
    } catch(error) {parser.abort(error as Error);}
  }});
  try {
    await new Promise<void>((resolve,reject)=>{
      parser.once('error',reject);parser.once('end',resolve);tarStream.once('error',error=>parser.abort(error));
      tarStream.on('data',(chunk:Buffer)=>{
        if(!parser.write(chunk))tarStream.pause();
      });parser.on('drain',()=>tarStream.resume());tarStream.once('end',()=>parser.end());
    });
    const links=new Set(entries.filter(entry=>entry.type==='SymbolicLink').map(entry=>entry.path.normalize('NFC')));
    for(const entry of entries) {
      let parent=posix.dirname(entry.path);
      while(parent!=='.'&&parent!=='/') {if(links.has(parent.normalize('NFC')))throw new Error('Archive entries cannot be written through a symbolic link.');parent=posix.dirname(parent);}
    }
    if(!entries.length)throw new Error('The volume archive has no directory or file entries.');
    return {version:1,entries:entries.sort((a,b)=>a.path.localeCompare(b.path,'en'))};
  } finally {tarStream.destroy();input.destroy();}
}

export function volumeManifestsMatch(expected:VolumeArchiveManifest,actual:VolumeArchiveManifest):boolean {
  // Alpine tar restores regular-file times; directory/link times are not portable.
  const normalize=(manifest:VolumeArchiveManifest)=>manifest.entries.map(entry=>entry.type==='File'?entry:{...entry,mtime:0});
  return JSON.stringify(normalize(expected))===JSON.stringify(normalize(actual));
}
export { Transform };
