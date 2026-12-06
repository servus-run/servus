#!/usr/bin/env node
import { createHash, randomBytes } from 'node:crypto';
import { chownSync, existsSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import Database from 'better-sqlite3';

function parseArgs(argv) {
  let dataDir = process.env.PANEL_DATA_DIR || '';
  let allowNonRoot = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--data-dir' && argv[i + 1]) {
      dataDir = argv[++i];
    } else if (arg.startsWith('--data-dir=')) {
      dataDir = arg.slice('--data-dir='.length);
    } else if (arg === '--allow-non-root') {
      allowNonRoot = true;
    } else if (arg === '--help' || arg === '-h') {
      console.log('Usage: break-glass-login.mjs [--data-dir <path>]');
      process.exit(0);
    }
  }
  return { dataDir, allowNonRoot };
}

function resolveDataDir(explicit) {
  if (explicit) return resolve(explicit);
  for (const candidate of ['/var/lib/servus', '/var/lib/panel', '/var/lib/servus/panel', '.data']) {
    if (existsSync(join(candidate, 'panel.sqlite'))) return resolve(candidate);
  }
  return resolve('/var/lib/servus');
}

const { dataDir: rawDir, allowNonRoot } = parseArgs(process.argv.slice(2));
const uid = typeof process.getuid === 'function' ? process.getuid() : -1;
const allowTestNonRoot = allowNonRoot && process.env.NODE_ENV === 'test';
if (uid !== 0 && !allowTestNonRoot) {
  console.error('Error: servus-recovery-login must be run as root over SSH (uid 0).');
  process.exit(1);
}

const dataDir = resolveDataDir(rawDir);
const panelDbPath = join(dataDir, 'panel.sqlite');
if (!existsSync(panelDbPath)) {
  console.error(`Error: panel database not found at ${panelDbPath}.`);
  process.exit(1);
}

const panelStat = statSync(panelDbPath);
let hasAdmin = false;
const panelDb = new Database(panelDbPath, { readonly: true, fileMustExist: true });
try {
  const row = panelDb.prepare("SELECT count(*) AS count FROM users WHERE role='admin'").get();
  hasAdmin = Boolean(row && Number(row.count) > 0);
} finally {
  panelDb.close();
}

if (!hasAdmin) {
  console.error('Error: initial Servus account setup has not been completed yet. Connect an account at https://app.servus.run first.');
  process.exit(1);
}

const rawToken = `sbg_${randomBytes(24).toString('base64url')}`;
const tokenHash = createHash('sha256').update(rawToken).digest('hex');
const now = Date.now();
const createdAt = new Date(now).toISOString();
const expiresAt = new Date(now + 5 * 60_000).toISOString();

const extrasDbPath = join(dataDir, 'workspace-extras.sqlite');
const extrasDb = new Database(extrasDbPath);
try {
  extrasDb.pragma('journal_mode = WAL');
  extrasDb.pragma('busy_timeout = 3000');
  extrasDb.exec(`
    CREATE TABLE IF NOT EXISTS break_glass_tokens (
      token_hash TEXT PRIMARY KEY,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      used_at TEXT
    );
  `);
  extrasDb.prepare('DELETE FROM break_glass_tokens WHERE expires_at <= ?').run(createdAt);
  extrasDb
    .prepare('INSERT INTO break_glass_tokens(token_hash, created_by, created_at, expires_at) VALUES(?,?,?,?)')
    .run(tokenHash, `ssh-uid-${uid}`, createdAt, expiresAt);
} finally {
  extrasDb.close();
}

if (uid === 0) {
  for (const suffix of ['', '-wal', '-shm']) {
    const file = `${extrasDbPath}${suffix}`;
    if (existsSync(file)) {
      try {
        chownSync(file, panelStat.uid, panelStat.gid);
      } catch {
        // Ignore if filesystem does not support chown
      }
    }
  }
}

console.log('Servus Emergency Break-Glass Login Token (valid for 5 minutes, single-use):');
console.log(rawToken);
console.log(`Expires at: ${expiresAt}`);
console.log('Open your Servus login screen -> Emergency SSH root recovery and paste this token.');
