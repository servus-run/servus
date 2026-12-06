import { useEffect, useId, useRef, useState, type InputHTMLAttributes, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowRight,
  Box,
  Check,
  CircleAlert,
  Copy,
  Eye,
  EyeOff,
  FileArchive,
  FileCode2,
  GitBranch,
  Hammer,
  Info,
  LockKeyhole,
  Rocket,
  RotateCcw,
  ShieldCheck,
  Terminal,
  Trash2,
} from "lucide-react";
import type {
  BuildResourceConfig,
  Service,
  SourceBuilder,
  SourceConfig,
} from "../shared/types.js";
import type { SourceUploadRecord } from "../shared/host-admin.js";
import { validEnvFilePath } from "../shared/build-options.js";
import { imageRegistry, parseSshRepository } from "../shared/source-credentials.js";
import { api, errorMessage, RequestError } from "./api.js";
import {
  FeatureError,
  FeatureLoading,
  formatShellArgs,
  splitShellArgs,
  useDirtyFormGuard,
  useServiceSave,
} from "./feature-ui.js";
import { useGithubConnection } from "./GithubSettings.js";
import { GithubSourcePicker } from "./GithubSourcePicker.js";
import { RegistryFields, SshFields } from "./SourceCredentialFields.js";
import {
  SOURCE_BUILDERS,
  SourceChoiceFields,
  githubRepositoryName,
  githubRepositoryUrl,
  initialSourceChoice,
  type SourceChoice,
} from "./source-choice.js";
import { FileDropzone, RadioCardGroup, ToggleRow } from "./ui/index.js";
import "./SourcePanel.css";

const MAX_UPLOAD_BYTES = 50 * 1024 * 1024;

const DOCKERFILE_TEMPLATES: ReadonlyArray<{ id: string; label: string; content: string }> = [
  {
    id: "node",
    label: "Node 22",
    content:
      "FROM node:22-alpine\nWORKDIR /app\nCOPY package*.json ./\nRUN npm ci --omit=dev\nCOPY . .\nEXPOSE 3000\nCMD [\"node\", \"server.js\"]\n",
  },
  {
    id: "python",
    label: "Python 3.12",
    content:
      "FROM python:3.12-slim\nWORKDIR /app\nCOPY requirements.txt ./\nRUN pip install --no-cache-dir -r requirements.txt\nCOPY . .\nEXPOSE 8000\nCMD [\"python\", \"-m\", \"uvicorn\", \"main:app\", \"--host\", \"0.0.0.0\", \"--port\", \"8000\"]\n",
  },
  {
    id: "go",
    label: "Go",
    content:
      "FROM golang:1.24-alpine AS builder\nWORKDIR /src\nCOPY go.mod go.sum ./\nRUN go mod download\nCOPY . .\nRUN CGO_ENABLED=0 go build -o /out/app .\n\nFROM alpine:3.21\nCOPY --from=builder /out/app /usr/local/bin/app\nEXPOSE 8080\nCMD [\"/usr/local/bin/app\"]\n",
  },
  {
    id: "nginx",
    label: "Static Nginx",
    content:
      "FROM nginx:alpine\nCOPY dist /usr/share/nginx/html\nEXPOSE 80\n",
  },
];

function formatUploadSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "0 B";
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${Math.round(bytes)} B`;
}

function sourceBuildResources(source: SourceConfig | undefined): BuildResourceConfig | undefined {
  if (!source) return undefined;
  if (source.type === "git" || source.type === "dockerfile" || source.type === "upload") {
    return source.buildResources;
  }
  return undefined;
}

function sourceDraft(
  service: Service,
  type = initialSourceChoice(service.source ?? { type: "image" }),
) {
  const source = service.source;
  const buildResources = sourceBuildResources(source);
  return {
    type,
    image: service.image,
    repository: source?.type === "git" ? source.repository : "",
    githubRepository: source?.type === "git" ? githubRepositoryName(source.repository) : "",
    privateGit: source?.type === "git" && Boolean(source.credential),
    gitUsername: source?.type === "git" ? (source.credential?.username ?? "") : "",
    gitToken: "",
    branch: source?.type === "git" ? source.branch : "main",
    context:
      source?.type === "git"
        ? source.context
        : source?.type === "upload"
          ? (source.context ?? ".")
          : ".",
    dockerfile:
      source?.type === "git"
        ? source.dockerfile
        : source?.type === "upload"
          ? (source.dockerfile ?? "Dockerfile")
          : "Dockerfile",
    builder: (source?.type === "git"
      ? (source.builder ?? "dockerfile")
      : source?.type === "upload"
        ? (source.builder ?? "auto")
        : "dockerfile") as SourceBuilder,
    dockerfileContent:
      source?.type === "dockerfile"
        ? source.dockerfileContent
        : "FROM nginx:alpine\nEXPOSE 80\n",
    uploadId: source?.type === "upload" ? source.uploadId : "",
    uploadFilename: source?.type === "upload" ? (source.filename ?? "") : "",
    uploadSha256: source?.type === "upload" ? (source.sha256 ?? "") : "",
    generateEnv:
      (source?.type === "git" || source?.type === "dockerfile" || source?.type === "upload") &&
      source.envFile !== undefined,
    envFile:
      source?.type === "git" || source?.type === "dockerfile" || source?.type === "upload"
        ? (source.envFile ?? ".env")
        : ".env",
    buildCpuQuotaPercent:
      buildResources?.cpuQuotaPercent !== undefined ? String(buildResources.cpuQuotaPercent) : "",
    buildMemoryMb:
      buildResources?.memoryMb !== undefined ? String(buildResources.memoryMb) : "",
    buildTimeoutSeconds:
      buildResources?.timeoutSeconds !== undefined ? String(buildResources.timeoutSeconds) : "",
    knownHosts: source?.type === "git" ? (source.ssh?.knownHosts ?? "") : "",
    rotateSsh: false,
    githubCommitStatus: source?.type === "git" ? source.githubCommitStatus !== false : true,
    registryEnabled: Boolean(service.registry),
    registryServerTouched: Boolean(service.registry?.server),
    registryServer:
      service.registry?.server ??
      (() => {
        try {
          return imageRegistry(service.image);
        } catch {
          return "docker.io";
        }
      })(),
    registryUsername: service.registry?.username ?? "",
    registryPassword: "",
    commandText: formatShellArgs(service.command),
    entrypointText: formatShellArgs(service.entrypoint),
    workingDir: service.workingDir ?? "",
    user: service.user ?? "",
    readOnly: Boolean(service.readOnly),
  };
}

type SourceDraft = ReturnType<typeof sourceDraft>;

function parseOptionalInt(text: string): number | undefined {
  const trimmed = text.trim();
  if (!trimmed) return undefined;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? Math.trunc(parsed) : undefined;
}

function parseBuildResources(draft: SourceDraft): BuildResourceConfig | undefined {
  const cpuQuotaPercent = parseOptionalInt(draft.buildCpuQuotaPercent);
  const memoryMb = parseOptionalInt(draft.buildMemoryMb);
  const timeoutSeconds = parseOptionalInt(draft.buildTimeoutSeconds);
  if (
    cpuQuotaPercent === undefined &&
    memoryMb === undefined &&
    timeoutSeconds === undefined
  ) {
    return undefined;
  }
  return {
    ...(cpuQuotaPercent !== undefined ? { cpuQuotaPercent } : {}),
    ...(memoryMb !== undefined ? { memoryMb } : {}),
    ...(timeoutSeconds !== undefined ? { timeoutSeconds } : {}),
  };
}

function draftKey(draft: SourceDraft) {
  const runtimeKey = [
    draft.commandText,
    draft.entrypointText,
    draft.workingDir,
    draft.user,
    draft.readOnly,
  ];
  if (draft.type === "image") {
    return JSON.stringify([
      draft.type,
      draft.image,
      draft.registryEnabled,
      ...(draft.registryEnabled
        ? [draft.registryServer, draft.registryUsername, draft.registryPassword]
        : []),
      ...runtimeKey,
    ]);
  }
  if (draft.type === "dockerfile") {
    return JSON.stringify([
      draft.type,
      draft.dockerfileContent,
      draft.generateEnv,
      ...(draft.generateEnv ? [draft.envFile] : []),
      draft.buildCpuQuotaPercent,
      draft.buildMemoryMb,
      draft.buildTimeoutSeconds,
      ...runtimeKey,
    ]);
  }
  if (draft.type === "upload") {
    return JSON.stringify([
      draft.type,
      draft.uploadId,
      draft.uploadSha256,
      draft.context,
      draft.dockerfile,
      draft.builder,
      draft.generateEnv,
      ...(draft.generateEnv ? [draft.envFile] : []),
      draft.buildCpuQuotaPercent,
      draft.buildMemoryMb,
      draft.buildTimeoutSeconds,
      ...runtimeKey,
    ]);
  }
  return JSON.stringify([
    draft.type,
    draft.type === "github" ? draft.githubRepository : draft.repository,
    draft.branch,
    draft.context,
    draft.dockerfile,
    draft.builder,
    draft.generateEnv,
    ...(draft.generateEnv ? [draft.envFile] : []),
    draft.buildCpuQuotaPercent,
    draft.buildMemoryMb,
    draft.buildTimeoutSeconds,
    ...(draft.type === "git"
      ? [draft.privateGit, ...(draft.privateGit ? [draft.gitUsername, draft.gitToken] : [])]
      : []),
    draft.knownHosts,
    draft.rotateSsh,
    draft.githubCommitStatus,
    ...runtimeKey,
  ]);
}

function repositoryError(value: string) {
  if (!value) return "";
  try {
    const url = new URL(value);
    if (url.protocol === "ssh:") {
      parseSshRepository(value);
      return "";
    }
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) {
      return "Use HTTPS, or an ssh:// URL with a Git username and no password.";
    }
  } catch {
    return "Enter a complete HTTPS or ssh:// repository URL.";
  }
  return "";
}

function buildPathError(value: string) {
  return value.startsWith("/") ||
    value.startsWith("\\") ||
    value.split(/[\\/]/).includes("..") ||
    value.includes("\0")
    ? "Use a relative path without .. to stay inside the repository."
    : "";
}

function SourceField({
  label,
  help,
  error,
  validate,
  labelExtra,
  ...props
}: Omit<InputHTMLAttributes<HTMLInputElement>, "id"> & {
  label: string;
  help?: ReactNode;
  error?: string;
  validate?: (value: string) => string;
  labelExtra?: ReactNode;
}) {
  const id = useId();
  const [nativeError, setNativeError] = useState("");
  const message = error || nativeError;

  return (
    <div className="source-field">
      {labelExtra ? (
        <div className="sv-source-field-header">
          <label htmlFor={id}>
            {label}
            {props.required ? (
              <span className="source-required" aria-hidden="true">
                *
              </span>
            ) : null}
          </label>
          {labelExtra}
        </div>
      ) : (
        <label htmlFor={id}>
          {label}
          {props.required ? (
            <span className="source-required" aria-hidden="true">
              *
            </span>
          ) : null}
        </label>
      )}
      {help ? <small id={`${id}-help`}>{help}</small> : null}
      <input
        {...props}
        id={id}
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
        aria-invalid={Boolean(message)}
        aria-describedby={
          [help ? `${id}-help` : "", message ? `${id}-error` : ""].filter(Boolean).join(" ") ||
          undefined
        }
        onChange={(event) => {
          event.currentTarget.setCustomValidity(validate?.(event.currentTarget.value) ?? "");
          setNativeError("");
          props.onChange?.(event);
        }}
        onInvalid={(event) => {
          const details = event.currentTarget.closest("details");
          if (details) details.open = true;
          setNativeError(event.currentTarget.validationMessage);
        }}
      />
      {message ? (
        <small className="source-field-error" id={`${id}-error`}>
          <CircleAlert size={14} aria-hidden="true" />
          {message}
        </small>
      ) : null}
    </div>
  );
}

function commandArgsError(value: string): string {
  if (!value.trim()) return "";
  try {
    const parsed = splitShellArgs(value);
    if (parsed.length > 64) return "Use at most 64 command arguments.";
    if (parsed.some((arg) => arg.length > 4096 || arg.includes("\0"))) {
      return "Command arguments must be under 4096 characters without NUL bytes.";
    }
    return "";
  } catch (error) {
    return error instanceof Error ? error.message : "Invalid command arguments.";
  }
}

function workingDirError(value: string, hadSaved: boolean): string {
  const trimmed = value.trim();
  if (!trimmed) {
    return hadSaved
      ? "Saved working directory cannot be cleared to blank; enter an absolute path such as /app."
      : "";
  }
  if (
    trimmed.length < 2 ||
    trimmed.length > 255 ||
    !trimmed.startsWith("/") ||
    trimmed.includes("\0") ||
    trimmed.split("/").includes("..") ||
    trimmed === "/" ||
    trimmed.startsWith("/var/run/docker.sock") ||
    trimmed.startsWith("/proc") ||
    trimmed.startsWith("/sys")
  ) {
    return "Use an absolute container path outside protected directories (for example, /app).";
  }
  return "";
}

function containerUserError(value: string, hadSaved: boolean): string {
  const trimmed = value.trim();
  if (!trimmed) {
    return hadSaved
      ? "Saved container user cannot be cleared to blank; enter a user such as root or 1000:1000."
      : "";
  }
  if (trimmed.length > 64 || !/^[A-Za-z0-9_.-]+(:[A-Za-z0-9_.-]+)?$/.test(trimmed)) {
    return "Use a container username or UID[:GID] such as node or 1000:1000.";
  }
  return "";
}

export function SourcePanel({
  service,
  admin,
  onDeploy,
  deployPending = false,
}: {
  service: Service;
  admin: boolean;
  onDeploy?: () => void;
  deployPending?: boolean;
}) {
  const id = useId();
  const queryClient = useQueryClient();
  const [savedService, setSavedService] = useState(service);
  const [savedDraft, setSavedDraft] = useState(() => sourceDraft(service));
  const [draft, setDraft] = useState(savedDraft);
  const [formVersion, setFormVersion] = useState(0);
  const [showGitToken, setShowGitToken] = useState(false);
  const [copiedSha, setCopiedSha] = useState(false);
  const [uploadValidationError, setUploadValidationError] = useState<string | null>(null);
  const [runtimeValidationError, setRuntimeValidationError] = useState<string | null>(null);
  const [buildSettingsOpen, setBuildSettingsOpen] = useState(
    () =>
      savedDraft.context !== "." ||
      savedDraft.generateEnv ||
      Boolean(
        savedDraft.buildCpuQuotaPercent ||
          savedDraft.buildMemoryMb ||
          savedDraft.buildTimeoutSeconds,
      ),
  );
  const [overridesOpen, setOverridesOpen] = useState(
    () =>
      Boolean(
        savedDraft.commandText ||
          savedDraft.entrypointText ||
          savedDraft.workingDir ||
          savedDraft.user ||
          savedDraft.readOnly,
      ),
  );

  const current = savedService.source ?? { type: "image" };
  const {
    type,
    image,
    repository,
    githubRepository,
    privateGit,
    gitUsername,
    gitToken,
    branch,
    context,
    dockerfile,
    builder,
    dockerfileContent,
    uploadId,
    uploadFilename,
    uploadSha256,
    generateEnv,
    envFile,
    buildCpuQuotaPercent,
    buildMemoryMb,
    buildTimeoutSeconds,
    commandText,
    entrypointText,
    workingDir,
    user,
    readOnly,
  } = draft;

  const isDatabase = Boolean(service.kind && service.kind !== "app");
  const dirty = draftKey(draft) !== draftKey(savedDraft);
  useDirtyFormGuard(dirty);
  const save = useServiceSave(service, undefined, dirty);
  const serviceSyncRef = useRef({ id: service.id, revision: service.revision });

  useEffect(() => {
    const sameService = serviceSyncRef.current.id === service.id;
    const sameRevision = serviceSyncRef.current.revision === service.revision;
    if (sameService && sameRevision) return;
    if (!sameService || !dirty) {
      serviceSyncRef.current = { id: service.id, revision: service.revision };
      const next = sourceDraft(service);
      setSavedService(service);
      setSavedDraft(next);
      setDraft(next);
      setFormVersion((value) => value + 1);
      setRuntimeValidationError(null);
    }
  }, [service, dirty]);

  const update = (patch: Partial<SourceDraft>) => {
    setDraft((value) => ({ ...value, ...patch }));
    setRuntimeValidationError(null);
    save.reset();
    checkSource.reset();
  };

  const uploadMutation = useMutation({
    mutationFn: (file: File) =>
      api<SourceUploadRecord>(`/projects/${service.projectId}/source-uploads`, {
        method: "POST",
        binary: file,
        headers: {
          "X-Upload-Filename":
            file.name.replace(/[^A-Za-z0-9._-]/g, "_") || "source.tar.gz",
        },
      }),
    onSuccess: (record) => {
      setUploadValidationError(null);
      update({
        uploadId: record.id,
        uploadFilename: record.filename,
        uploadSha256: record.sha256,
      });
      void queryClient.invalidateQueries({
        queryKey: ["project-source-uploads", service.projectId],
      });
    },
  });

  const uploadsQuery = useQuery({
    queryKey: ["project-source-uploads", service.projectId],
    queryFn: () =>
      api<{ uploads: SourceUploadRecord[] }>(
        `/projects/${service.projectId}/source-uploads`,
      ),
    enabled: type === "upload",
    retry: false,
  });

  const deleteUploadMutation = useMutation({
    mutationFn: (targetUploadId: string) =>
      api(`/projects/${service.projectId}/source-uploads/${targetUploadId}`, {
        method: "DELETE",
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: ["project-source-uploads", service.projectId],
      });
    },
  });

  const selectedRepository =
    type === "github" ? githubRepositoryUrl(githubRepository) : repository;
  const sshSource = type === "git" && repository.startsWith("ssh:");
  const existingCredential = current.type === "git" ? current.credential : undefined;
  const github = useGithubConnection(admin);
  const sharedManagedByAdmin =
    !admin && current.type === "git" && Boolean(current.sharedGithub || current.ssh);
  const isGitLike = type === "github" || type === "git";
  const commandErr = !isDatabase ? commandArgsError(commandText) : "";
  const entrypointErr = !isDatabase ? commandArgsError(entrypointText) : "";
  const workingDirErr = !isDatabase ? workingDirError(workingDir, Boolean(savedService.workingDir)) : "";
  const userErr = !isDatabase ? containerUserError(user, Boolean(savedService.user)) : "";
  const activeOverrideCount =
    (commandText.trim() ? 1 : 0) +
    (entrypointText.trim() ? 1 : 0) +
    (workingDir.trim() ? 1 : 0) +
    (user.trim() ? 1 : 0) +
    (readOnly ? 1 : 0);
  const checkSource = useMutation({
    mutationFn: (source: {
      repository: string;
      branch: string;
      context: string;
      dockerfile: string;
      builder?: SourceBuilder;
    }) =>
      api<{ commit: string }>(`/services/${service.id}/check-source`, {
        method: "POST",
        body: source,
      }),
  });

  const busy =
    save.isPending ||
    checkSource.isPending ||
    uploadMutation.isPending ||
    deleteUploadMutation.isPending;
  const sourceFieldError =
    checkSource.error instanceof RequestError &&
    ["SOURCE_REPOSITORY_OR_BRANCH", "SOURCE_CONTEXT", "SOURCE_DOCKERFILE"].includes(
      checkSource.error.code,
    )
      ? checkSource.error
      : undefined;
  const checkSupported =
    current.type === "git" &&
    type !== "image" &&
    !gitToken &&
    (!sshSource ||
      (Boolean(current.ssh?.secretRef) &&
        selectedRepository === current.repository &&
        draft.knownHosts === current.ssh?.knownHosts &&
        !draft.rotateSsh)) &&
    (type === "github" ||
      (privateGit === Boolean(existingCredential) &&
        (!privateGit || gitUsername === existingCredential?.username))) &&
    (!existingCredential || current.sharedGithub || selectedRepository === current.repository) &&
    (type !== "github" ||
      Boolean(current.sharedGithub) === Boolean(github.data?.connected || current.sharedGithub));
  const needsToken =
    !existingCredential?.secretRef ||
    (current.type === "git" &&
      (current.sharedGithub ||
        selectedRepository !== current.repository ||
        gitUsername !== existingCredential.username));
  const githubReady = type !== "github" || !admin || github.isSuccess;
  const uploadMissing = type === "upload" && !uploadId;

  const discard = () => {
    setDraft(savedDraft);
    setFormVersion((value) => value + 1);
    setUploadValidationError(null);
    setRuntimeValidationError(null);
    save.reset();
    checkSource.reset();
  };

  const fieldError = (code: string) =>
    sourceFieldError?.code === code ? sourceFieldError.message : undefined;

  const handleArchiveFile = (file: File) => {
    const lower = file.name.toLowerCase();
    const looksGzip =
      lower.endsWith(".tar.gz") ||
      lower.endsWith(".tgz") ||
      file.type === "application/gzip" ||
      file.type === "application/x-gzip";
    if (!looksGzip) {
      setUploadValidationError("Choose a .tar.gz or .tgz source archive.");
      return;
    }
    if (file.size > MAX_UPLOAD_BYTES) {
      setUploadValidationError("Archive exceeds the 50 MiB upload limit.");
      return;
    }
    setUploadValidationError(null);
    uploadMutation.mutate(file);
  };

  const detectedRegistry = (() => {
    if (!image.trim()) return "";
    try {
      return imageRegistry(image.trim());
    } catch {
      return "";
    }
  })();

  const trimmedGithubRepo = githubRepository.trim();
  const githubRepoValid = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(trimmedGithubRepo);

  const gitProtocolLabel = (() => {
    const trimmed = repository.trim().toLowerCase();
    if (!trimmed) return "";
    if (trimmed.startsWith("ssh:")) return "SSH deploy key";
    if (trimmed.startsWith("https://")) return "HTTPS";
    if (trimmed.startsWith("http://")) return "HTTP";
    return "";
  })();

  const activeUploadMeta = uploadsQuery.data?.uploads.find((item) => item.id === uploadId);
  const savedUploads = uploadsQuery.data?.uploads ?? [];

  const builderLabel =
    SOURCE_BUILDERS.find((item) => item.value === builder)?.label ?? "Dockerfile";
  const showBuildCard = type !== "image" && !isDatabase;
  const showDockerfileField = builder === "dockerfile" || builder === "auto";

  return (
    <form
      className="surface configuration-card source-panel"
      aria-labelledby={`${id}-title`}
      aria-busy={busy}
      onSubmit={(event) => {
        event.preventDefault();
        if (
          !dirty ||
          busy ||
          sharedManagedByAdmin ||
          !githubReady ||
          uploadMissing ||
          (sshSource && !admin)
        ) {
          return;
        }
        const buildResources = parseBuildResources(draft);
        const source: SourceConfig =
          type === "image"
            ? { type }
            : type === "dockerfile"
              ? {
                  type: "dockerfile",
                  dockerfileContent,
                  ...(generateEnv ? { envFile } : {}),
                  ...(buildResources ? { buildResources } : {}),
                }
              : type === "upload"
                ? {
                    type: "upload",
                    uploadId,
                    ...(uploadFilename ? { filename: uploadFilename } : {}),
                    ...(uploadSha256 ? { sha256: uploadSha256 } : {}),
                    context,
                    dockerfile,
                    builder,
                    ...(generateEnv ? { envFile } : {}),
                    ...(buildResources ? { buildResources } : {}),
                  }
                : {
                    type: "git",
                    repository: selectedRepository,
                    branch,
                    context,
                    dockerfile,
                    ...(builder !== "dockerfile" ? { builder } : {}),
                    ...(generateEnv ? { envFile } : {}),
                    ...(buildResources ? { buildResources } : {}),
                    ...(draft.githubCommitStatus === false
                      ? { githubCommitStatus: false }
                      : {}),
                    ...(sshSource
                      ? {
                          ssh: {
                            knownHosts: draft.knownHosts,
                            ...(current.type === "git" &&
                            current.repository === selectedRepository &&
                            current.ssh?.secretRef &&
                            !draft.rotateSsh
                              ? {
                                  secretRef: current.ssh.secretRef,
                                  publicKey: current.ssh.publicKey,
                                }
                              : {}),
                          },
                        }
                      : type === "github" &&
                          (github.data?.connected ||
                            (current.type === "git" && current.sharedGithub))
                        ? { sharedGithub: true }
                        : type === "github" &&
                            current.type === "git" &&
                            selectedRepository === current.repository &&
                            existingCredential
                          ? { credential: existingCredential }
                          : type === "git" && privateGit
                            ? {
                                credential: gitToken
                                  ? { username: gitUsername, token: gitToken }
                                  : {
                                      username: gitUsername,
                                      secretRef: existingCredential?.secretRef,
                                    },
                              }
                            : {}),
                  };
        const firstRuntimeError = commandErr || entrypointErr || workingDirErr || userErr;
        if (firstRuntimeError) {
          setOverridesOpen(true);
          setRuntimeValidationError(firstRuntimeError);
          return;
        }
        const parsedCommand = !isDatabase && commandText.trim() ? splitShellArgs(commandText) : [];
        const parsedEntrypoint =
          !isDatabase && entrypointText.trim() ? splitShellArgs(entrypointText) : [];
        const trimmedWorkingDir = workingDir.trim();
        const trimmedUser = user.trim();
        const runtimePatch = !isDatabase
          ? {
              ...(parsedCommand.length > 0
                ? { command: parsedCommand }
                : savedService.command?.length
                  ? { command: [] }
                  : {}),
              ...(parsedEntrypoint.length > 0
                ? { entrypoint: parsedEntrypoint }
                : savedService.entrypoint?.length
                  ? { entrypoint: [] }
                  : {}),
              ...(trimmedWorkingDir ? { workingDir: trimmedWorkingDir } : {}),
              ...(trimmedUser ? { user: trimmedUser } : {}),
              ...(readOnly || savedService.readOnly !== undefined ? { readOnly } : {}),
            }
          : {};
        const registry =
          type === "image" && draft.registryEnabled
            ? {
                server: draft.registryServer,
                username: draft.registryUsername,
                ...(draft.registryPassword
                  ? { password: draft.registryPassword }
                  : { secretRef: savedService.registry?.secretRef }),
              }
            : null;
        save.mutate(
          {
            ...(type === "image" ? { image } : {}),
            source,
            ...(!isDatabase ? { registry } : {}),
            ...runtimePatch,
          },
          {
            onSuccess: (value) => {
              const next = sourceDraft(value, type);
              serviceSyncRef.current = { id: value.id, revision: value.revision };
              setSavedService(value);
              setSavedDraft(next);
              setDraft(next);
              setFormVersion((version) => version + 1);
              setRuntimeValidationError(null);
              checkSource.reset();
            },
          },
        );
      }}
    >
      {sharedManagedByAdmin ? (
        <div className="source-access-note">
          <LockKeyhole size={17} aria-hidden="true" />
          <p>
            {current.type === "git" && current.ssh
              ? "This source uses a service SSH deploy key. Ask an administrator to make changes."
              : "This source uses the shared GitHub connection. Ask an administrator to make changes."}
          </p>
        </div>
      ) : null}

      <fieldset key={formVersion} className="source-fields" disabled={busy || sharedManagedByAdmin}>
        <legend className="sr-only">Source configuration</legend>

        <section className="surface sv-source-card">
          <header className="sv-source-card-header">
            <div className="sv-source-card-title-group">
              <div className="sv-source-card-icon">
                <GitBranch size={18} aria-hidden="true" />
              </div>
              <div>
                <h2 id={`${id}-title`}>
                  {isDatabase ? "Database source" : "Application source"}
                </h2>
                <p>
                  Choose where your {isDatabase ? "database image" : "application"} comes from.
                </p>
              </div>
            </div>
            <span className={`source-status${dirty ? " source-status-dirty" : ""}`}>
              <span aria-hidden="true" />
              {dirty ? "Unsaved changes" : "Saved configuration"}
            </span>
          </header>

          <SourceChoiceFields
            value={type}
            onChange={(value) => update({ type: value })}
            disabled={isDatabase}
            detailed
          />
          {isDatabase ? (
            <p className="source-section-hint">
              Database services use Docker images. Git builds are available for applications.
            </p>
          ) : null}

          <div className="sv-source-card-body">
            {type === "image" ? (
              <>
                <SourceField
                  key="image"
                  label="Docker image"
                  name="image"
                  className="mono"
                  value={image}
                  required
                  maxLength={300}
                  pattern={"[a-zA-Z0-9][a-zA-Z0-9._\\/:@\\-]*"}
                  title="Use an image name with an optional registry, version tag or digest."
                  placeholder="nginx:alpine"
                  labelExtra={
                    detectedRegistry ? (
                      <span className="sv-source-meta-pill mono">
                        {detectedRegistry === "docker.io"
                          ? "Docker Hub (docker.io)"
                          : detectedRegistry}
                      </span>
                    ) : null
                  }
                  onChange={(event) => {
                    const nextImage = event.target.value;
                    const patch: Partial<SourceDraft> = { image: nextImage };
                    if (!draft.registryServerTouched) {
                      try {
                        patch.registryServer = imageRegistry(nextImage);
                      } catch {
                        /* Incomplete image text keeps the current registryServer. */
                      }
                    }
                    update(patch);
                  }}
                  help="An image from Docker Hub or another registry, including its tag or digest."
                />
                {!isDatabase ? (
                  <RegistryFields
                    value={draft}
                    needsPassword={
                      !savedService.registry?.secretRef ||
                      draft.registryServer !== savedService.registry.server ||
                      draft.registryUsername !== savedService.registry.username
                    }
                    onChange={(patch) =>
                      update({
                        ...patch,
                        ...("registryServer" in patch ? { registryServerTouched: true } : {}),
                      })
                    }
                  />
                ) : null}
                <div className="source-tip">
                  <ShieldCheck size={17} aria-hidden="true" />
                  <p>
                    Use a specific version tag or an immutable digest to keep deployments
                    reproducible.
                  </p>
                </div>
              </>
            ) : type === "dockerfile" ? (
              <>
                <div className="sv-source-template-bar">
                  <div className="sv-source-template-pills" role="group" aria-label="Dockerfile starter templates">
                    <span className="sv-source-template-label">Starter templates</span>
                    {DOCKERFILE_TEMPLATES.map((tpl) => (
                      <button
                        key={tpl.id}
                        type="button"
                        className="button button-small"
                        onClick={() => update({ dockerfileContent: tpl.content })}
                      >
                        {tpl.label}
                      </button>
                    ))}
                  </div>
                  <span className="sv-source-line-count mono">
                    {dockerfileContent.split("\n").length} lines
                  </span>
                </div>
                <div className="source-field">
                  <label htmlFor={`${id}-dockerfile-content`}>Dockerfile content</label>
                  <small id={`${id}-dockerfile-content-help`}>
                    Built directly by Docker BuildKit on each deploy. Must include a{" "}
                    <code className="mono">FROM</code> instruction.
                  </small>
                  <textarea
                    id={`${id}-dockerfile-content`}
                    name="dockerfile-content"
                    className="mono sv-source-code-editor"
                    rows={10}
                    required
                    value={dockerfileContent}
                    aria-describedby={`${id}-dockerfile-content-help`}
                    spellCheck={false}
                    autoCapitalize="none"
                    autoCorrect="off"
                    onChange={(event) => update({ dockerfileContent: event.target.value })}
                    placeholder={"FROM node:22-alpine\nWORKDIR /app\n..."}
                  />
                </div>
              </>
            ) : type === "upload" ? (
              <>
                <FileDropzone
                  accept=".tar.gz,.tgz,application/gzip,application/x-gzip"
                  label="Drop a .tar.gz source archive here"
                  hint="Gzipped tarball up to 50 MiB. Extracted into the build context on deploy."
                  buttonLabel={uploadId ? "Upload new archive" : "Choose archive"}
                  busy={uploadMutation.isPending}
                  disabled={busy || sharedManagedByAdmin}
                  error={
                    uploadValidationError ??
                    (uploadMutation.error ? errorMessage(uploadMutation.error) : null)
                  }
                  onSelectFile={handleArchiveFile}
                />

                {uploadId ? (
                  <div className="sv-source-upload-active">
                    <div className="sv-source-upload-active-main">
                      <FileArchive size={18} aria-hidden="true" />
                      <div>
                        <strong>{uploadFilename || uploadId}</strong>
                        <span className="mono">
                          {activeUploadMeta ? `${formatUploadSize(activeUploadMeta.sizeBytes)} · ` : ""}
                          {uploadSha256 ? `sha256:${uploadSha256.slice(0, 12)}` : "Active archive"}
                        </span>
                      </div>
                    </div>
                    {uploadSha256 ? (
                      <button
                        type="button"
                        className="button button-small"
                        onClick={() => {
                          if (!navigator.clipboard?.writeText) return;
                          void navigator.clipboard.writeText(uploadSha256).then(() => {
                            setCopiedSha(true);
                            window.setTimeout(() => setCopiedSha(false), 1500);
                          });
                        }}
                      >
                        {copiedSha ? (
                          <Check size={13} aria-hidden="true" />
                        ) : (
                          <Copy size={13} aria-hidden="true" />
                        )}
                        {copiedSha ? "SHA copied" : "Copy SHA"}
                      </button>
                    ) : null}
                  </div>
                ) : (
                  <div className="sv-source-upload-warning">
                    <Info size={15} aria-hidden="true" />
                    <span>Upload or select a .tar.gz archive to save.</span>
                  </div>
                )}

                {savedUploads.length > 0 ? (
                  <div className="sv-source-upload-history">
                    <div className="sv-source-upload-history-head">
                      <span>Project archive history</span>
                      <span>{savedUploads.length} saved</span>
                    </div>
                    <div className="sv-source-upload-list">
                      {savedUploads.slice(0, 6).map((item) => {
                        const selected = item.id === uploadId;
                        return (
                          <div
                            key={item.id}
                            className="sv-source-upload-row"
                            data-selected={selected ? "true" : undefined}
                          >
                            <div className="sv-source-upload-meta">
                              <strong>{item.filename}</strong>
                              <span className="mono">
                                {formatUploadSize(item.sizeBytes)} · {item.sha256.slice(0, 12)}
                              </span>
                            </div>
                            <div className="sv-source-upload-actions">
                              <button
                                type="button"
                                className="button button-small"
                                disabled={selected || busy}
                                onClick={() =>
                                  update({
                                    uploadId: item.id,
                                    uploadFilename: item.filename,
                                    uploadSha256: item.sha256,
                                  })
                                }
                              >
                                {selected ? "Selected" : "Use archive"}
                              </button>
                              <button
                                type="button"
                                className="icon-button"
                                aria-label={`Delete ${item.filename}`}
                                title={
                                  selected
                                    ? "Currently selected archive cannot be deleted"
                                    : `Delete ${item.filename}`
                                }
                                disabled={selected || busy}
                                onClick={() => deleteUploadMutation.mutate(item.id)}
                              >
                                <Trash2 size={15} aria-hidden="true" />
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                ) : null}
              </>
            ) : (
              <>
                <SourceField
                  key={type}
                  label={type === "github" ? "GitHub repository" : "Repository URL"}
                  name={type === "github" ? "github-repository" : "repository"}
                  type={type === "github" ? "text" : "url"}
                  className="mono"
                  value={type === "github" ? githubRepository : repository}
                  required
                  maxLength={type === "github" ? 300 : 1000}
                  pattern={
                    type === "github" ? "[A-Za-z0-9_.\\-]+/[A-Za-z0-9_.\\-]+" : undefined
                  }
                  validate={type === "git" ? repositoryError : undefined}
                  error={fieldError("SOURCE_REPOSITORY_OR_BRANCH")}
                  title={
                    type === "github"
                      ? "Enter the owner and repository, for example organization/app."
                      : undefined
                  }
                  placeholder={
                    type === "github"
                      ? "organization/repository"
                      : "https://git.example.com/team/application.git"
                  }
                  help={
                    type === "github"
                      ? "Enter the owner and repository name, for example organization/app."
                      : "Use HTTPS with a token, or ssh://git@hostname/owner/repository.git with a deploy key."
                  }
                  labelExtra={
                    type === "git" && gitProtocolLabel ? (
                      <span className="sv-source-meta-pill">{gitProtocolLabel}</span>
                    ) : null
                  }
                  onChange={(event) =>
                    update(
                      type === "github"
                        ? { githubRepository: event.target.value }
                        : { repository: event.target.value },
                    )
                  }
                />

                {type === "github" && githubRepoValid ? (
                  <div className="sv-source-repo-banner">
                    <a
                      href={`https://github.com/${trimmedGithubRepo}`}
                      target="_blank"
                      rel="noreferrer"
                      className="sv-source-repo-link mono"
                    >
                      <Info size={16} aria-hidden="true" />
                      <span>github.com / {trimmedGithubRepo}</span>
                    </a>
                    <div className="sv-source-repo-meta">
                      <span className="sv-source-meta-pill">
                        {github.data?.connected ||
                        (current.type === "git" && current.sharedGithub)
                          ? "Shared GitHub token"
                          : existingCredential
                            ? "Saved credentials"
                            : "Public access"}
                      </span>
                      {admin ? (
                        <a
                          href="/settings#github-connection"
                          className="sv-source-repo-settings-link"
                        >
                          Manage GitHub connection <ArrowRight size={12} aria-hidden="true" />
                        </a>
                      ) : null}
                    </div>
                  </div>
                ) : null}

                {type === "github" && admin && github.data?.connected ? (
                  <GithubSourcePicker
                    repository={githubRepository}
                    branch={branch}
                    disabled={busy}
                    onChange={(selection) =>
                      update({
                        githubRepository: selection.repository,
                        branch: selection.branch,
                      })
                    }
                  />
                ) : null}

                {sshSource ? (
                  <>
                    <SshFields
                      key={repository}
                      repository={repository}
                      knownHosts={draft.knownHosts}
                      publicKey={
                        !draft.rotateSsh &&
                        current.type === "git" &&
                        current.repository === repository
                          ? current.ssh?.publicKey
                          : undefined
                      }
                      rotate={draft.rotateSsh}
                      onKnownHosts={(value) => update({ knownHosts: value })}
                      onRotate={admin ? (value) => update({ rotateSsh: value }) : undefined}
                    />
                    {!admin ? (
                      <p className="source-section-hint">
                        Only an administrator can configure SSH deploy keys and trusted host keys.
                      </p>
                    ) : null}
                  </>
                ) : type === "github" ? (
                  !githubRepoValid ||
                  (admin && (github.isPending || github.isError)) ||
                  !admin ? (
                    <div className="source-connection">
                      <LockKeyhole size={17} aria-hidden="true" />
                      <div>
                        {admin && github.isPending ? (
                          <FeatureLoading label="Loading GitHub connection" />
                        ) : (
                          <>
                            <strong>
                              {github.data?.connected ||
                              (current.type === "git" && current.sharedGithub)
                                ? "GitHub connection configured"
                                : existingCredential
                                  ? "Saved repository credentials"
                                  : "Public repository access"}
                            </strong>
                            <p>
                              {github.data?.connected ||
                              (current.type === "git" && current.sharedGithub)
                                ? "The shared token will be used for this repository."
                                : existingCredential
                                  ? "The saved token is kept when the repository stays the same."
                                  : "Private repositories need a GitHub connection."}
                            </p>
                            {admin ? (
                              <a href="/settings#github-connection">
                                Manage GitHub connection{" "}
                                <ArrowRight size={13} aria-hidden="true" />
                              </a>
                            ) : (
                              <p>
                                Ask an administrator to configure access to private repositories.
                              </p>
                            )}
                          </>
                        )}
                        {admin && github.isError ? (
                          <>
                            <FeatureError error={github.error} />
                            <button
                              type="button"
                              className="button button-small"
                              onClick={() => void github.refetch()}
                            >
                              Retry connection
                            </button>
                          </>
                        ) : null}
                      </div>
                    </div>
                  ) : null
                ) : (
                  <fieldset className="source-auth">
                    <legend>Repository credentials</legend>
                    <label className="source-private-toggle">
                      <input
                        type="checkbox"
                        name="private-repository"
                        checked={privateGit}
                        onChange={(event) => update({ privateGit: event.target.checked })}
                        aria-controls={`${id}-credentials`}
                        aria-expanded={privateGit}
                      />
                      <span>
                        <strong>Private repository</strong>
                        <small>Authenticate with a username and access token.</small>
                      </span>
                      <LockKeyhole size={16} aria-hidden="true" />
                    </label>
                    {privateGit ? (
                      <div id={`${id}-credentials`} className="source-credentials">
                        <div className="source-cred-pair">
                          <SourceField
                            label="Git username"
                            name="git-username"
                            value={gitUsername}
                            autoComplete="username"
                            required
                            maxLength={256}
                            help="Token user or git account name."
                            onChange={(event) => update({ gitUsername: event.target.value })}
                          />
                          <div className="source-field">
                            <label htmlFor={`${id}-git-token`}>
                              Access token
                              {needsToken ? (
                                <span className="source-required" aria-hidden="true">
                                  *
                                </span>
                              ) : null}
                            </label>
                            <small id={`${id}-git-token-help`}>
                              {needsToken
                                ? "Use a token with read access. It is encrypted when saved."
                                : "Leave empty to keep the saved token."}
                            </small>
                            <div className="sv-source-password-wrap">
                              <input
                                id={`${id}-git-token`}
                                name="git-token"
                                type={showGitToken ? "text" : "password"}
                                value={gitToken}
                                autoComplete="new-password"
                                required={Boolean(needsToken)}
                                maxLength={4096}
                                placeholder={
                                  needsToken ? "Enter an access token" : "Saved token unchanged"
                                }
                                aria-describedby={`${id}-git-token-help`}
                                onChange={(event) => update({ gitToken: event.target.value })}
                              />
                              <button
                                type="button"
                                className="sv-ui-input-icon-btn"
                                aria-pressed={showGitToken}
                                aria-label={showGitToken ? "Hide access token" : "Show access token"}
                                onClick={() => setShowGitToken((prev) => !prev)}
                              >
                                {showGitToken ? (
                                  <EyeOff size={15} aria-hidden="true" />
                                ) : (
                                  <Eye size={15} aria-hidden="true" />
                                )}
                              </button>
                            </div>
                          </div>
                        </div>
                      </div>
                    ) : (
                      <div id={`${id}-credentials`} hidden />
                    )}
                  </fieldset>
                )}

                <SourceField
                  label="Branch or ref"
                  name="branch"
                  className="mono"
                  value={branch}
                  required
                  maxLength={200}
                  placeholder="main"
                  help="A branch, tag or commit to build."
                  error={fieldError("SOURCE_REPOSITORY_OR_BRANCH")}
                  onChange={(event) => update({ branch: event.target.value })}
                />

                {type === "github" ||
                selectedRepository.toLowerCase().startsWith("https://github.com/") ? (
                  <ToggleRow
                    name="github-commit-status"
                    title="Commit status"
                    description="Show deployment status (pending / success / failure) next to commits on GitHub."
                    checked={draft.githubCommitStatus}
                    onChange={(checked) => update({ githubCommitStatus: checked })}
                  />
                ) : null}
              </>
            )}
          </div>
        </section>

        {showBuildCard ? (
          <section className="surface sv-source-card">
            <header className="sv-source-card-header">
              <div className="sv-source-card-title-group">
                <div className="sv-source-card-icon">
                  <Hammer size={18} aria-hidden="true" />
                </div>
                <div>
                  <h3>Build</h3>
                  <p>
                    {type === "dockerfile"
                      ? "Docker BuildKit configuration and optional build-time environment."
                      : "Select how your source is turned into a container image."}
                  </p>
                </div>
              </div>
              <span className="sv-source-builder-badge">
                {type === "dockerfile" ? "Docker BuildKit" : builderLabel}
              </span>
            </header>

            <div className="sv-source-card-body">
              {type !== "dockerfile" ? (
                <>
                  <fieldset className="sv-builder-fieldset">
                    <legend>Build method</legend>
                    <RadioCardGroup
                      name={`${id}-builder`}
                      value={builder}
                      options={SOURCE_BUILDERS.map((item) => ({
                        value: item.value,
                        title: item.label,
                        description: item.description,
                      }))}
                      onChange={(next) => update({ builder: next })}
                    />
                  </fieldset>

                  {showDockerfileField ? (
                    <SourceField
                      label="Dockerfile"
                      name="dockerfile"
                      className="mono"
                      value={dockerfile}
                      required
                      maxLength={255}
                      placeholder="Dockerfile"
                      help="The name and path of your Dockerfile relative to the build context."
                      validate={buildPathError}
                      error={fieldError("SOURCE_DOCKERFILE")}
                      onChange={(event) => update({ dockerfile: event.target.value })}
                    />
                  ) : (
                    <div className="sv-source-build-note">
                      <FileCode2 size={16} aria-hidden="true" />
                      <p>
                        <strong>{builderLabel}</strong> inspects your build context automatically and
                        generates an image without requiring a Dockerfile.
                      </p>
                    </div>
                  )}
                </>
              ) : null}

              <details
                className="source-build-advanced"
                open={
                  buildSettingsOpen ||
                  Boolean(fieldError("SOURCE_CONTEXT") || fieldError("SOURCE_DOCKERFILE"))
                }
                onToggle={(event) => setBuildSettingsOpen(event.currentTarget.open)}
              >
                <summary>Advanced build settings</summary>
                <div className="sv-source-advanced-body">
                  {type !== "dockerfile" ? (
                    <SourceField
                      label="Build context"
                      name="context"
                      className="mono"
                      value={context}
                      required
                      maxLength={255}
                      placeholder="."
                      help="Relative to the repository root. Use . for the root."
                      validate={buildPathError}
                      error={fieldError("SOURCE_CONTEXT")}
                      onChange={(event) => update({ context: event.target.value })}
                    />
                  ) : null}

                  <label className="checkbox-label">
                    <input
                      type="checkbox"
                      name="generate-env-file"
                      checked={generateEnv}
                      aria-controls={`${id}-env-file`}
                      aria-expanded={generateEnv}
                      onChange={(event) => update({ generateEnv: event.target.checked })}
                    />
                    <span>Generate an environment file before building</span>
                  </label>
                  {generateEnv ? (
                    <div id={`${id}-env-file`}>
                      <SourceField
                        label="Environment file path"
                        name="env-file"
                        className="mono"
                        value={envFile}
                        required
                        maxLength={255}
                        placeholder=".env"
                        help="Relative to the build context. Includes environment values and secrets; your Dockerfile can include this file in the image."
                        validate={(value) =>
                          validEnvFilePath(value) && value !== dockerfile
                            ? ""
                            : "Use a relative file path outside Git and Docker build configuration files."
                        }
                        onChange={(event) => update({ envFile: event.target.value })}
                      />
                    </div>
                  ) : (
                    <div id={`${id}-env-file`} hidden />
                  )}

                  <fieldset className="sv-source-resources-fieldset">
                    <legend>Build resources (optional)</legend>
                    <div className="sv-source-resources-grid">
                      <SourceField
                        label="Build CPU quota (%)"
                        name="build-cpu-quota"
                        type="number"
                        className="mono"
                        min={10}
                        max={1600}
                        step={10}
                        value={buildCpuQuotaPercent}
                        placeholder="Default"
                        help="10% - 1600%."
                        onChange={(event) =>
                          update({ buildCpuQuotaPercent: event.target.value })
                        }
                      />
                      <SourceField
                        label="Build memory (MiB)"
                        name="build-memory-mb"
                        type="number"
                        className="mono"
                        min={128}
                        max={65536}
                        step={128}
                        value={buildMemoryMb}
                        placeholder="Default"
                        help="128 - 65536 MiB."
                        onChange={(event) => update({ buildMemoryMb: event.target.value })}
                      />
                      <SourceField
                        label="Build timeout (s)"
                        name="build-timeout-seconds"
                        type="number"
                        className="mono"
                        min={30}
                        max={1800}
                        step={30}
                        value={buildTimeoutSeconds}
                        placeholder="600"
                        help="30 - 1800 seconds."
                        onChange={(event) =>
                          update({ buildTimeoutSeconds: event.target.value })
                        }
                      />
                    </div>
                  </fieldset>
                </div>
              </details>

              {isGitLike ? (
                <>
                  <div className="source-check-row">
                    <button
                      type="button"
                      className="button"
                      aria-label={checkSource.isPending ? "Checking source" : undefined}
                      disabled={!checkSupported || busy}
                      onClick={(event) => {
                        if (event.currentTarget.form?.reportValidity()) {
                          checkSource.mutate({
                            repository: selectedRepository,
                            branch,
                            context,
                            dockerfile,
                            ...(builder !== "dockerfile" ? { builder } : {}),
                          });
                        }
                      }}
                    >
                      {checkSource.isPending ? (
                        <FeatureLoading label="Checking source" />
                      ) : (
                        <>
                          <ShieldCheck size={16} aria-hidden="true" />
                          Check source
                        </>
                      )}
                    </button>
                    <p>
                      {checkSupported
                        ? "Verify repository access, ref and build paths before deploying."
                        : "Save this source and its credentials to enable the access check."}
                    </p>
                  </div>
                  <span className="sr-only" aria-live="polite" aria-atomic="true">
                    {sourceFieldError?.message}
                  </span>
                  {checkSource.isSuccess ? (
                    <div className="source-check-success" role="status">
                      <Check size={17} aria-hidden="true" />
                      <p>
                        Source is accessible. Repository, ref and build paths checked.
                        <br />
                        <span>
                          Commit <code>{checkSource.data.commit.slice(0, 12)}</code>
                        </span>
                      </p>
                    </div>
                  ) : null}
                  <FeatureError error={sourceFieldError ? undefined : checkSource.error} />
                </>
              ) : null}

              <div className="source-tip">
                <Info size={17} aria-hidden="true" />
                <p>
                  Each deployment builds an immutable image from the configured source. Follow the
                  build output in Deployments.
                </p>
              </div>
            </div>
          </section>
        ) : null}

        {!isDatabase ? (
          <details
            className="surface sv-source-card sv-source-overrides"
            open={
              overridesOpen ||
              Boolean(commandErr || entrypointErr || workingDirErr || userErr)
            }
            onToggle={(event) => setOverridesOpen(event.currentTarget.open)}
          >
            <summary className="sv-source-overrides-summary">
              <div className="sv-source-card-title-group">
                <div className="sv-source-card-icon">
                  <Terminal size={18} aria-hidden="true" />
                </div>
                <div>
                  <h3>Execution &amp; Runtime Overrides</h3>
                  <p>
                    Override container command, entrypoint, working directory, user, or root filesystem permissions.
                  </p>
                </div>
              </div>
              <span className="sv-source-builder-badge">
                {activeOverrideCount > 0
                  ? `${activeOverrideCount} active`
                  : "Image defaults"}
              </span>
            </summary>

            <div className="sv-source-card-body sv-source-overrides-body">
              <SourceField
                label="Command override"
                name="command-override"
                className="mono"
                value={commandText}
                placeholder='npm run start -- --port "3000"'
                error={commandErr || undefined}
                help="Overrides Docker CMD. Arguments are shell-split with single and double quote support."
                onChange={(event) => update({ commandText: event.target.value })}
              />

              <SourceField
                label="Entrypoint override"
                name="entrypoint-override"
                className="mono"
                value={entrypointText}
                placeholder="/bin/sh -c"
                error={entrypointErr || undefined}
                help="Overrides Docker ENTRYPOINT. Leave blank to keep the container image entrypoint."
                onChange={(event) => update({ entrypointText: event.target.value })}
              />

              <div className="sv-source-resources-grid">
                <SourceField
                  label="Working directory"
                  name="working-dir"
                  className="mono"
                  value={workingDir}
                  maxLength={255}
                  placeholder="/app"
                  error={workingDirErr || undefined}
                  help="Absolute container path outside /proc, /sys, or /var/run/docker.sock."
                  onChange={(event) => update({ workingDir: event.target.value })}
                />
                <SourceField
                  label="Container user"
                  name="container-user"
                  className="mono"
                  value={user}
                  maxLength={64}
                  placeholder="node or 1000:1000"
                  error={userErr || undefined}
                  help="Username or UID[:GID] to run container processes as."
                  onChange={(event) => update({ user: event.target.value })}
                />
              </div>

              <ToggleRow
                name="read-only-rootfs"
                title="Read-only root filesystem"
                description="Mount the container root filesystem read-only. Store writable state in persistent mounts."
                checked={readOnly}
                disabled={busy || sharedManagedByAdmin}
                onChange={(checked) => update({ readOnly: checked })}
              />
            </div>
          </details>
        ) : null}
      </fieldset>

      <div className="source-save-error">
        <FeatureError
          error={
            runtimeValidationError
              ? new Error(runtimeValidationError)
              : save.error
          }
        />
      </div>

      <footer className="configuration-footer source-footer sv-source-footer">
        <div className="source-footer-note">
          <Info size={17} aria-hidden="true" />
          <div aria-live="polite" aria-atomic="true">
            <strong>
              {save.isSuccess && !dirty
                ? "Configuration saved"
                : dirty
                  ? "You have unsaved changes"
                  : "Configuration is up to date"}
            </strong>
            <p>
              {save.isSuccess && !dirty
                ? "Deploy this service to apply the saved configuration."
                : "Saving does not change the running deployment."}
            </p>
          </div>
        </div>
        <div className="source-footer-actions">
          {dirty ? (
            <button
              type="button"
              className="button"
              disabled={busy || deployPending || sharedManagedByAdmin}
              onClick={discard}
            >
              <RotateCcw size={15} aria-hidden="true" />
              Discard changes
            </button>
          ) : null}
          <button
            type="submit"
            className="button button-primary"
            aria-label={save.isPending ? "Saving configuration" : undefined}
            disabled={
              !dirty ||
              busy ||
              deployPending ||
              sharedManagedByAdmin ||
              !githubReady ||
              uploadMissing ||
              (sshSource && !admin)
            }
          >
            {save.isPending ? (
              <FeatureLoading label="Saving" />
            ) : (
              <>
                <Check size={16} aria-hidden="true" />
                Save configuration
              </>
            )}
          </button>
          {save.isSuccess && !dirty && onDeploy ? (
            <button
              type="button"
              className="button"
              disabled={busy || deployPending}
              onClick={onDeploy}
            >
              {deployPending ? (
                <FeatureLoading label="Deploying" />
              ) : (
                <>
                  <Rocket size={15} aria-hidden="true" />
                  Deploy now
                </>
              )}
            </button>
          ) : null}
        </div>
      </footer>
    </form>
  );
}
