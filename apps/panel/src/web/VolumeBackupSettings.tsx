import { useId, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, Download, HardDrive, Trash2, XCircle } from 'lucide-react';
import type { Service } from '../shared/types.js';
import type { VolumeBackup, VolumeBackupSettings as Settings, VolumeRestore } from '../shared/volume-backups.js';
import { api } from './api.js';
import { BackupDestinationForm, BackupScheduleForm, computeFileSha256 } from './BackupSettings.js';
import { FeatureError, FeatureLoading } from './feature-ui.js';
import { ConfirmDialog, FileDropzone } from './ui/index.js';

export function VolumeBackupSettings({service,canWrite,admin=false}:{service:Service;canWrite:boolean;admin?:boolean}) {
  const id=useId(),mounts=(service.mounts??[]).filter(mount=>mount.type==='volume'&&!mount.readOnly);
  const [selection,setSelection]=useState('');
  const target=mounts.some(mount=>mount.target===selection)?selection:mounts[0]?.target;
  return <div className="database-backups">
    <section className="backup-section">
      <div className="backup-heading"><HardDrive size={19} aria-hidden="true"/><h2>Volume backups</h2></div>
      <p>Back up a writable application volume, up to 2 GiB. The application stops during capture and resumes with its previous replica count. Only the selected volume is included.</p>
      <p className="feature-helper">Database data and panel configuration have separate backup procedures. Keep a copy outside this server to protect against server or disk loss. Hard links, special files and symbolic links that leave their directory are unsupported.</p>
      {target?<><label htmlFor={`${id}-mount`}>Application volume</label><select id={`${id}-mount`} name="mountTarget" value={target} onChange={event=>setSelection(event.target.value)}>{mounts.map(mount=><option key={mount.target} value={mount.target}>{mount.name} - {mount.target}</option>)}</select></>:<p>Add a writable named volume in Storage before creating a volume backup. Bind mounts and configuration files are excluded.</p>}
    </section>
    {target?<SelectedVolumeBackups key={`${service.id}:${target}`} service={service} mountTarget={target} canWrite={canWrite} admin={admin}/>:null}
  </div>;
}

function SelectedVolumeBackups({service,mountTarget,canWrite,admin}:{service:Service;mountTarget:string;canWrite:boolean;admin:boolean}) {
  const id=useId(),client=useQueryClient(),[name,setName]=useState('');
  const [confirmation,setConfirmation]=useState<{restore:VolumeRestore;action:'commit'|'rollback'}|null>(null);
  const [deletingBackup,setDeletingBackup]=useState<VolumeBackup|null>(null);
  const [verifyState,setVerifyState]=useState<{fileName:string;size:number;sha256:string;matchedBackup:VolumeBackup|null}|null>(null);
  const [verifying,setVerifying]=useState(false);
  const [verifyError,setVerifyError]=useState<string|null>(null);
  const prefix=`/services/${encodeURIComponent(service.id)}`;
  const history=useQuery({queryKey:['volume-backups',service.id],queryFn:()=>api<{backups:VolumeBackup[]}>(`${prefix}/volume-backups`),refetchInterval:5000});
  const settings=useQuery({queryKey:['volume-backup-settings',service.id],queryFn:()=>api<{settings:Settings[]}>(`${prefix}/volume-backup-settings`)});
  const restores=useQuery({queryKey:['volume-restores',service.id],queryFn:()=>api<{restores:VolumeRestore[]}>(`${prefix}/volume-restores`),refetchInterval:3000});
  const refresh=()=>{for(const key of ['volume-backups','volume-restores','service'])void client.invalidateQueries({queryKey:[key,service.id]});};
  const create=useMutation({mutationFn:()=>api(`${prefix}/volume-backups`,{method:'POST',body:{mountTarget,...(name.trim()?{name:name.trim()}:{})},idempotent:true}),onSuccess:()=>{setName('');refresh();}});
  const prepare=useMutation({mutationFn:(backupId:string)=>api(`${prefix}/volume-backups/${encodeURIComponent(backupId)}/restore`,{method:'POST',body:{},idempotent:true}),onSuccess:refresh});
  const reconcile=useMutation({mutationFn:(backupId:string)=>api<{phase:string}>(`${prefix}/volume-backups/${encodeURIComponent(backupId)}/recover`,{method:'POST',body:{}}),onSuccess:refresh});
  const remove=useMutation({mutationFn:(backupId:string)=>api(`${prefix}/volume-backups/${encodeURIComponent(backupId)}`,{method:'DELETE'}),onSuccess:()=>{setDeletingBackup(null);refresh();}});
  const change=useMutation({mutationFn:(value:{restoreId:string;action:'commit'|'rollback'|'cancel'})=>api(`${prefix}/volume-restores/${encodeURIComponent(value.restoreId)}/${value.action}`,{method:'POST',body:value.action==='cancel'?{}:{confirm:true}}),onSuccess:()=>{setConfirmation(null);refresh();}});
  const activeBackup=history.data?.backups.some(backup=>['queued','running'].includes(backup.status))??false;
  const activeRestore=restores.data?.restores.some(restore=>['preparing','prepared','switching','rolling_back','needs_review'].includes(restore.phase))??false;
  const busy=create.isPending||prepare.isPending||change.isPending||reconcile.isPending||remove.isPending;
  const selectedSettings=settings.data?.settings.find(value=>value.mountTarget===mountTarget);
  const selectedBackups=history.data?.backups.filter(backup=>backup.mountTarget===mountTarget)??[];
  const selectedRestores=restores.data?.restores.filter(restore=>restore.mountTarget===mountTarget)??[];

  const handleVerifyArchive = async (file: File) => {
    setVerifyError(null);
    if (file.size === 0 || file.size > 2 * 1024 ** 3) {
      setVerifyState(null);
      setVerifyError('Choose a non-empty .tar or .tar.gz archive up to 2 GiB.');
      return;
    }
    setVerifying(true);
    try {
      const sha256 = await computeFileSha256(file);
      const matchedBackup = selectedBackups.find((backup) => backup.status === 'succeeded' && backup.sha256 === sha256) ?? null;
      setVerifyState({ fileName: file.name, size: file.size, sha256, matchedBackup });
    } catch {
      setVerifyError('Could not read the selected archive.');
    } finally {
      setVerifying(false);
    }
  };

  return <>
    {canWrite?<section className="backup-section"><form method="post" action={`/api/v1${prefix}/volume-backups`} aria-labelledby={`${id}-manual`} onSubmit={event=>{event.preventDefault();create.mutate();}}>
      <h3 id={`${id}-manual`}>Manual volume backup</h3>
      <label htmlFor={`${id}-name`}>Backup name (optional)</label><input id={`${id}-name`} name="name" maxLength={100} value={name} onChange={event=>setName(event.target.value)}/>
      <p className="feature-helper">The deployed mount at {mountTarget} is used. Save and deploy any pending storage changes first.</p>
      <button className="button button-primary" type="submit" disabled={busy||activeBackup||activeRestore||service.deployedRevision===null}>{create.isPending?'Queuing backup':'Create volume backup'}</button>
      {create.isSuccess?<p role="status">Volume backup queued. Its result will appear below.</p>:null}<FeatureError error={create.error}/>
    </form></section>:null}
    <BackupDestinationForm serviceId={service.id} mountTarget={mountTarget} canWrite={canWrite} admin={admin}/>
    {selectedSettings?<BackupScheduleForm serviceId={service.id} mountTarget={mountTarget} settings={selectedSettings} canWrite={canWrite}/>:settings.isPending?<FeatureLoading label="Loading volume backup settings"/>:null}
    <section className="backup-section" aria-labelledby={`${id}-history`}><h3 id={`${id}-history`}>Volume backup history</h3>
      {history.isPending?<FeatureLoading label="Loading volume backups"/>:selectedBackups.length?<ul className="backup-history">{selectedBackups.map(backup=><li key={backup.id}>
        <div className="detail-row"><strong>{backup.name}</strong><span>{backup.deletionPending?'deletion pending':backup.status}</span></div>
        <p className="feature-helper"><time dateTime={backup.createdAt}>{new Date(backup.createdAt).toLocaleString()}</time> - {backup.trigger} - {backup.destination==='s3'?'S3 storage':'This server'}{backup.size!==null?` - ${(backup.size/1024/1024).toFixed(2)} MiB`:''}</p>
        {backup.error?<p>{backup.error}</p>:null}
        {canWrite&&backup.status==='succeeded'&&!backup.deletionPending?<button className="button button-small" type="button" disabled={busy||activeBackup||activeRestore} onClick={()=>prepare.mutate(backup.id)}>Prepare restore</button>:null}
        {canWrite&&backup.status==='succeeded'&&!backup.deletionPending?<a className="button button-small" href={`/api/v1${prefix}/volume-backups/${encodeURIComponent(backup.id)}/download`} download><Download size={15} aria-hidden="true"/>Download volume backup</a>:null}
        {canWrite&&['running','failed'].includes(backup.status)&&!backup.deletionPending?<button className="button button-small" type="button" disabled={busy} onClick={()=>reconcile.mutate(backup.id)}>Check backup recovery</button>:null}
        {canWrite&&['succeeded','failed'].includes(backup.status)?<button className="button button-small" type="button" disabled={busy||activeRestore} onClick={()=>setDeletingBackup(backup)}><Trash2 size={15} aria-hidden="true"/>{backup.deletionPending?'Retry deletion':'Delete'}</button>:null}
      </li>)}</ul>:<p>No backups for this volume yet.</p>}
      {reconcile.isSuccess?<p role="status">Backup recovery checked. Review its result and the application status before starting another operation.</p>:null}
      <FeatureError error={history.error||settings.error||prepare.error||reconcile.error||remove.error}/>
    </section>

    <section className="backup-section" aria-labelledby={`${id}-verify`}>
      <h3 id={`${id}-verify`}>Verify downloaded archive</h3>
      <p className="feature-helper">
        Verify a downloaded volume archive (.tar or .tar.gz) locally against recorded SHA-256 digests before off-host
        storage. Volume restores stage from verified backups in the history above.
      </p>
      <div className="backup-verify-box">
        <FileDropzone
          accept=".tar,.tar.gz,.tgz,application/gzip,application/x-tar"
          label={verifyState ? `${verifyState.fileName} (${verifyState.size} B)` : 'Drop a downloaded volume archive here to check SHA-256'}
          hint="Computed locally in your browser without uploading the archive."
          buttonLabel={verifyState ? 'Check another file' : 'Select archive'}
          hasValue={Boolean(verifyState)}
          busy={verifying}
          error={verifyError}
          onSelectFile={(file) => void handleVerifyArchive(file)}
          onRemove={() => {
            setVerifyState(null);
            setVerifyError(null);
          }}
        />
        {verifyState ? (
          <div
            role="status"
            className={verifyState.matchedBackup ? 'backup-test-result is-ok' : 'backup-test-result'}
          >
            {verifyState.matchedBackup ? (
              <CheckCircle2 size={15} aria-hidden="true" />
            ) : (
              <XCircle size={15} aria-hidden="true" />
            )}
            <span>
              {verifyState.matchedBackup
                ? `Checksum verified: matches "${verifyState.matchedBackup.name}" (SHA-256 ${verifyState.sha256.slice(0, 16)}...).`
                : `SHA-256 ${verifyState.sha256} does not match any recorded backup for ${mountTarget}.`}
            </span>
          </div>
        ) : null}
      </div>
    </section>

    <section className="backup-section" aria-labelledby={`${id}-restores`}><h3 id={`${id}-restores`}>Volume restore history</h3>
      <p>Preparation validates the archive in a new volume. Switching stops the application briefly. The original volume is retained for rollback.</p>
      {restores.isPending?<FeatureLoading label="Loading volume restores"/>:selectedRestores.length?<ul className="backup-history">{selectedRestores.map(restore=><li key={restore.id}>
        <div className="detail-row"><strong>{restore.mountTarget}</strong><span>{restore.phase}</span></div>
        <p className="feature-helper"><time dateTime={restore.updatedAt}>{new Date(restore.updatedAt).toLocaleString()}</time></p>{restore.error?<p>{restore.error}</p>:null}
        {canWrite&&['prepared','switching'].includes(restore.phase)?<button className="button button-primary" type="button" disabled={busy} onClick={()=>setConfirmation({restore,action:'commit'})}>{restore.phase==='switching'?'Resume volume switch':'Switch to restored volume'}</button>:null}
        {canWrite&&['prepared','failed'].includes(restore.phase)?<button className="button" type="button" disabled={busy} onClick={()=>change.mutate({restoreId:restore.id,action:'cancel'})}>Cancel prepared restore</button>:null}
        {canWrite&&['completed','rolling_back','needs_review'].includes(restore.phase)?<button className="button" type="button" disabled={busy||activeBackup} onClick={()=>setConfirmation({restore,action:'rollback'})}>Roll back volume</button>:null}
      </li>)}</ul>:<p>No volume restore operations yet.</p>}
      {confirmation?<form key={`${confirmation.restore.id}:${confirmation.action}`} method="post" action={`/api/v1${prefix}/volume-restores/${encodeURIComponent(confirmation.restore.id)}/${confirmation.action}`} aria-labelledby={`${id}-confirm`} onSubmit={event=>{event.preventDefault();change.mutate({restoreId:confirmation.restore.id,action:confirmation.action});}}>
        <h3 id={`${id}-confirm`}>{confirmation.action==='commit'?'Confirm volume switch':'Confirm volume rollback'}</h3>
        <p>{confirmation.action==='commit'?'The application will use the restored data. The current volume will be retained.':'The application will use the original volume. Changes written to the restored volume will remain there.'}</p>
        <div className="backup-toggle"><input id={`${id}-confirmed`} name="confirm" type="checkbox" required/><label htmlFor={`${id}-confirmed`}>I understand that the application will stop briefly and its active data will change.</label></div>
        <button className="button button-primary" type="submit" disabled={busy}>{change.isPending?'Applying volume change':confirmation.action==='commit'?'Confirm switch':'Confirm rollback'}</button>
        <button className="button" type="button" disabled={busy} onClick={()=>setConfirmation(null)}>Keep current volume</button>
      </form>:null}
      <FeatureError error={restores.error||change.error}/>
    </section>

    <ConfirmDialog
      open={Boolean(deletingBackup)}
      variant="danger"
      title="Delete volume backup"
      description={
        deletingBackup
          ? `Delete volume archive "${deletingBackup.name}" from its storage destination? This cannot be undone.`
          : ''
      }
      confirmLabel="Delete volume backup"
      busy={remove.isPending}
      onConfirm={() => {
        if (deletingBackup) remove.mutate(deletingBackup.id);
      }}
      onClose={() => setDeletingBackup(null)}
    />
  </>;
}
