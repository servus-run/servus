import { useId, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowUpRight,
  CheckCircle2,
  Clock3,
  Database,
  Download,
  HardDrive,
  PlugZap,
  RotateCcw,
  ShieldCheck,
  Trash2,
  XCircle,
} from "lucide-react";
import type { BackupRetentionPolicy, DatabaseBackup, DatabaseBackupSettings } from "../shared/backups.js";
import type { BackupStorageProfile, BackupStorageSelection } from "../shared/storage-target.js";
import type { Service } from "../shared/types.js";
import { api, errorMessage } from "./api.js";
import { CronScheduleField, inspectCronSchedule } from "./CronScheduleField.js";
import { FeatureError, FeatureLoading } from "./feature-ui.js";
import { ConfirmDialog, Switch } from "./ui/index.js";
import "./backups.css";

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

/** Compute hex SHA-256 over a File in bounded chunks so large archives do not exhaust memory. */
export async function computeFileSha256(file: File): Promise<string> {
  if (file.size <= 32 * 1024 * 1024 && typeof crypto !== "undefined" && crypto.subtle) {
    const buf = await file.arrayBuffer();
    const hash = await crypto.subtle.digest("SHA-256", buf);
    return Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, "0")).join("");
  }
  const h = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
  const w = new Uint32Array(64);
  const block = new Uint8Array(64);
  let blockLen = 0;
  const compress = (bytes: Uint8Array, offset: number) => {
    for (let i = 0; i < 16; i++) {
      const idx = offset + i * 4;
      w[i] = ((bytes[idx]! << 24) | (bytes[idx + 1]! << 16) | (bytes[idx + 2]! << 8) | bytes[idx + 3]!) >>> 0;
    }
    for (let i = 16; i < 64; i++) {
      const s0 = ((w[i - 15]! >>> 7) | (w[i - 15]! << 25)) ^ ((w[i - 15]! >>> 18) | (w[i - 15]! << 14)) ^ (w[i - 15]! >>> 3);
      const s1 = ((w[i - 2]! >>> 17) | (w[i - 2]! << 15)) ^ ((w[i - 2]! >>> 19) | (w[i - 2]! << 13)) ^ (w[i - 2]! >>> 10);
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) >>> 0;
    }
    let a = h[0]!, b = h[1]!, c = h[2]!, d = h[3]!, e = h[4]!, f = h[5]!, g = h[6]!, hh = h[7]!;
    for (let i = 0; i < 64; i++) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const temp1 = (hh + S1 + ch + SHA256_K[i]! + w[i]!) >>> 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;
      hh = g; g = f; f = e; e = (d + temp1) >>> 0; d = c; c = b; b = a; a = (temp1 + temp2) >>> 0;
    }
    h[0] = (h[0]! + a) >>> 0; h[1] = (h[1]! + b) >>> 0; h[2] = (h[2]! + c) >>> 0; h[3] = (h[3]! + d) >>> 0;
    h[4] = (h[4]! + e) >>> 0; h[5] = (h[5]! + f) >>> 0; h[6] = (h[6]! + g) >>> 0; h[7] = (h[7]! + hh) >>> 0;
  };
  const chunkSize = 2 * 1024 * 1024;
  for (let pos = 0; pos < file.size; pos += chunkSize) {
    const chunk = new Uint8Array(await file.slice(pos, pos + chunkSize).arrayBuffer());
    let i = 0;
    if (blockLen > 0) {
      const take = Math.min(64 - blockLen, chunk.length);
      block.set(chunk.subarray(0, take), blockLen);
      blockLen += take;
      i += take;
      if (blockLen === 64) {
        compress(block, 0);
        blockLen = 0;
      }
    }
    while (i + 64 <= chunk.length) {
      compress(chunk, i);
      i += 64;
    }
    if (i < chunk.length) {
      block.set(chunk.subarray(i), 0);
      blockLen = chunk.length - i;
    }
  }
  block[blockLen++] = 0x80;
  if (blockLen > 56) {
    block.fill(0, blockLen, 64);
    compress(block, 0);
    blockLen = 0;
  }
  block.fill(0, blockLen, 56);
  const bitLen = BigInt(file.size) * 8n;
  new DataView(block.buffer).setBigUint64(56, bitLen, false);
  compress(block, 0);
  return Array.from(h, (v) => v.toString(16).padStart(8, "0")).join("");
}

export function BackupSettings({
  service,
  canWrite = true,
  admin = false,
  onRestoreBackup,
}: {
  service: Service;
  canWrite?: boolean;
  admin?: boolean;
  onRestoreBackup?: (backup: DatabaseBackup) => void;
}) {
  const id = useId();
  const client = useQueryClient();
  const [name, setName] = useState("");
  const [deletingBackup, setDeletingBackup] = useState<DatabaseBackup | null>(null);
  const prefix = `/services/${encodeURIComponent(service.id)}`;
  const history = useQuery({
    queryKey: ["database-backups", service.id],
    queryFn: () => api<{ backups: DatabaseBackup[] }>(`${prefix}/backups`),
    refetchInterval: 5000,
  });
  const settings = useQuery({
    queryKey: ["database-backup-settings", service.id],
    queryFn: () => api<{ settings: DatabaseBackupSettings }>(`${prefix}/backup-settings`),
  });
  const create = useMutation({
    mutationFn: () =>
      api(`${prefix}/backups`, {
        method: "POST",
        body: name.trim() ? { name: name.trim() } : {},
        idempotent: true,
      }),
    onSuccess: () => {
      setName("");
      void client.invalidateQueries({ queryKey: ["database-backups", service.id] });
    },
  });
  const remove = useMutation({
    mutationFn: (backupId: string) => api(`${prefix}/backups/${encodeURIComponent(backupId)}`, { method: "DELETE" }),
    onSuccess: () => {
      setDeletingBackup(null);
      void client.invalidateQueries({ queryKey: ["database-backups", service.id] });
    },
  });
  if (!["postgres", "mariadb", "redis", "mysql", "mongodb"].includes(service.kind ?? "")) {
    return <p>Backups are available for managed databases.</p>;
  }
  const active = history.data?.backups.some((backup) => ["queued", "running"].includes(backup.status)) ?? false;
  return (
    <div className="database-backups">
      <section className="backup-section">
        <div className="backup-overview">
          <div>
            <h2>Database backups</h2>
          </div>
          <span className="backup-status">
            <span className={settings.data?.settings.enabled ? "backup-status-dot active" : "backup-status-dot"} />
            {settings.data?.settings.enabled ? "Schedule enabled" : "Manual backups"}
          </span>
        </div>
        <p className="feature-helper">
          Save database exports to this server, Amazon S3, Cloudflare R2, SFTP, FTP, Google Drive or Dropbox. Keep a copy
          outside this server to protect against disk loss.
        </p>
        <div className="backup-summary">
          <div>
            <HardDrive size={17} aria-hidden="true" />
            <span>
              Database data only
              <small>Up to 2 GiB per backup</small>
            </span>
          </div>
          <div>
            <ShieldCheck size={17} aria-hidden="true" />
            <span>
              {settings.data?.settings.encrypted ? "Encryption enabled" : "Encryption optional"}
              <small>AES-256-GCM at rest</small>
            </span>
          </div>
          <div>
            <Clock3 size={17} aria-hidden="true" />
            <span>
              UTC schedules
              <small>One backup at a time</small>
            </span>
          </div>
        </div>
        {canWrite ? (
          <form
            method="post"
            action={`/api/v1${prefix}/backups`}
            aria-labelledby={`${id}-manual`}
            onSubmit={(event) => {
              event.preventDefault();
              create.mutate();
            }}
          >
            <h3 id={`${id}-manual`}>Manual backup</h3>
            <label htmlFor={`${id}-name`}>Backup name (optional)</label>
            <input
              id={`${id}-name`}
              name="name"
              value={name}
              maxLength={100}
              onChange={(event) => setName(event.target.value)}
              placeholder="Before application update"
            />
            <p className="feature-helper">A name is generated if you leave this empty.</p>
            <button
              className="button button-primary"
              type="submit"
              disabled={create.isPending || active || service.deployedRevision === null}
            >
              {create.isPending ? "Queuing backup" : active ? "Backup in progress" : "Create backup"}
            </button>
            {create.isSuccess ? <p role="status">Backup queued. Its result will appear below.</p> : null}
          </form>
        ) : null}
        <FeatureError error={create.error || history.error || settings.error} />
      </section>
      <DatabaseBackupDestination serviceId={service.id} canWrite={canWrite} admin={admin} />
      {settings.data ? (
        <BackupScheduleForm serviceId={service.id} settings={settings.data.settings} canWrite={canWrite} />
      ) : settings.isPending ? (
        <FeatureLoading label="Loading backup settings" />
      ) : null}
      <section className="backup-section" aria-labelledby={`${id}-history`}>
        <h3 id={`${id}-history`}>Backup history</h3>
        {history.isPending ? (
          <FeatureLoading label="Loading backups" />
        ) : history.data?.backups.length ? (
          <ul className="backup-history">
            {history.data.backups.map((backup) => (
              <li key={backup.id}>
                <div className="detail-row">
                  <strong>{backup.name}</strong>
                  <span>{backup.status}</span>
                </div>
                <p className="feature-helper">
                  <time dateTime={backup.createdAt}>{new Date(backup.createdAt).toLocaleString()}</time> -{" "}
                  {backup.trigger} - {backup.destination === "s3" ? "Remote storage" : "This server"}
                  {backup.encrypted ? " - Encrypted" : ""}
                  {backup.size !== null ? ` - ${(backup.size / 1024 / 1024).toFixed(2)} MiB` : ""}
                </p>
                {backup.error ? <p>{backup.error}</p> : null}
                {canWrite && backup.status === "succeeded" && onRestoreBackup ? (
                  <button
                    className="button button-small"
                    type="button"
                    disabled={service.deployedRevision === null}
                    onClick={() => onRestoreBackup(backup)}
                  >
                    <RotateCcw size={15} aria-hidden="true" /> Restore
                  </button>
                ) : null}
                {canWrite && backup.status === "succeeded" ? (
                  <a className="button button-small" href={`/api/v1${prefix}/backups/${backup.id}/download`} download>
                    <Download size={15} aria-hidden="true" /> Download
                  </a>
                ) : null}
                {canWrite && ["succeeded", "failed"].includes(backup.status) ? (
                  <button className="button button-small" type="button" onClick={() => setDeletingBackup(backup)}>
                    <Trash2 size={15} aria-hidden="true" /> Delete
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
        ) : (
          <div className="backup-empty">
            <Database size={24} aria-hidden="true" />
            <h3>Your first recovery point starts here</h3>
            <p>Create a manual backup to verify storage, then enable a schedule.</p>
          </div>
        )}
        <FeatureError error={remove.error} />
      </section>

      <ConfirmDialog
        open={Boolean(deletingBackup)}
        variant="danger"
        title="Delete database backup"
        description={
          deletingBackup
            ? `Delete "${deletingBackup.name}" from its storage destination? This cannot be undone.`
            : ""
        }
        confirmLabel="Delete backup"
        busy={remove.isPending}
        onConfirm={() => {
          if (deletingBackup) remove.mutate(deletingBackup.id);
        }}
        onClose={() => setDeletingBackup(null)}
      />
    </div>
  );
}

export function BackupDestinationForm({
  serviceId,
  canWrite,
  mountTarget,
  admin = false,
}: {
  serviceId: string;
  canWrite: boolean;
  mountTarget?: string;
  admin?: boolean;
}) {
  return <DatabaseBackupDestination serviceId={serviceId} canWrite={canWrite} admin={admin} mountTarget={mountTarget} />;
}

function DatabaseBackupDestination({
  serviceId,
  canWrite,
  admin,
  mountTarget,
}: {
  serviceId: string;
  canWrite: boolean;
  admin: boolean;
  mountTarget?: string;
}) {
  const id = useId();
  const client = useQueryClient();
  const [selected, setSelected] = useState<string | null>(null);
  const [testFeedback, setTestFeedback] = useState<
    { ok: true; latencyMs: number; message: string } | { ok: false; message: string } | null
  >(null);
  const path = `/services/${encodeURIComponent(serviceId)}/${mountTarget === undefined ? "backup-destination" : "volume-backup-destination"}`;
  const queryKey =
    mountTarget === undefined
      ? ["database-backup-destination", serviceId]
      : ["volume-backup-destination", serviceId, mountTarget];
  const current = useQuery({
    queryKey,
    queryFn: () =>
      api<BackupStorageSelection>(path + (mountTarget === undefined ? "" : `?mountTarget=${encodeURIComponent(mountTarget)}`)),
  });
  const profiles = useQuery({
    queryKey: ["backup-storage"],
    queryFn: () => api<{ profiles: BackupStorageProfile[] }>("/backup-storage"),
  });
  const value = selected ?? current.data?.profileId ?? (current.data?.legacy ? "legacy" : "local");
  const save = useMutation({
    mutationFn: () =>
      api(path, {
        method: "PUT",
        body: {
          profileId: value === "local" ? null : value,
          ...(mountTarget === undefined ? {} : { mountTarget }),
        },
      }),
    onSuccess: () => {
      setSelected(null);
      setTestFeedback(null);
      void client.invalidateQueries({ queryKey });
    },
  });
  const testConnection = useMutation({
    mutationFn: () => {
      const activeMatch = profiles.data?.profiles.find((p) => p.id === value);
      if (activeMatch) {
        return api<{ ok: true; latencyMs: number; message: string }>(
          `/backup-storage/${encodeURIComponent(activeMatch.id)}/test`,
          { method: "POST", body: {} },
        );
      }
      const body: Record<string, unknown> = mountTarget === undefined ? {} : { mountTarget };
      if (value === "local") body.profileId = null;
      return api<{ ok: true; latencyMs: number; message: string }>(`${path}/test`, {
        method: "POST",
        body,
      });
    },
    onSuccess: (res) => {
      setTestFeedback({ ok: true, latencyMs: res.latencyMs, message: res.message });
    },
    onError: (err) => {
      setTestFeedback({ ok: false, message: errorMessage(err) });
    },
  });
  const unavailable =
    Boolean(current.data?.profileId) && !profiles.data?.profiles.some((profile) => profile.id === current.data?.profileId);

  return (
    <section className="backup-section">
      <form
        action={`/api/v1${path}`}
        method="post"
        aria-labelledby={`${id}-heading`}
        onSubmit={(event) => {
          event.preventDefault();
          save.mutate();
        }}
      >
        <div className="backup-overview">
          <div>
            <h3 id={`${id}-heading`}>Where backups are stored</h3>
          </div>
          {admin ? (
            <a className="backup-settings-link" href="/settings#backup-storage">
              Manage storage
              <ArrowUpRight size={15} aria-hidden="true" />
            </a>
          ) : null}
        </div>
        <label htmlFor={`${id}-profile`}>Storage profile</label>
        <select
          id={`${id}-profile`}
          name="profileId"
          value={value}
          disabled={!canWrite || current.isPending || profiles.isPending}
          onChange={(event) => {
            setSelected(event.target.value);
            setTestFeedback(null);
            save.reset();
            testConnection.reset();
          }}
        >
          <option value="local">This server (default)</option>
          {current.data?.legacy ? <option value="legacy">Existing service destination (saved credentials)</option> : null}
          {unavailable ? (
            <option value={current.data?.profileId ?? ""}>
              {current.data?.profileName ?? "Removed profile"} (saved destination)
            </option>
          ) : null}
          {profiles.data?.profiles.map((profile) => (
            <option key={profile.id} value={profile.id}>
              {profile.name} -{" "}
              {profile.destination.type === "local"
                ? "Local"
                : profile.destination.type === "s3"
                  ? profile.destination.provider === "r2"
                    ? "R2"
                    : "S3"
                  : profile.destination.type.toUpperCase()}
            </option>
          ))}
        </select>
        <p className="feature-helper">
          Profiles are managed in instance Settings. Active profile updates apply automatically to future backups;
          existing backup archives retain their original location and credentials.
        </p>
        {current.data?.legacy ? (
          <p className="backup-notice">Your existing destination remains active until you choose another profile.</p>
        ) : null}
        {canWrite ? (
          <div className="backup-actions">
            <button
              className="button button-primary"
              type="submit"
              disabled={save.isPending || current.isPending || profiles.isPending || value === "legacy"}
            >
              {save.isPending ? "Saving destination" : "Save destination"}
            </button>
            <button
              className="button"
              type="button"
              disabled={testConnection.isPending || current.isPending || profiles.isPending}
              onClick={() => testConnection.mutate()}
            >
              <PlugZap size={14} aria-hidden="true" />
              {testConnection.isPending ? "Testing..." : "Test connection"}
            </button>
          </div>
        ) : null}
        {testFeedback ? (
          <div role="status" className={testFeedback.ok ? "backup-test-result is-ok" : "backup-test-result is-err"}>
            {testFeedback.ok ? (
              <CheckCircle2 size={15} aria-hidden="true" />
            ) : (
              <XCircle size={15} aria-hidden="true" />
            )}
            <span>
              {testFeedback.ok ? `${testFeedback.message} (${testFeedback.latencyMs} ms)` : testFeedback.message}
            </span>
          </div>
        ) : null}
        {save.isSuccess ? <p role="status">Backup destination saved.</p> : null}
        <FeatureError error={current.error || profiles.error || save.error} />
      </form>
    </section>
  );
}

type ScheduleDraft = {
  enabled: boolean;
  cron: string;
  retention: number;
  encrypted?: boolean;
  retentionPolicy?: BackupRetentionPolicy;
};

export function BackupScheduleForm({
  serviceId,
  settings,
  canWrite,
  mountTarget,
}: {
  serviceId: string;
  settings: DatabaseBackupSettings;
  canWrite: boolean;
  mountTarget?: string;
}) {
  const id = useId();
  const client = useQueryClient();
  const [draft, setDraft] = useState<ScheduleDraft | null>(null);
  const value = draft ?? settings;
  const policy = value.retentionPolicy ?? { mode: "count" };
  const path = `/services/${encodeURIComponent(serviceId)}/${mountTarget === undefined ? "backup-settings" : "volume-backup-settings"}`;
  const save = useMutation({
    mutationFn: () =>
      api(path, {
        method: "PUT",
        body: {
          enabled: value.enabled,
          cron: value.cron,
          retention: value.retention,
          ...(mountTarget === undefined ? { encrypted: value.encrypted ?? false, retentionPolicy: policy } : { mountTarget }),
        },
      }),
    onSuccess: () => {
      setDraft(null);
      void client.invalidateQueries({
        queryKey: [mountTarget === undefined ? "database-backup-settings" : "volume-backup-settings", serviceId],
      });
    },
  });
  const update = (next: Partial<ScheduleDraft>) => {
    setDraft({ ...value, ...next });
    save.reset();
  };
  const cronStatus = inspectCronSchedule(value.cron);

  return (
    <section className="backup-section">
      <form
        method="post"
        action={`/api/v1${path}`}
        aria-labelledby={`${id}-heading`}
        onSubmit={(event) => {
          event.preventDefault();
          if (!cronStatus.ok) return;
          save.mutate();
        }}
      >
        <div>
          <h3 id={`${id}-heading`}>Schedule &amp; retention</h3>
        </div>
        <div className="backup-toggle backup-enable">
          <Switch
            id={`${id}-enabled`}
            name="enabled"
            checked={value.enabled}
            disabled={!canWrite}
            onChange={(event) => update({ enabled: event.target.checked })}
          />
          <label htmlFor={`${id}-enabled`}>
            Automatic backups
            <small>Run a backup on a recurring schedule</small>
          </label>
          <span className="backup-status">{value.enabled ? "Enabled" : "Disabled"}</span>
        </div>

        <CronScheduleField
          id={`${id}-cron`}
          name="cron"
          label="Cron schedule (UTC)"
          value={value.cron}
          disabled={!canWrite}
          helpText={`Schedules use UTC. Missed runs are not replayed after downtime. Only one backup per ${
            mountTarget === undefined ? "database" : "application"
          } runs at a time.`}
          onChange={(cron) => update({ cron })}
        />

        {mountTarget === undefined ? (
          <>
            <label htmlFor={`${id}-policy`}>Retention policy</label>
            <select
              id={`${id}-policy`}
              name="retentionPolicy"
              disabled={!canWrite}
              value={policy.mode}
              onChange={(event) =>
                update({
                  retentionPolicy:
                    event.target.value === "age"
                      ? { mode: "age", days: 30 }
                      : event.target.value === "gfs"
                        ? { mode: "gfs", hourly: 0, daily: 7, weekly: 4, monthly: 12, yearly: 0 }
                        : { mode: "count" },
                })
              }
            >
              <option value="count">Keep a fixed number</option>
              <option value="age">Keep by age</option>
              <option value="gfs">Tiered retention (GFS)</option>
            </select>
          </>
        ) : null}

        {policy.mode === "age" ? (
          <>
            <label htmlFor={`${id}-days`}>Days to keep</label>
            <input
              id={`${id}-days`}
              name="days"
              type="number"
              min={1}
              max={3650}
              required
              disabled={!canWrite}
              value={Number.isFinite(policy.days) ? policy.days : ""}
              onChange={(event) => update({ retentionPolicy: { ...policy, days: event.target.valueAsNumber } })}
            />
          </>
        ) : policy.mode === "gfs" ? (
          <div className="backup-field-pair backup-gfs">
            {(["hourly", "daily", "weekly", "monthly", "yearly"] as const).map((period) => (
              <div key={period}>
                <label htmlFor={`${id}-${period}`}>{period[0]!.toUpperCase() + period.slice(1)} copies</label>
                <input
                  id={`${id}-${period}`}
                  name={period}
                  type="number"
                  required
                  min={period === "daily" ? 1 : 0}
                  max={
                    period === "hourly"
                      ? 168
                      : period === "daily"
                        ? 365
                        : period === "weekly"
                          ? 52
                          : period === "yearly"
                            ? 10
                            : 120
                  }
                  disabled={!canWrite}
                  value={Number.isNaN(policy[period]) ? "" : policy[period] ?? 0}
                  onChange={(event) =>
                    update({ retentionPolicy: { ...policy, [period]: event.target.valueAsNumber } })
                  }
                />
              </div>
            ))}
          </div>
        ) : (
          <>
            <label htmlFor={`${id}-retention`}>Completed backups to keep</label>
            <input
              id={`${id}-retention`}
              name="retention"
              type="number"
              min={1}
              max={100}
              step={1}
              required
              disabled={!canWrite}
              value={Number.isFinite(value.retention) ? value.retention : ""}
              onChange={(event) => update({ retention: event.target.valueAsNumber })}
            />
          </>
        )}

        <p className="feature-helper">
          {policy.mode === "gfs"
            ? "Keeps the newest successful backup in each retained UTC hour, day, week, month and year. "
            : ""}
          Cleanup runs only after a successful backup and always preserves the newest recovery point.
        </p>

        {mountTarget === undefined ? (
          <div className="backup-encryption">
            <div className="backup-toggle">
              <input
                id={`${id}-encrypted`}
                name="encrypted"
                type="checkbox"
                checked={value.encrypted ?? false}
                disabled={!canWrite}
                onChange={(event) => update({ encrypted: event.target.checked })}
              />
              <label htmlFor={`${id}-encrypted`}>
                <ShieldCheck size={16} aria-hidden="true" />
                Encrypt new backup files
              </label>
            </div>
            <p className="feature-helper">
              AES-256-GCM protects files at rest. The panel verifies and decrypts downloads into their original export
              format for Database restore. Existing files keep their current format. Recovery requires this
              installation&apos;s secret key.
            </p>
          </div>
        ) : null}

        {canWrite ? (
          <button className="button button-primary" type="submit" disabled={save.isPending || !cronStatus.ok}>
            {save.isPending ? "Saving settings" : "Save backup settings"}
          </button>
        ) : null}
        {save.isSuccess ? <p role="status">Backup settings saved.</p> : null}
        <FeatureError error={save.error} />
      </form>
    </section>
  );
}
