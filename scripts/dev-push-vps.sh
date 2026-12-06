#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

# Workstation-side developer helper to push local builds or trigger dev URL/image updates on a test VPS.

SCRIPT_DIR=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
REPO_ROOT=$(cd -- "$SCRIPT_DIR/.." && pwd)
DEV_UPDATE_SCRIPT="$SCRIPT_DIR/dev-update.sh"
BUILD_INFO_FILE="$REPO_ROOT/apps/panel/src/server/generated-build-info.ts"
BUILD_INFO_BACKUP=
TEMP_TAR=

fail() { printf 'dev:vps: %s\n' "$*" >&2; return 1; }
log() { printf 'dev:vps: %s\n' "$*"; }

restore_build_info() {
  if [[ -n ${BUILD_INFO_BACKUP:-} && -f $BUILD_INFO_BACKUP ]]; then
    cp "$BUILD_INFO_BACKUP" "$BUILD_INFO_FILE" || true
    rm -f -- "$BUILD_INFO_BACKUP" || true
    BUILD_INFO_BACKUP=
  fi
}

cleanup() {
  restore_build_info
  if [[ -n ${TEMP_TAR:-} && -f $TEMP_TAR ]]; then
    rm -f -- "$TEMP_TAR" || true
  fi
}

tolower() {
  printf '%s' "$1" | tr '[:upper:]' '[:lower:]'
}

sha256_file() {
  python3 - "$1" <<'PY'
import hashlib, sys
h = hashlib.sha256()
with open(sys.argv[1], 'rb') as fh:
    while True:
        chunk = fh.read(65536)
        if not chunk:
            break
        h.update(chunk)
print(h.hexdigest())
PY
}

pack_repo_tarball() {
  local dest=$1
  [[ -f $REPO_ROOT/Dockerfile && -f $REPO_ROOT/apps/panel/package.json ]] || fail "Expected Servus monorepo root at $REPO_ROOT"
  local dest_dir
  dest_dir=$(dirname "$dest")
  mkdir -p "$dest_dir"
  COPYFILE_DISABLE=1 tar -C "$REPO_ROOT" \
    --exclude='./.git' \
    --exclude='.git' \
    --exclude='node_modules' \
    --exclude='dist' \
    --exclude='./apps/website/public/install.sh' \
    --exclude='.data' \
    --exclude='.data-sandbox' \
    --exclude='.turbo' \
    --exclude='artifacts' \
    --exclude='design' \
    --exclude='.wrangler' \
    --exclude='.env' \
    --exclude='.env.*' \
    --exclude='.DS_Store' \
    --exclude='*.sqlite' \
    --exclude='*.sqlite-*' \
    -czf "$dest" .
}

default_revision_and_label() {
  local tarball_sha=$1
  local dirty=0 head_sha="" short_sha="" branch=""
  if command -v git >/dev/null 2>&1 && git -C "$REPO_ROOT" rev-parse --git-dir >/dev/null 2>&1; then
    head_sha=$(git -C "$REPO_ROOT" rev-parse HEAD 2>/dev/null || true)
    short_sha=$(git -C "$REPO_ROOT" rev-parse --short HEAD 2>/dev/null || true)
    branch=$(git -C "$REPO_ROOT" rev-parse --abbrev-ref HEAD 2>/dev/null || true)
    if [[ -n $(git -C "$REPO_ROOT" status --porcelain --untracked-files=all -- Dockerfile apps/panel package.json package-lock.json deployment scripts/servus-client.mjs scripts/servus.mjs scripts/servus-mcp.mjs 2>/dev/null || true) ]]; then
      dirty=1
    fi
  fi

  local rev label
  if (( ! dirty )) && [[ $head_sha =~ ^[0-9a-f]{40}$ ]]; then
    rev=$head_sha
  else
    rev=${tarball_sha:0:40}
  fi

  if [[ -n $branch && -n $short_sha ]]; then
    label="${branch}-${short_sha}"
    if (( dirty )); then
      label="${label}-dirty"
    fi
  else
    label="local-${tarball_sha:0:12}"
  fi
  label=$(printf '%s' "$label" | tr -c 'a-zA-Z0-9._-' '-' | cut -c1-64)
  printf '%s %s\n' "$rev" "$label"
}

fast_dist_source_sha() {
  python3 - "$REPO_ROOT" <<'PY'
import hashlib, os, sys
root = sys.argv[1]
panel = os.path.join(root, 'apps', 'panel')
h = hashlib.sha256()
candidates = [
    os.path.join(panel, 'package.json'),
    os.path.join(panel, 'index.html'),
    os.path.join(panel, 'vite.config.ts'),
    os.path.join(panel, 'tsconfig.json'),
    os.path.join(panel, 'tsconfig.server.json'),
    os.path.join(panel, 'tsconfig.web.json'),
]
src_root = os.path.join(panel, 'src')
for dirpath, dirnames, filenames in os.walk(src_root):
    dirnames.sort()
    for name in sorted(filenames):
        p = os.path.join(dirpath, name)
        if name == 'generated-build-info.ts':
            continue
        candidates.append(p)
for path in candidates:
    if not os.path.isfile(path):
        continue
    rel = os.path.relpath(path, root).replace(os.sep, '/')
    h.update(rel.encode('utf-8'))
    h.update(b'\0')
    with open(path, 'rb') as fh:
        while True:
            chunk = fh.read(65536)
            if not chunk:
                break
            h.update(chunk)
    h.update(b'\0')
print(h.hexdigest())
PY
}

usage() {
  cat <<'USAGE'
Usage: npm run dev:vps -- [OPTIONS]

Developer-only helper for deploying local/dev Servus builds to a test VPS outside GitHub.

Connection (required unless --pack-only):
  --host <user@host>      SSH target (or env SERVUS_DEV_VPS_HOST)
  --key <path>            SSH identity file (or env SERVUS_DEV_VPS_KEY)
  --port <num>            SSH port (or env SERVUS_DEV_VPS_PORT)

Actions (default when --host is set: pack local repo, upload via SSH, build & start dev panel):
  --fast-dist             Build panel dist locally, layer onto running VPS image (~5s), and restart
                          (requires unchanged node_modules and system tools in the base VPS image)
  --url <http(s)://...>   Tell the VPS to pull a dev build archive from an HTTP(S) URL
  --image <ref>           Tell the VPS to deploy an existing/pullable dev Docker image ref
  --pack-only <file>      Pack a clean local tarball without SSH and print its SHA-256 + remote command
  --status                Show current mode (dev vs signed), image, systemd units, and health on VPS
  --restore-signed        Restore the original signed Servus release on the VPS
  --help, -h              Show this help message

Options:
  --header "Name: Value"  HTTP header forwarded for --url (repeatable)
  --sha256 <64-hex>       Expected archive SHA-256 (optional; auto-computed for local push & --pack-only)
  --revision <40-hex>     Explicit 40-char lowercase Git SHA for SERVUS_BUILD_REVISION
  --label <text>          Short label (1-64 [a-zA-Z0-9._-]) attached to the dev image/state
  --no-pull               Pass --no-pull when using --image
USAGE
}

OPT_HOST=${SERVUS_DEV_VPS_HOST:-}
OPT_KEY=${SERVUS_DEV_VPS_KEY:-}
OPT_PORT=${SERVUS_DEV_VPS_PORT:-}
OPT_MODE=push
OPT_URL=
OPT_IMAGE=
OPT_PACK_ONLY=
OPT_SHA256=
OPT_REVISION=
OPT_LABEL=
OPT_NO_PULL=0
OPT_HEADERS=()

parse_args() {
  local action_set=0
  while (( $# )); do
    case "$1" in
      --help|-h) usage; return 2 ;;
      --host) (( $# >= 2 )) || fail 'Missing value for --host'; OPT_HOST=$2; shift 2 ;;
      --key) (( $# >= 2 )) || fail 'Missing value for --key'; OPT_KEY=$2; shift 2 ;;
      --port) (( $# >= 2 )) || fail 'Missing value for --port'; [[ $2 =~ ^[0-9]+$ ]] || fail 'Invalid SSH port.'; OPT_PORT=$2; shift 2 ;;
      --fast-dist) OPT_MODE=fast-dist; action_set=$((action_set + 1)); shift ;;
      --url) (( $# >= 2 )) || fail 'Missing value for --url'; OPT_MODE=url; OPT_URL=$2; action_set=$((action_set + 1)); shift 2 ;;
      --image) (( $# >= 2 )) || fail 'Missing value for --image'; OPT_MODE=image; OPT_IMAGE=$2; action_set=$((action_set + 1)); shift 2 ;;
      --pack-only) (( $# >= 2 )) || fail 'Missing path for --pack-only'; OPT_MODE=pack; OPT_PACK_ONLY=$2; action_set=$((action_set + 1)); shift 2 ;;
      --status) OPT_MODE=status; action_set=$((action_set + 1)); shift ;;
      --restore-signed) OPT_MODE=restore; action_set=$((action_set + 1)); shift ;;
      --header) (( $# >= 2 )) || fail 'Missing value for --header'; OPT_HEADERS+=("$2"); shift 2 ;;
      --sha256) (( $# >= 2 )) || fail 'Missing value for --sha256'; OPT_SHA256=$(tolower "$2"); shift 2 ;;
      --revision) (( $# >= 2 )) || fail 'Missing value for --revision'; OPT_REVISION=$2; shift 2 ;;
      --label) (( $# >= 2 )) || fail 'Missing value for --label'; OPT_LABEL=$2; shift 2 ;;
      --no-pull) OPT_NO_PULL=1; shift ;;
      *) fail "Unknown option: $1" ;;
    esac
  done

  if (( action_set > 1 )); then
    fail 'Specify at most one action: --fast-dist, --url, --image, --pack-only, --status, or --restore-signed.'
  fi
  if [[ -n $OPT_SHA256 && ! $OPT_SHA256 =~ ^[0-9a-f]{64}$ ]]; then
    fail 'SHA-256 must be 64 hexadecimal characters.'
  fi
  if [[ -n $OPT_REVISION && ! $OPT_REVISION =~ ^[0-9a-f]{40}$ ]]; then
    fail 'Revision must be 40 lowercase hexadecimal characters.'
  fi
  if [[ -n $OPT_LABEL && ! $OPT_LABEL =~ ^[a-zA-Z0-9._-]{1,64}$ ]]; then
    fail 'Label must be 1-64 characters of [a-zA-Z0-9._-].'
  fi
  if (( ${#OPT_HEADERS[@]} > 0 )) && [[ $OPT_MODE != url ]]; then
    fail '--header can only be used with --url.'
  fi
  if (( OPT_NO_PULL )) && [[ $OPT_MODE != image ]]; then
    fail '--no-pull can only be used with --image.'
  fi
  if [[ $OPT_MODE != pack && -z $OPT_HOST ]]; then
    fail 'Specify --host <user@host> (or SERVUS_DEV_VPS_HOST).'
  fi
}

ssh_cmd() {
  local opts=(-o BatchMode=yes)
  if [[ -n $OPT_KEY ]]; then
    opts+=(-i "$OPT_KEY")
  fi
  if [[ -n $OPT_PORT ]]; then
    opts+=(-p "$OPT_PORT")
  fi
  ssh "${opts[@]}" "$OPT_HOST" "$@"
}

sync_remote_cli() {
  [[ -f $DEV_UPDATE_SCRIPT ]] || fail "Missing $DEV_UPDATE_SCRIPT"
  log "Installing/updating /usr/local/sbin/servus-dev-update on $OPT_HOST."
  ssh_cmd '
    set -eu
    SUDO=""
    if [ "$(id -u)" -ne 0 ]; then SUDO="sudo "; fi
    tmp=$(mktemp /tmp/servus-dev-cli.XXXXXXXX)
    trap "rm -f \"\$tmp\"" EXIT
    chmod 600 "$tmp"
    cat > "$tmp"
    ${SUDO}install -d -m 0755 -o root -g root /usr/local/sbin
    ${SUDO}install -m 0700 -o root -g root "$tmp" /usr/local/sbin/servus-dev-update
  ' < "$DEV_UPDATE_SCRIPT"
}

main() {
  local parse_rc=0
  parse_args "$@" || parse_rc=$?
  if (( parse_rc == 2 )); then
    return 0
  elif (( parse_rc != 0 )); then
    return "$parse_rc"
  fi

  trap cleanup EXIT

  if [[ $OPT_MODE == pack ]]; then
    log "Packing local Servus source archive to $OPT_PACK_ONLY."
    pack_repo_tarball "$OPT_PACK_ONLY"
    local sha rev label
    sha=$(sha256_file "$OPT_PACK_ONLY")
    read -r rev label <<< "$(default_revision_and_label "$sha")"
    if [[ -n $OPT_REVISION ]]; then rev=$OPT_REVISION; fi
    if [[ -n $OPT_LABEL ]]; then label=$OPT_LABEL; fi
    printf 'archive: %s\n' "$OPT_PACK_ONLY"
    printf 'sha256: %s\n' "$sha"
    printf 'revision: %s\n' "$rev"
    printf 'label: %s\n' "$label"
    printf 'remote_command: sudo /usr/local/sbin/servus-dev-update --url <YOUR_ARCHIVE_URL> --sha256 %s --revision %s --label %s\n' "$sha" "$rev" "$label"
    return 0
  fi

  sync_remote_cli

  case "$OPT_MODE" in
    status)
      ssh_cmd 'SUDO=""; [ "$(id -u)" -ne 0 ] && SUDO="sudo "; ${SUDO}/usr/local/sbin/servus-dev-update --status'
      ;;
    restore)
      ssh_cmd 'SUDO=""; [ "$(id -u)" -ne 0 ] && SUDO="sudo "; ${SUDO}/usr/local/sbin/servus-dev-update --restore-signed'
      ;;
    image)
      local remote_args=(--image "$OPT_IMAGE")
      if (( OPT_NO_PULL )); then remote_args+=(--no-pull); fi
      if [[ -n $OPT_LABEL ]]; then remote_args+=(--label "$OPT_LABEL"); fi
      local escaped
      escaped=$(printf '%q ' "${remote_args[@]}")
      ssh_cmd "SUDO=''; [ \"\$(id -u)\" -ne 0 ] && SUDO='sudo '; \${SUDO}/usr/local/sbin/servus-dev-update $escaped"
      ;;
    url)
      local remote_args=(--url "$OPT_URL")
      if [[ -n $OPT_SHA256 ]]; then remote_args+=(--sha256 "$OPT_SHA256"); fi
      if [[ -n $OPT_REVISION ]]; then remote_args+=(--revision "$OPT_REVISION"); fi
      if [[ -n $OPT_LABEL ]]; then remote_args+=(--label "$OPT_LABEL"); fi
      local h
      for h in ${OPT_HEADERS[@]+"${OPT_HEADERS[@]}"}; do
        remote_args+=(--header "$h")
      done
      local escaped
      escaped=$(printf '%q ' "${remote_args[@]}")
      ssh_cmd "SUDO=''; [ \"\$(id -u)\" -ne 0 ] && SUDO='sudo '; \${SUDO}/usr/local/sbin/servus-dev-update $escaped"
      ;;
    fast-dist)
      command -v node >/dev/null 2>&1 || fail 'node is required for --fast-dist.'
      command -v npm >/dev/null 2>&1 || fail 'npm is required for --fast-dist.'
      local pkg_version fast_sha rev label
      pkg_version=$(python3 - "$REPO_ROOT/apps/panel/package.json" <<'PY'
import json, sys
with open(sys.argv[1], 'r', encoding='utf-8') as fh:
    print(json.load(fh)['version'])
PY
)
      fast_sha=$(fast_dist_source_sha)
      read -r rev label <<< "$(default_revision_and_label "$fast_sha")"
      if [[ -n $OPT_REVISION ]]; then rev=$OPT_REVISION; fi
      if [[ -n $OPT_LABEL ]]; then label=$OPT_LABEL; fi

      BUILD_INFO_BACKUP=$(mktemp "${TMPDIR:-/tmp}/servus-build-info.XXXXXXXX")
      cp "$BUILD_INFO_FILE" "$BUILD_INFO_BACKUP"
      log "Building local @servus/panel dist (version=$pkg_version, revision=$rev, label=$label)."
      (
        cd "$REPO_ROOT"
        SERVUS_BUILD_VERSION="$pkg_version" SERVUS_BUILD_REVISION="$rev" \
          node apps/panel/src/server/write-build-info.mjs apps/panel/package.json apps/panel/src/server/generated-build-info.ts
        npm run build --workspace=@servus/panel
      )
      restore_build_info

      TEMP_TAR=$(mktemp "${TMPDIR:-/tmp}/servus-fast-dist.XXXXXXXX.tar.gz")
      [[ -d $REPO_ROOT/apps/panel/dist ]] || fail "Missing built dist directory at $REPO_ROOT/apps/panel/dist"
      COPYFILE_DISABLE=1 tar -C "$REPO_ROOT/apps/panel" -czf "$TEMP_TAR" dist

      local tag
      tag="servus-dev:$(date -u +%Y%m%d%H%M%S)-${rev:0:12}"
      log "Uploading dist archive to $OPT_HOST and layering $tag."
      local q_version q_rev q_label q_tag
      q_version=$(printf '%q' "$pkg_version")
      q_rev=$(printf '%q' "$rev")
      q_label=$(printf '%q' "$label")
      q_tag=$(printf '%q' "$tag")
      ssh_cmd "
        set -eu
        SUDO=''
        if [ \"\$(id -u)\" -ne 0 ]; then SUDO='sudo '; fi
        tmpdir=\$(mktemp -d /tmp/servus-fast-dist.XXXXXXXX)
        trap 'rm -rf \"\$tmpdir\"' EXIT
        tar -xzf - -C \"\$tmpdir\"
        chmod -R u+rwX,go+rX \"\$tmpdir/dist\"
        base_image=\$(\${SUDO}docker inspect servus-api-1 --format '{{.Config.Image}}' 2>/dev/null || true)
        if [ -z \"\$base_image\" ]; then
          cid=\$(\${SUDO}docker ps -q --filter label=com.docker.compose.service=api | head -n1 || true)
          if [ -n \"\$cid\" ]; then
            base_image=\$(\${SUDO}docker inspect \"\$cid\" --format '{{.Config.Image}}' 2>/dev/null || true)
          fi
        fi
        [ -n \"\$base_image\" ] || { echo 'dev:vps: Could not determine running Servus API base image on VPS; run default push once first.' >&2; exit 1; }
        cat > \"\$tmpdir/Dockerfile\" <<DOCKER
FROM \$base_image
USER root
RUN rm -rf /app/dist
COPY --chown=node:node dist /app/dist
USER node
LABEL io.servus.dev=\"true\" \\
      org.opencontainers.image.version=\"v\"$q_version \\
      org.opencontainers.image.revision=$q_rev \\
      io.servus.dev.label=$q_label
DOCKER
        \${SUDO}docker build -t $q_tag \"\$tmpdir\"
        \${SUDO}/usr/local/sbin/servus-dev-update --image $q_tag --no-pull --label $q_label
      " < "$TEMP_TAR"
      ;;
    push)
      TEMP_TAR=$(mktemp "${TMPDIR:-/tmp}/servus-dev-push.XXXXXXXX.tar.gz")
      log "Packing local Servus workspace."
      pack_repo_tarball "$TEMP_TAR"
      local sha rev label
      sha=$(sha256_file "$TEMP_TAR")
      read -r rev label <<< "$(default_revision_and_label "$sha")"
      if [[ -n $OPT_REVISION ]]; then rev=$OPT_REVISION; fi
      if [[ -n $OPT_LABEL ]]; then label=$OPT_LABEL; fi
      log "Uploading archive (sha256=${sha:0:12}..., revision=$rev, label=$label) to $OPT_HOST."
      local escaped
      escaped=$(printf '%q ' --sha256 "$sha" --revision "$rev" --label "$label")
      ssh_cmd "
        set -eu
        SUDO=''
        if [ \"\$(id -u)\" -ne 0 ]; then SUDO='sudo '; fi
        tmp=\$(mktemp /tmp/servus-dev-upload.XXXXXXXX.tar.gz)
        trap 'rm -f \"\$tmp\"' EXIT
        chmod 600 \"\$tmp\"
        cat > \"\$tmp\"
        \${SUDO}/usr/local/sbin/servus-dev-update --file \"\$tmp\" $escaped
      " < "$TEMP_TAR"
      ;;
  esac
}

if [[ ${SERVUS_DEV_PUSH_LIBRARY:-0} != 1 ]]; then
  main "$@"
fi
