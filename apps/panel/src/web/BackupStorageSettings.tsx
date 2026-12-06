import { useId, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, Cloud, HardDrive, Pencil, PlugZap, Plus, Trash2, XCircle } from "lucide-react";
import type { BackupStorageProfile } from "../shared/storage-target.js";
import { api, errorMessage } from "./api.js";
import { FeatureError, FeatureLoading } from "./feature-ui.js";
import { SideDrawer } from "./SideDrawer.js";
import {
  CheckboxTile,
  ConfirmDialog,
  EmptyState,
  Field,
  FieldGrid,
  Fieldset,
  PasswordInput,
  Select,
  SettingsSection,
  StatusPill,
  TextArea,
  TextInput,
} from "./ui/index.js";

interface BackupProfileUsage {
  serviceId: string;
  serviceName: string;
  projectId: string;
  projectName: string;
  scope: "database" | "volume";
  mountTarget?: string;
}

type ProfileWithUsage = BackupStorageProfile & {
  usageCount?: number;
  usedByServices?: BackupProfileUsage[];
};

type TestFeedback =
  | { ok: true; latencyMs: number; message: string }
  | { ok: false; message: string };

type Draft = {
  id?: string;
  name: string;
  provider: "local" | "s3" | "r2" | "sftp" | "ftp" | "gdrive" | "dropbox";
  endpoint: string;
  region: string;
  bucket: string;
  prefix: string;
  storageClass: string;
  accessKeyId: string;
  secretAccessKey: string;
  host: string;
  port: number;
  username: string;
  password: string;
  privateKey: string;
  tls: boolean;
  folderId: string;
  accessToken: string;
  refreshToken: string;
  clientId: string;
  clientSecret: string;
};

const blank: Draft = {
  name: "",
  provider: "s3",
  endpoint: "https://s3.us-east-1.amazonaws.com",
  region: "us-east-1",
  bucket: "",
  prefix: "backups",
  storageClass: "STANDARD",
  accessKeyId: "",
  secretAccessKey: "",
  host: "",
  port: 22,
  username: "",
  password: "",
  privateKey: "",
  tls: true,
  folderId: "",
  accessToken: "",
  refreshToken: "",
  clientId: "",
  clientSecret: "",
};

function describeDestination(dest: BackupStorageProfile["destination"]): string {
  if (dest.type === "local") return "Local server storage";
  if (dest.type === "s3") return `${dest.provider === "r2" ? "Cloudflare R2" : "S3 compatible"} - ${dest.bucket}`;
  if (dest.type === "sftp") return `SFTP - ${dest.username}@${dest.host}:${dest.port}`;
  if (dest.type === "ftp") return `${dest.tls ? "FTPS" : "FTP"} - ${dest.username}@${dest.host}:${dest.port}`;
  if (dest.type === "gdrive") return `Google Drive - folder ${dest.folderId}`;
  return `Dropbox - /${dest.path || "backups"}`;
}

export function BackupStorageSettings() {
  const id = useId();
  const client = useQueryClient();
  const nameInput = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saved, setSaved] = useState(false);
  const [removingProfile, setRemovingProfile] = useState<ProfileWithUsage | null>(null);
  const [rowTests, setRowTests] = useState<Record<string, TestFeedback>>({});
  const [testingRowId, setTestingRowId] = useState<string | null>(null);
  const [draftTest, setDraftTest] = useState<TestFeedback | null>(null);

  const query = useQuery({
    queryKey: ["backup-storage"],
    queryFn: () => api<{ profiles: ProfileWithUsage[] }>("/backup-storage"),
  });
  const refresh = () => {
    void client.invalidateQueries({ queryKey: ["backup-storage"] });
  };

  function buildDestination(d: Draft) {
    if (d.provider === "local") return { type: "local" };
    if (d.provider === "s3" || d.provider === "r2") {
      return {
        type: "s3",
        provider: d.provider,
        endpoint: d.endpoint,
        region: d.region,
        bucket: d.bucket,
        prefix: d.prefix,
        storageClass: d.storageClass,
        ...(d.accessKeyId ? { accessKeyId: d.accessKeyId } : {}),
        ...(d.secretAccessKey ? { secretAccessKey: d.secretAccessKey } : {}),
      };
    }
    if (d.provider === "sftp") {
      return {
        type: "sftp",
        host: d.host,
        port: d.port,
        username: d.username,
        path: d.prefix,
        ...(d.password ? { password: d.password } : {}),
        ...(d.privateKey ? { privateKey: d.privateKey } : {}),
      };
    }
    if (d.provider === "ftp") {
      return {
        type: "ftp",
        host: d.host,
        port: d.port,
        username: d.username,
        tls: d.tls,
        path: d.prefix,
        ...(d.password ? { password: d.password } : {}),
      };
    }
    if (d.provider === "gdrive") {
      return {
        type: "gdrive",
        folderId: d.folderId,
        ...(d.accessToken ? { accessToken: d.accessToken } : {}),
        ...(d.refreshToken ? { refreshToken: d.refreshToken } : {}),
        ...(d.clientId ? { clientId: d.clientId } : {}),
        ...(d.clientSecret ? { clientSecret: d.clientSecret } : {}),
      };
    }
    return {
      type: "dropbox",
      path: d.prefix,
      ...(d.accessToken ? { accessToken: d.accessToken } : {}),
      ...(d.refreshToken ? { refreshToken: d.refreshToken } : {}),
      ...(d.clientId ? { appKey: d.clientId } : {}),
      ...(d.clientSecret ? { appSecret: d.clientSecret } : {}),
    };
  }

  const save = useMutation({
    gcTime: 0,
    mutationFn: (d: Draft) =>
      api(`/backup-storage${d.id ? `/${d.id}` : ""}`, {
        method: d.id ? "PUT" : "POST",
        body: { name: d.name, destination: buildDestination(d) },
      }),
    onSuccess: () => {
      save.reset();
      setDraft(null);
      setDraftTest(null);
      setSaved(true);
      refresh();
    },
  });

  const remove = useMutation({
    mutationFn: (profileId: string) => api(`/backup-storage/${profileId}`, { method: "DELETE" }),
    onSuccess: () => {
      setRemovingProfile(null);
      refresh();
    },
  });

  const testRow = useMutation({
    mutationFn: async (profileId: string) => {
      setTestingRowId(profileId);
      return api<{ ok: true; latencyMs: number; message: string }>(
        `/backup-storage/${encodeURIComponent(profileId)}/test`,
        { method: "POST", body: {} },
      );
    },
    onSuccess: (res, profileId) => {
      setRowTests((prev) => ({
        ...prev,
        [profileId]: { ok: true, latencyMs: res.latencyMs, message: res.message },
      }));
    },
    onError: (err, profileId) => {
      setRowTests((prev) => ({
        ...prev,
        [profileId]: { ok: false, message: errorMessage(err) },
      }));
    },
    onSettled: () => setTestingRowId(null),
  });

  const testDraft = useMutation({
    mutationFn: (d: Draft) =>
      d.id
        ? api<{ ok: true; latencyMs: number; message: string }>(
            `/backup-storage/${encodeURIComponent(d.id)}/test`,
            { method: "POST", body: { destination: buildDestination(d) } },
          )
        : api<{ ok: true; latencyMs: number; message: string }>("/backup-storage/test", {
            method: "POST",
            body: { destination: buildDestination(d) },
          }),
    onSuccess: (res) => {
      setDraftTest({ ok: true, latencyMs: res.latencyMs, message: res.message });
    },
    onError: (err) => {
      setDraftTest({ ok: false, message: errorMessage(err) });
    },
  });

  function edit(profile: ProfileWithUsage) {
    const { destination } = profile;
    save.reset();
    testDraft.reset();
    setDraftTest(null);
    setSaved(false);
    if (destination.type === "s3") {
      setDraft({ ...blank, id: profile.id, name: profile.name, ...destination });
    } else if (destination.type === "sftp") {
      setDraft({
        ...blank,
        id: profile.id,
        name: profile.name,
        provider: "sftp",
        host: destination.host,
        port: destination.port,
        username: destination.username,
        prefix: destination.path,
      });
    } else if (destination.type === "ftp") {
      setDraft({
        ...blank,
        id: profile.id,
        name: profile.name,
        provider: "ftp",
        host: destination.host,
        port: destination.port,
        username: destination.username,
        tls: destination.tls,
        prefix: destination.path,
      });
    } else if (destination.type === "gdrive") {
      setDraft({
        ...blank,
        id: profile.id,
        name: profile.name,
        provider: "gdrive",
        folderId: destination.folderId,
        clientId: destination.clientId ?? "",
      });
    } else if (destination.type === "dropbox") {
      setDraft({
        ...blank,
        id: profile.id,
        name: profile.name,
        provider: "dropbox",
        prefix: destination.path,
        clientId: destination.appKey ?? "",
      });
    } else {
      setDraft({ ...blank, id: profile.id, name: profile.name, provider: "local" });
    }
  }

  function update(values: Partial<Draft>) {
    setDraft((current) => (current ? { ...current, ...values } : null));
    if (save.isError) save.reset();
    if (draftTest) setDraftTest(null);
  }

  const previous = draft?.id ? query.data?.profiles.find((profile) => profile.id === draft.id)?.destination : undefined;
  const keepCredentials =
    previous?.type === "s3" && previous.provider === draft?.provider && previous.endpoint === draft?.endpoint;
  const keepGdriveCredentials = Boolean(draft?.id && previous?.type === "gdrive" && draft.provider === "gdrive");
  const keepDropboxCredentials = Boolean(draft?.id && previous?.type === "dropbox" && draft.provider === "dropbox");
  const title = draft?.id ? "Edit storage profile" : "New storage profile";

  return (
    <SettingsSection
      id="backup-storage"
      headingId={`${id}-heading`}
      className="backup-storage-settings"
      title="Backup storage"
      description="Manage storage profiles for database and volume backups (Local, S3, Cloudflare R2, SFTP, FTP/FTPS, Google Drive, Dropbox)."
      icon={<HardDrive size={16} aria-hidden="true" />}
      actions={
        <button
          className="button button-primary"
          type="button"
          onClick={() => {
            save.reset();
            testDraft.reset();
            setDraftTest(null);
            setSaved(false);
            setDraft({ ...blank });
          }}
        >
          <Plus size={16} aria-hidden="true" />
          Add storage
        </button>
      }
    >
      <FeatureError error={query.error || remove.error} />
      {query.isPending ? (
        <FeatureLoading label="Loading backup storage" />
      ) : query.data?.profiles.length ? (
        <ul className="settings-list" aria-label="Storage profiles">
          {query.data.profiles.map((profile) => {
            const usageCount = profile.usageCount ?? 0;
            const usedTitle =
              profile.usedByServices && profile.usedByServices.length > 0
                ? profile.usedByServices.map((u) => `${u.projectName}/${u.serviceName}`).join(", ")
                : undefined;
            const testResult = rowTests[profile.id];
            const isTesting = testingRowId === profile.id;
            return (
              <li className="settings-list-item" key={profile.id}>
                <span className="settings-list-icon">
                  {profile.destination.type === "local" ? (
                    <HardDrive size={16} aria-hidden="true" />
                  ) : (
                    <Cloud size={16} aria-hidden="true" />
                  )}
                </span>
                <div className="settings-list-copy">
                  <div style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
                    <strong>{profile.name}</strong>
                    <StatusPill tone={usageCount > 0 ? "accent" : "neutral"}>
                      <span title={usedTitle}>
                        Used by {usageCount} {usageCount === 1 ? "service" : "services"}
                      </span>
                    </StatusPill>
                  </div>
                  <span>{describeDestination(profile.destination)}</span>
                  {testResult ? (
                    <span
                      role="status"
                      className={testResult.ok ? "backup-test-result is-ok" : "backup-test-result is-err"}
                    >
                      {testResult.ok ? (
                        <CheckCircle2 size={13} aria-hidden="true" />
                      ) : (
                        <XCircle size={13} aria-hidden="true" />
                      )}
                      <span>
                        {testResult.ok
                          ? `${testResult.message} (${testResult.latencyMs} ms)`
                          : testResult.message}
                      </span>
                    </span>
                  ) : null}
                </div>
                <div className="settings-list-actions">
                  <button
                    className="button button-small"
                    type="button"
                    disabled={isTesting}
                    onClick={() => testRow.mutate(profile.id)}
                    aria-label={`Test connection for ${profile.name}`}
                  >
                    <PlugZap size={14} aria-hidden="true" />
                    {isTesting ? "Testing..." : "Test connection"}
                  </button>
                  <button
                    className="button button-small"
                    type="button"
                    onClick={() => edit(profile)}
                    aria-label={`Edit ${profile.name}`}
                  >
                    <Pencil size={14} aria-hidden="true" />
                    Edit
                  </button>
                  <button
                    className="button button-small"
                    type="button"
                    onClick={() => setRemovingProfile(profile)}
                    aria-label={`Remove ${profile.name}`}
                  >
                    <Trash2 size={14} aria-hidden="true" />
                    Remove
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      ) : !query.error ? (
        <EmptyState
          icon={<HardDrive size={20} />}
          title="No storage profiles yet"
          description="Backups can already use this server. Add a profile to store copies in S3, R2, SFTP, FTP, Google Drive or Dropbox."
        />
      ) : null}

      {saved ? (
        <p className="settings-feedback" role="status">
          Storage profile saved.
        </p>
      ) : null}

      <ConfirmDialog
        open={Boolean(removingProfile)}
        variant="danger"
        title="Remove storage profile"
        description={
          removingProfile
            ? `Remove "${removingProfile.name}" from the storage profile selector? Existing backup files remain accessible${
                (removingProfile.usageCount ?? 0) > 0
                  ? `, and the ${removingProfile.usageCount} linked service(s) will keep their last saved snapshot until changed`
                  : ""
              }.`
            : ""
        }
        confirmLabel="Remove profile"
        busy={remove.isPending}
        onConfirm={() => {
          if (removingProfile) remove.mutate(removingProfile.id);
        }}
        onClose={() => setRemovingProfile(null)}
      />

      {draft ? (
        <SideDrawer
          size="md"
          icon={<HardDrive size={17} />}
          title={title}
          description={
            draft.id
              ? "Update the destination or credentials for this storage profile."
              : "Add a destination you can select in backup settings."
          }
          dismissible={!save.isPending && !testDraft.isPending}
          onClose={() => {
            save.reset();
            testDraft.reset();
            setDraftTest(null);
            setDraft(null);
          }}
        >
          <form
            className="sv-side-drawer-form storage-profile-form"
            action={`/api/v1/backup-storage${draft.id ? `/${draft.id}` : ""}`}
            method="post"
            aria-label={title}
            onSubmit={(event) => {
              event.preventDefault();
              if (!save.isPending) save.mutate(draft);
            }}
          >
            <div className="sv-side-drawer-body storage-profile-fields">
              <fieldset className="settings-form-fields" disabled={save.isPending}>
                <Field htmlFor={`${id}-name`} label="Profile name" required>
                  <TextInput
                    ref={nameInput}
                    id={`${id}-name`}
                    name="name"
                    autoFocus
                    required
                    maxLength={80}
                    value={draft.name}
                    onChange={(event) => update({ name: event.target.value })}
                    placeholder="Production backups"
                  />
                </Field>

                <Field htmlFor={`${id}-provider`} label="Storage provider">
                  <Select
                    id={`${id}-provider`}
                    name="provider"
                    value={draft.provider}
                    onChange={(event) => {
                      const provider = event.target.value as Draft["provider"];
                      update({
                        provider,
                        port: provider === "ftp" ? 21 : 22,
                        region: provider === "r2" ? "auto" : blank.region,
                        endpoint: provider === "r2" ? "" : blank.endpoint,
                        storageClass: blank.storageClass,
                      });
                    }}
                    options={[
                      { value: "local", label: "This server" },
                      { value: "s3", label: "Amazon S3 / compatible" },
                      { value: "r2", label: "Cloudflare R2" },
                      { value: "sftp", label: "SFTP (SSH)" },
                      { value: "ftp", label: "FTP / FTPS" },
                      { value: "gdrive", label: "Google Drive" },
                      { value: "dropbox", label: "Dropbox" },
                    ]}
                  />
                </Field>

                {draft.provider === "s3" || draft.provider === "r2" ? (
                  <>
                    <Field htmlFor={`${id}-endpoint`} label="Endpoint URL" required>
                      <TextInput
                        id={`${id}-endpoint`}
                        name="endpoint"
                        mono
                        type="url"
                        required
                        maxLength={512}
                        value={draft.endpoint}
                        onChange={(event) => update({ endpoint: event.target.value })}
                        placeholder="https://account.r2.cloudflarestorage.com"
                        spellCheck={false}
                        autoCapitalize="none"
                      />
                    </Field>
                    <FieldGrid columns={2}>
                      <Field htmlFor={`${id}-bucket`} label="Bucket" required>
                        <TextInput
                          id={`${id}-bucket`}
                          name="bucket"
                          mono
                          required
                          minLength={3}
                          maxLength={63}
                          value={draft.bucket}
                          onChange={(event) => update({ bucket: event.target.value })}
                          spellCheck={false}
                          autoCapitalize="none"
                        />
                      </Field>
                      <Field htmlFor={`${id}-region`} label="Region" required>
                        <TextInput
                          id={`${id}-region`}
                          name="region"
                          mono
                          required
                          maxLength={64}
                          value={draft.region}
                          onChange={(event) => update({ region: event.target.value })}
                          spellCheck={false}
                          autoCapitalize="none"
                        />
                      </Field>
                      <Field htmlFor={`${id}-prefix`} label="Folder prefix (optional)">
                        <TextInput
                          id={`${id}-prefix`}
                          name="prefix"
                          mono
                          maxLength={200}
                          value={draft.prefix}
                          onChange={(event) => update({ prefix: event.target.value })}
                          spellCheck={false}
                          autoCapitalize="none"
                        />
                      </Field>
                      <Field htmlFor={`${id}-class`} label="Storage class">
                        <Select
                          id={`${id}-class`}
                          name="storageClass"
                          value={draft.storageClass}
                          onChange={(event) => update({ storageClass: event.target.value })}
                          options={(draft.provider === "r2"
                            ? ["STANDARD", "STANDARD_IA"]
                            : ["STANDARD", "STANDARD_IA", "ONEZONE_IA", "INTELLIGENT_TIERING", "GLACIER_IR"]
                          ).map((option) => ({ value: option, label: option }))}
                        />
                      </Field>
                    </FieldGrid>

                    <Fieldset legend="Credentials">
                      <Field
                        htmlFor={`${id}-access`}
                        label={`Access key ID${keepCredentials ? " (leave blank to keep)" : ""}`}
                        required={!keepCredentials}
                      >
                        <PasswordInput
                          id={`${id}-access`}
                          name="accessKeyId"
                          autoComplete="new-password"
                          required={!keepCredentials}
                          maxLength={256}
                          value={draft.accessKeyId}
                          onChange={(event) => update({ accessKeyId: event.target.value })}
                          toggleLabelShow="Show access key"
                          toggleLabelHide="Hide access key"
                        />
                      </Field>
                      <Field
                        htmlFor={`${id}-secret`}
                        label={`Secret access key${keepCredentials ? " (leave blank to keep)" : ""}`}
                        required={!keepCredentials}
                      >
                        <PasswordInput
                          id={`${id}-secret`}
                          name="secretAccessKey"
                          autoComplete="new-password"
                          required={!keepCredentials}
                          maxLength={4096}
                          value={draft.secretAccessKey}
                          onChange={(event) => update({ secretAccessKey: event.target.value })}
                          toggleLabelShow="Show secret key"
                          toggleLabelHide="Hide secret key"
                        />
                      </Field>
                      <p className="settings-form-note">
                        {draft.id && !keepCredentials
                          ? "Changing the endpoint or provider requires both credentials."
                          : "Credentials are encrypted on this server."}
                      </p>
                    </Fieldset>
                  </>
                ) : draft.provider === "sftp" || draft.provider === "ftp" ? (
                  <>
                    <FieldGrid columns={2}>
                      <Field htmlFor={`${id}-host`} label="Host" required>
                        <TextInput
                          id={`${id}-host`}
                          mono
                          required
                          value={draft.host}
                          onChange={(e) => update({ host: e.target.value })}
                          placeholder="storage.example.com"
                          autoCapitalize="none"
                          spellCheck={false}
                        />
                      </Field>
                      <Field htmlFor={`${id}-port`} label="Port" required>
                        <TextInput
                          id={`${id}-port`}
                          mono
                          type="number"
                          min={1}
                          max={65535}
                          required
                          value={draft.port}
                          onChange={(e) => update({ port: Number(e.target.value) })}
                        />
                      </Field>
                      <Field htmlFor={`${id}-user`} label="Username" required>
                        <TextInput
                          id={`${id}-user`}
                          required
                          value={draft.username}
                          onChange={(e) => update({ username: e.target.value })}
                          autoCapitalize="none"
                          spellCheck={false}
                        />
                      </Field>
                      <Field htmlFor={`${id}-folder`} label="Remote folder">
                        <TextInput
                          id={`${id}-folder`}
                          mono
                          value={draft.prefix}
                          onChange={(e) => update({ prefix: e.target.value })}
                          placeholder="backups"
                        />
                      </Field>
                    </FieldGrid>

                    {draft.provider === "ftp" ? (
                      <CheckboxTile
                        id={`${id}-tls`}
                        checked={draft.tls}
                        onChange={(checked) => update({ tls: checked })}
                        label="Use TLS (FTPS)"
                      />
                    ) : null}

                    <Field
                      htmlFor={`${id}-pass`}
                      label={`Password${draft.id ? " (leave blank to keep)" : ""}`}
                      required={!draft.id && draft.provider === "ftp"}
                    >
                      <PasswordInput
                        id={`${id}-pass`}
                        autoComplete="new-password"
                        required={!draft.id && draft.provider === "ftp"}
                        value={draft.password}
                        onChange={(e) => update({ password: e.target.value })}
                      />
                    </Field>

                    {draft.provider === "sftp" ? (
                      <Field htmlFor={`${id}-privkey`} label="Private key (optional PEM)">
                        <TextArea
                          id={`${id}-privkey`}
                          mono
                          rows={3}
                          value={draft.privateKey}
                          onChange={(e) => update({ privateKey: e.target.value })}
                          placeholder="-----BEGIN OPENSSH PRIVATE KEY-----"
                          spellCheck={false}
                        />
                      </Field>
                    ) : null}
                  </>
                ) : draft.provider === "gdrive" ? (
                  <>
                    <details className="backup-setup-guide">
                      <summary>Google Drive OAuth setup guide</summary>
                      <ol>
                        <li>
                          In Google Cloud Console, go to <strong>APIs &amp; Services</strong> and enable the{" "}
                          <strong>Google Drive API</strong>.
                        </li>
                        <li>
                          Create an <strong>OAuth 2.0 Client ID</strong> (Desktop or Web app) to get your Client ID and
                          Client Secret.
                        </li>
                        <li>
                          Generate a long-lived refresh token via <code>rclone authorize "drive"</code> (recommended for
                          unattended schedules) or Google OAuth Playground with scope{" "}
                          <code>https://www.googleapis.com/auth/drive.file</code>.
                        </li>
                        <li>
                          Open your target folder in Google Drive and copy the Folder ID from the URL:{" "}
                          <code>https://drive.google.com/drive/folders/&lt;FOLDER_ID&gt;</code>.
                        </li>
                      </ol>
                    </details>
                    <Field
                      htmlFor={`${id}-gd-folder`}
                      label="Google Drive Folder ID"
                      description="Copied from the end of the Google Drive folder URL."
                      required
                    >
                      <TextInput
                        id={`${id}-gd-folder`}
                        mono
                        required
                        value={draft.folderId}
                        onChange={(e) => update({ folderId: e.target.value })}
                        placeholder="1AbCdEfGhIjKlMnOpQr"
                      />
                    </Field>
                    <Field
                      htmlFor={`${id}-gd-token`}
                      label={`Access token${keepGdriveCredentials ? " (leave blank to keep)" : " (optional if using refresh token)"}`}
                      description="Short-lived bearer token (ya29...). Use OAuth refresh credentials below for recurring scheduled backups."
                    >
                      <PasswordInput
                        id={`${id}-gd-token`}
                        value={draft.accessToken}
                        onChange={(e) => update({ accessToken: e.target.value })}
                        placeholder="ya29...."
                        autoComplete="new-password"
                      />
                    </Field>
                    <FieldGrid columns={2}>
                      <Field
                        htmlFor={`${id}-gd-refresh`}
                        label={`OAuth refresh token${keepGdriveCredentials ? " (leave blank to keep)" : ""}`}
                      >
                        <PasswordInput
                          id={`${id}-gd-refresh`}
                          value={draft.refreshToken}
                          onChange={(e) => update({ refreshToken: e.target.value })}
                          autoComplete="new-password"
                        />
                      </Field>
                      <Field htmlFor={`${id}-gd-client`} label="OAuth Client ID">
                        <TextInput
                          id={`${id}-gd-client`}
                          mono
                          value={draft.clientId}
                          onChange={(e) => update({ clientId: e.target.value })}
                          placeholder="123456-abc.apps.googleusercontent.com"
                          autoCapitalize="none"
                          spellCheck={false}
                        />
                      </Field>
                    </FieldGrid>
                    <Field
                      htmlFor={`${id}-gd-secret`}
                      label={`OAuth Client Secret${keepGdriveCredentials ? " (leave blank to keep)" : ""}`}
                    >
                      <PasswordInput
                        id={`${id}-gd-secret`}
                        value={draft.clientSecret}
                        onChange={(e) => update({ clientSecret: e.target.value })}
                        autoComplete="new-password"
                      />
                    </Field>
                  </>
                ) : draft.provider === "dropbox" ? (
                  <>
                    <details className="backup-setup-guide">
                      <summary>Dropbox App Console &amp; token setup guide</summary>
                      <ol>
                        <li>
                          Open the <strong>Dropbox App Console</strong> (<code>dropbox.com/developers/apps</code>) and
                          create a Scoped Access app (App folder or Full Dropbox).
                        </li>
                        <li>
                          Under <strong>Permissions</strong>, enable <code>files.content.write</code>,{" "}
                          <code>files.content.read</code>, and <code>files.metadata.read</code>, then submit.
                        </li>
                        <li>
                          Run <code>rclone authorize "dropbox"</code> (or OAuth2 with{" "}
                          <code>token_access_type=offline</code>) using your App Key and App Secret to obtain a
                          non-expiring refresh token.
                        </li>
                        <li>Enter the destination subfolder path inside Dropbox (default: <code>backups</code>).</li>
                      </ol>
                    </details>
                    <Field
                      htmlFor={`${id}-dbx-path`}
                      label="Dropbox folder path"
                      description="Subfolder path inside your Dropbox app root (without a leading slash)."
                    >
                      <TextInput
                        id={`${id}-dbx-path`}
                        mono
                        value={draft.prefix}
                        onChange={(e) => update({ prefix: e.target.value })}
                        placeholder="backups"
                      />
                    </Field>
                    <Field
                      htmlFor={`${id}-dbx-token`}
                      label={`Access token${keepDropboxCredentials ? " (leave blank to keep)" : " (optional if using refresh token)"}`}
                      description="Short-lived access token (sl....). Provide refresh token + App Key/Secret for long-term schedules."
                    >
                      <PasswordInput
                        id={`${id}-dbx-token`}
                        value={draft.accessToken}
                        onChange={(e) => update({ accessToken: e.target.value })}
                        placeholder="sl...."
                        autoComplete="new-password"
                      />
                    </Field>
                    <FieldGrid columns={2}>
                      <Field
                        htmlFor={`${id}-dbx-refresh`}
                        label={`OAuth refresh token${keepDropboxCredentials ? " (leave blank to keep)" : ""}`}
                      >
                        <PasswordInput
                          id={`${id}-dbx-refresh`}
                          value={draft.refreshToken}
                          onChange={(e) => update({ refreshToken: e.target.value })}
                          autoComplete="new-password"
                        />
                      </Field>
                      <Field htmlFor={`${id}-dbx-key`} label="App key">
                        <TextInput
                          id={`${id}-dbx-key`}
                          mono
                          value={draft.clientId}
                          onChange={(e) => update({ clientId: e.target.value })}
                          autoCapitalize="none"
                          spellCheck={false}
                        />
                      </Field>
                    </FieldGrid>
                    <Field
                      htmlFor={`${id}-dbx-secret`}
                      label={`App secret${keepDropboxCredentials ? " (leave blank to keep)" : ""}`}
                    >
                      <PasswordInput
                        id={`${id}-dbx-secret`}
                        value={draft.clientSecret}
                        onChange={(e) => update({ clientSecret: e.target.value })}
                        autoComplete="new-password"
                      />
                    </Field>
                  </>
                ) : (
                  <p className="settings-form-note">Uses the private backup directory on this server.</p>
                )}

                {draft.id ? (
                  <p className="settings-form-note">
                    Updates to this profile apply automatically to future backups on linked services.
                  </p>
                ) : null}
              </fieldset>
              {draftTest ? (
                <div
                  role="status"
                  className={draftTest.ok ? "backup-test-result is-ok" : "backup-test-result is-err"}
                >
                  {draftTest.ok ? (
                    <CheckCircle2 size={15} aria-hidden="true" />
                  ) : (
                    <XCircle size={15} aria-hidden="true" />
                  )}
                  <span>
                    {draftTest.ok ? `${draftTest.message} (${draftTest.latencyMs} ms)` : draftTest.message}
                  </span>
                </div>
              ) : null}
              <FeatureError error={save.error} />
            </div>
            <div className="sv-side-drawer-footer">
              <div className="sv-side-drawer-footer-actions">
                <button
                  className="button"
                  type="button"
                  disabled={save.isPending || testDraft.isPending}
                  onClick={() => testDraft.mutate(draft)}
                >
                  <PlugZap size={14} aria-hidden="true" />
                  {testDraft.isPending ? "Testing..." : "Test connection"}
                </button>
                <button
                  className="button"
                  type="button"
                  disabled={save.isPending || testDraft.isPending}
                  onClick={() => {
                    save.reset();
                    testDraft.reset();
                    setDraftTest(null);
                    setDraft(null);
                  }}
                >
                  Cancel
                </button>
                <button className="button button-primary" type="submit" disabled={save.isPending}>
                  {save.isPending ? "Saving storage..." : "Save storage profile"}
                </button>
              </div>
            </div>
          </form>
        </SideDrawer>
      ) : null}
    </SettingsSection>
  );
}
