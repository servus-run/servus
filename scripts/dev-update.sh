#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

# Developer-only CLI for switching a test Servus VPS to a local/dev build outside GitHub.
# Never shipped in customer releases or exposed in panel UI/API.

SERVUS_DEV_TEMP_DIR=
SERVUS_DEV_CURL_CFG=
SERVUS_DEV_CONFIG_DIR=${SERVUS_DEV_CONFIG_DIR:-/etc/servus}
SERVUS_DEV_STATE_DIR=${SERVUS_DEV_STATE_DIR:-/var/lib/servus-dev}

fail() { printf 'servus-dev-update: %s\n' "$*" >&2; return 1; }
log() { printf 'servus-dev-update: %s\n' "$*"; }

cleanup_dev_update() {
  if [[ -n ${SERVUS_DEV_CURL_CFG:-} && -e $SERVUS_DEV_CURL_CFG ]]; then
    rm -f -- "$SERVUS_DEV_CURL_CFG" || true
  fi
  if [[ -n ${SERVUS_DEV_TEMP_DIR:-} && -d $SERVUS_DEV_TEMP_DIR ]]; then
    rm -rf -- "$SERVUS_DEV_TEMP_DIR" || true
  fi
}

tolower() {
  printf '%s' "$1" | tr '[:upper:]' '[:lower:]'
}

validate_url() {
  local value=$1
  [[ ${#value} -le 2048 && $value =~ ^https?://[^[:space:]]+$ ]] || fail 'URL must use http:// or https:// without whitespace.'
}

validate_sha256() {
  local value
  value=$(tolower "$1")
  [[ $value =~ ^[0-9a-f]{64}$ ]] || fail 'SHA-256 checksum must be 64 hexadecimal characters.'
}

validate_revision() {
  [[ $1 =~ ^[0-9a-f]{40}$ ]] || fail 'Revision must be a 40-character lowercase hexadecimal Git SHA.'
}

validate_label() {
  [[ $1 =~ ^[a-zA-Z0-9._-]{1,64}$ ]] || fail 'Label must be 1-64 characters of [a-zA-Z0-9._-].'
}

validate_header_line() {
  if ! python3 - "$1" <<'PY'
import sys
value = sys.argv[1]
if any(ch in value for ch in ('\r', '\n', '\0')):
    raise SystemExit(1)
if ':' not in value:
    raise SystemExit(1)
name, _ = value.split(':', 1)
if not name.strip() or any(ch.isspace() for ch in name.strip()):
    raise SystemExit(1)
PY
  then
    fail 'Header must be formatted as "Name: Value" without control characters.'
  fi
}

validate_dir_arg() {
  [[ -n $1 && $1 == /* && $1 != / && $1 != *".."* ]] || fail "Invalid directory path: $1"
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

read_env_value() {
  local env_file=$1 key=$2
  python3 - "$env_file" "$key" <<'PY'
import sys
path, target = sys.argv[1], sys.argv[2]
try:
    with open(path, 'r', encoding='utf-8') as fh:
        for raw in fh:
            line = raw.rstrip('\r\n')
            if not line or line.startswith('#') or '=' not in line:
                continue
            k, v = line.split('=', 1)
            if k == target:
                print(v)
                raise SystemExit(0)
except FileNotFoundError:
    pass
PY
}

trusted_docker() {
  env DOCKER_HOST=unix:///var/run/docker.sock DOCKER_CONTEXT=default /usr/bin/docker "$@"
}

trusted_build_docker() {
  local nice_prefix=()
  if command -v ionice >/dev/null 2>&1; then nice_prefix+=(ionice -c 3); fi
  if command -v nice >/dev/null 2>&1; then nice_prefix+=(nice -n 15); fi
  env DOCKER_HOST=unix:///var/run/docker.sock DOCKER_CONTEXT=default "${nice_prefix[@]}" /usr/bin/docker "$@"
}

dev_host_cpu_count() {
  local cpus=${SERVUS_HOST_CPUS:-}
  if [[ -z $cpus ]]; then
    cpus=$(nproc 2>/dev/null || getconf _NPROCESSORS_ONLN 2>/dev/null || echo 1)
  fi
  [[ $cpus =~ ^[1-9][0-9]*$ ]] || cpus=1
  printf '%s\n' "$cpus"
}

dev_host_memory_mb() {
  local mem_mb=${SERVUS_HOST_MEM_MB:-}
  if [[ -z $mem_mb && -r /proc/meminfo ]]; then
    mem_mb=$(awk '/^MemTotal:/ { print int($2 / 1024); exit }' /proc/meminfo 2>/dev/null || true)
  fi
  [[ $mem_mb =~ ^[1-9][0-9]*$ ]] || mem_mb=2048
  printf '%s\n' "$mem_mb"
}

dev_build_resource_args() {
  local cpus mem_mb cpu_pct mem_cap cgroup_root=${SERVUS_CGROUP_ROOT:-/sys/fs/cgroup}
  cpus=$(dev_host_cpu_count)
  mem_mb=$(dev_host_memory_mb)
  if (( cpus <= 1 )); then
    cpu_pct=60
  elif (( cpus == 2 )); then
    cpu_pct=100
  else
    local reserve=$(( (cpus * 25 + 99) / 100 ))
    if (( reserve < 1 )); then reserve=1; fi
    cpu_pct=$(( (cpus - reserve) * 100 ))
  fi
  if (( mem_mb <= 2560 )); then
    mem_cap=$(( mem_mb / 2 ))
    if (( mem_cap < 512 )); then mem_cap=512; fi
    if (( mem_cap > 1024 )); then mem_cap=1024; fi
  else
    mem_cap=$(( mem_mb * 65 / 100 ))
    if (( mem_cap < 1024 )); then mem_cap=1024; fi
    if (( mem_cap > 8192 )); then mem_cap=8192; fi
  fi
  printf '%s\n' --cpu-shares 256 --cpu-period 100000 --cpu-quota "$(( cpu_pct * 1000 ))" --memory "${mem_cap}m"
  if [[ -d $cgroup_root/servus-builds.slice ]]; then
    printf '%s\n' --cgroup-parent servus-builds.slice
  fi
}

host_docker_arch() {
  local machine
  machine=$(uname -m)
  case "$machine" in
    x86_64|amd64) printf 'amd64' ;;
    aarch64|arm64) printf 'arm64' ;;
    *) fail "Unsupported host architecture: $machine" ;;
  esac
}

detect_and_extract_archive() {
  local archive_path=$1 dest_dir=$2
  python3 - "$archive_path" "$dest_dir" <<'PY'
import os
import posixpath
import shutil
import stat
import sys
import tarfile

archive_path, dest_dir = sys.argv[1], sys.argv[2]
if not os.path.isfile(archive_path):
    raise SystemExit('Archive file does not exist.')

os.makedirs(dest_dir, mode=0o755, exist_ok=True)

def clean_member_parts(name: str):
    raw = name.replace('\\', '/')
    if raw.startswith('/'):
        raise SystemExit(f'Unsafe absolute archive path: {name}')
    parts = [p for p in raw.split('/') if p not in ('', '.')]
    if any(p == '..' for p in parts):
        raise SystemExit(f'Unsafe traversal path in archive: {name}')
    return parts

try:
    tf = tarfile.open(archive_path, 'r:*')
except tarfile.TarError as exc:
    raise SystemExit(f'Cannot read archive: {exc}')

with tf:
    members = tf.getmembers()
    if not members:
        raise SystemExit('Archive is empty.')

    normalized = []
    for m in members:
        if m.ischr() or m.isblk() or m.isfifo():
            raise SystemExit(f'Unsupported special file in archive: {m.name}')
        parts = clean_member_parts(m.name)
        if not parts:
            continue
        if m.issym():
            if os.path.isabs(m.linkname):
                raise SystemExit(f'Unsafe absolute symlink in archive: {m.name}')
            joined = posixpath.normpath(posixpath.join(posixpath.dirname('/'.join(parts)), m.linkname))
            if joined == '..' or joined.startswith('../') or os.path.isabs(joined):
                raise SystemExit(f'Symlink escapes archive root: {m.name} -> {m.linkname}')
        elif m.islnk():
            target_parts = clean_member_parts(m.linkname)
            if not target_parts:
                raise SystemExit(f'Invalid hardlink in archive: {m.name}')
        elif not (m.isdir() or m.isreg()):
            raise SystemExit(f'Unsupported tar entry type: {m.name}')
        normalized.append((m, parts))

    paths = {'/'.join(parts) for _, parts in normalized}
    top_dirs = {parts[0] for m, parts in normalized if len(parts) > 1 or m.isdir()}

    strip_prefix = None
    if 'Dockerfile' in paths and 'apps/panel/package.json' in paths:
        kind = 'source'
    elif len(top_dirs) == 1:
        prefix = next(iter(top_dirs))
        if f'{prefix}/Dockerfile' in paths and f'{prefix}/apps/panel/package.json' in paths:
            kind = 'source'
            strip_prefix = prefix
        elif 'manifest.json' in paths or 'oci-layout' in paths:
            kind = 'docker-image'
        else:
            raise SystemExit('Archive must contain either a Servus source checkout (Dockerfile + apps/panel/package.json) or a Docker image tar (manifest.json / oci-layout).')
    elif 'manifest.json' in paths or 'oci-layout' in paths:
        kind = 'docker-image'
    else:
        raise SystemExit('Archive must contain either a Servus source checkout (Dockerfile + apps/panel/package.json) or a Docker image tar (manifest.json / oci-layout).')

    if kind == 'docker-image':
        print('docker-image')
        raise SystemExit(0)

    dest_real = os.path.realpath(dest_dir)
    for m, parts in normalized:
        rel_parts = parts
        if strip_prefix is not None:
            if parts[0] != strip_prefix:
                continue
            rel_parts = parts[1:]
        if not rel_parts:
            continue
        target_path = os.path.join(dest_real, *rel_parts)
        if os.path.commonpath([dest_real, os.path.abspath(target_path)]) != dest_real:
            raise SystemExit(f'Path escapes destination: {m.name}')
        if m.isdir():
            os.makedirs(target_path, mode=0o755, exist_ok=True)
        elif m.issym():
            os.makedirs(os.path.dirname(target_path), mode=0o755, exist_ok=True)
            if os.path.lexists(target_path):
                os.unlink(target_path)
            os.symlink(m.linkname, target_path)
        elif m.islnk():
            link_parts = clean_member_parts(m.linkname)
            if strip_prefix is not None and link_parts and link_parts[0] == strip_prefix:
                link_parts = link_parts[1:]
            link_target = os.path.join(dest_real, *link_parts)
            if os.path.commonpath([dest_real, os.path.abspath(link_target)]) != dest_real:
                raise SystemExit(f'Hardlink escapes destination: {m.name}')
            os.makedirs(os.path.dirname(target_path), mode=0o755, exist_ok=True)
            if os.path.lexists(target_path):
                os.unlink(target_path)
            os.link(link_target, target_path)
        elif m.isreg():
            os.makedirs(os.path.dirname(target_path), mode=0o755, exist_ok=True)
            src = tf.extractfile(m)
            if src is None:
                raise SystemExit(f'Could not extract {m.name}')
            with src, open(target_path, 'wb') as out:
                shutil.copyfileobj(src, out, 65536)
            mode = 0o755 if (m.mode & 0o111) else 0o644
            os.chmod(target_path, mode)

    print('source')
PY
}

render_dev_compose() {
  local output_path=$1
  local dir tmp
  dir=$(dirname "$output_path")
  tmp=$(mktemp "$dir/.compose-dev.XXXXXXXX")
  cat > "$tmp" <<'YAML'
name: servus
x-runtime: &runtime
  image: ${SERVUS_DEV_IMAGE:?Missing dev image}
  environment: &runtime-env
    PANEL_DATA_DIR: ${SERVUS_DATA_DIR:-/var/lib/servus}
    PANEL_INGRESS_PORT: ${SERVUS_INGRESS_PORT:-80}
  volumes:
    - ${SERVUS_DATA_DIR:-/var/lib/servus}:${SERVUS_DATA_DIR:-/var/lib/servus}
  entrypoint: [/usr/local/bin/node]
  restart: unless-stopped
  init: true
services:
  api:
    <<: *runtime
    command: [dist/server/index.js]
    cpu_shares: 2048
    oom_score_adj: -500
    environment:
      <<: *runtime-env
      PANEL_HOST: 0.0.0.0
      PANEL_PORT: 4180
      PANEL_ALLOWED_ORIGINS: ${SERVUS_ALLOWED_ORIGINS:?Missing allowed origins}
      PANEL_SECURE_COOKIES: ${SERVUS_SECURE_COOKIES:-false}
      PANEL_TRUSTED_PROXY_SECRET: ${SERVUS_TRUSTED_PROXY_SECRET:-}
      PANEL_HOST_DOMAINS_API_URL: ${SERVUS_HOST_DOMAINS_API_URL:-https://api.servus.run}
      PANEL_HOST_DOMAINS_AUTOMATIC: ${SERVUS_HOST_DOMAINS_AUTOMATIC:-true}
      PANEL_TEMPLATES_CATALOG_URL: ${SERVUS_TEMPLATES_CATALOG_URL:-}
      PANEL_UPDATER_APPLY_ENABLED: "false"
    ports:
      - ${SERVUS_BIND_ADDRESS:-0.0.0.0}:${SERVUS_PORT:-4180}:4180
    depends_on:
      agent:
        condition: service_healthy
    healthcheck:
      test: [CMD, node, -e, "fetch('http://127.0.0.1:4180/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
      interval: 10s
      timeout: 5s
      start_period: 20s
      retries: 12
  worker:
    <<: *runtime
    command: [dist/worker/index.js]
    cpu_shares: 1024
    oom_score_adj: -300
    depends_on:
      agent:
        condition: service_healthy
      api:
        condition: service_healthy
  agent:
    <<: *runtime
    command: [dist/agent/index.js]
    cpu_shares: 2048
    oom_score_adj: -500
    group_add:
      - ${SERVUS_DOCKER_GID:?Missing Docker socket group}
    volumes:
      - ${SERVUS_DATA_DIR:-/var/lib/servus}:${SERVUS_DATA_DIR:-/var/lib/servus}
      - /var/run/docker.sock:/var/run/docker.sock
    healthcheck:
      test: [CMD, node, --input-type=module, -e, "import {runtimeStatus} from './dist/agent/client.js'; runtimeStatus().then(s=>process.exit(s.online?0:1)).catch(()=>process.exit(1))"]
      interval: 5s
      timeout: 10s
      start_period: 10s
      retries: 24
YAML
  chmod 0600 "$tmp"
  mv -f "$tmp" "$output_path"
}

derive_source_revision() {
  local source_dir=$1 fallback_hash=${2:-}
  python3 - "$source_dir" "$fallback_hash" <<'PY'
import hashlib, os, re, subprocess, sys

src, fallback = sys.argv[1], sys.argv[2]
if re.fullmatch(r'[0-9a-f]{40,}', fallback):
    print(fallback[:40])
    raise SystemExit(0)

if os.path.isdir(os.path.join(src, '.git')):
    try:
        st = subprocess.check_output(['git', '-C', src, 'status', '--porcelain'], text=True, stderr=subprocess.DEVNULL)
        if not st.strip():
            sha = subprocess.check_output(['git', '-C', src, 'rev-parse', 'HEAD'], text=True, stderr=subprocess.DEVNULL).strip()
            if re.fullmatch(r'[0-9a-f]{40}', sha):
                print(sha)
                raise SystemExit(0)
    except Exception:
        pass

h = hashlib.sha256()
skip_dirs = {'.git', 'node_modules', 'dist', '.data', '.data-sandbox', '.turbo', 'artifacts', 'design', '.wrangler'}
for root, dirs, files in os.walk(src):
    dirs[:] = sorted(d for d in dirs if d not in skip_dirs)
    for name in sorted(files):
        if name.startswith('.env') or name.endswith('.sqlite') or '.sqlite-' in name:
            continue
        full = os.path.join(root, name)
        if os.path.islink(full):
            continue
        rel = os.path.relpath(full, src).encode('utf-8')
        h.update(rel + b'\0')
        with open(full, 'rb') as fh:
            while True:
                chunk = fh.read(65536)
                if not chunk:
                    break
                h.update(chunk)
        h.update(b'\0')
print(h.hexdigest()[:40])
PY
}

read_panel_version() {
  local pkg_json=$1
  python3 - "$pkg_json" <<'PY'
import json, sys
with open(sys.argv[1], 'r', encoding='utf-8') as fh:
    v = json.load(fh).get('version', '')
if not isinstance(v, str) or not v.strip():
    raise SystemExit('Missing version in apps/panel/package.json')
print(v.strip())
PY
}

download_with_curl() {
  local url=$1 dest=$2
  shift 2
  local cfg=""
  if (( $# > 0 )); then
    cfg=$(mktemp "${SERVUS_DEV_TEMP_DIR:-/tmp}/.curl-hdr.XXXXXXXX")
    chmod 0600 "$cfg"
    SERVUS_DEV_CURL_CFG=$cfg
    python3 - "$cfg" "$@" <<'PY'
import sys
cfg_path, headers = sys.argv[1], sys.argv[2:]
with open(cfg_path, 'w', encoding='utf-8') as fh:
    for raw in headers:
        escaped = raw.replace('\\', '\\\\').replace('"', '\\"')
        fh.write(f'header = "{escaped}"\n')
PY
    curl --proto '=http,https' --proto-redir '=http,https' -fSL -K "$cfg" -o "$dest" "$url"
    rm -f -- "$cfg"
    SERVUS_DEV_CURL_CFG=
  else
    curl --proto '=http,https' --proto-redir '=http,https' -fSL -o "$dest" "$url"
  fi
}

probe_dev_image() {
  local image=$1 expected_arch actual_arch
  expected_arch=$(host_docker_arch)
  actual_arch=$(trusted_docker image inspect --format '{{.Architecture}}' "$image" 2>/dev/null || true)
  [[ -n $actual_arch ]] || fail "Cannot inspect built/loaded image: $image"
  [[ $actual_arch == "$expected_arch" ]] || fail "Image architecture ($actual_arch) does not match host ($expected_arch)."
  trusted_docker run --rm --pull=never --network none --entrypoint /bin/sh "$image" -c \
    'test -f /app/dist/server/index.js -a -f /app/dist/worker/index.js -a -f /app/dist/agent/index.js -a -f /app/dist/web/index.html' \
    >/dev/null 2>&1 || fail "Dev image probe failed: expected /app/dist/{server,worker,agent,web} artifacts."
}

ensure_signed_state() {
  local config_dir=$1 dev_dir=$2
  local state_file=$dev_dir/signed-state.json
  if [[ -f $state_file ]]; then
    return 0
  fi
  local signed_image signed_compose
  signed_image=$(read_env_value "$config_dir/servus.env" SERVUS_IMAGE)
  [[ -n $signed_image ]] || fail "SERVUS_IMAGE missing from $config_dir/servus.env"
  [[ $signed_image != servus-dev:* ]] || fail "SERVUS_IMAGE in $config_dir/servus.env appears to be a dev image."

  signed_compose=$(trusted_docker inspect servus-api-1 --format '{{index .Config.Labels "com.docker.compose.project.config_files"}}' 2>/dev/null || true)
  signed_compose=${signed_compose%%,*}
  if [[ -n $signed_compose && $signed_compose == "$dev_dir/"* ]]; then
    signed_compose=""
  fi
  if [[ -z $signed_compose || ! -f $signed_compose ]]; then
    signed_compose=$(python3 - <<'PY'
import glob, os, sqlite3, urllib.parse
journal = '/var/lib/servus-updater/journal.sqlite'
if os.path.exists(journal):
    try:
        db = sqlite3.connect('file:' + urllib.parse.quote(journal, safe='/') + '?mode=ro', uri=True, timeout=2)
        row = db.execute("SELECT p.staging_path FROM preparations p JOIN operations o ON o.id=p.operation_id WHERE o.status='verified' AND p.status IN ('prepared','completed') ORDER BY p.rowid DESC LIMIT 1").fetchone()
        db.close()
        if row and isinstance(row[0], str):
            candidate = os.path.join(row[0], 'deployment', 'compose-supervised.yaml')
            if os.path.isfile(candidate):
                print(candidate)
                raise SystemExit(0)
    except Exception:
        pass
candidates = sorted(glob.glob('/var/lib/servus-updater/staging/*/deployment/compose-supervised.yaml'), key=os.path.getmtime, reverse=True)
if candidates:
    print(candidates[0])
PY
)
  fi
  [[ -n $signed_compose && -f $signed_compose ]] || fail "Cannot locate active signed compose-supervised.yaml before switching to dev mode."
  local tmp
  tmp=$(mktemp "$dev_dir/.signed-state.XXXXXXXX")
  python3 - "$tmp" "$signed_compose" "$signed_image" <<'PY'
import datetime, json, sys
tmp_path, compose_path, image_ref = sys.argv[1:4]
doc = {
    'version': 1,
    'signed_compose_file': compose_path,
    'signed_image': image_ref,
    'captured_at': datetime.datetime.now(datetime.timezone.utc).isoformat().replace('+00:00', 'Z'),
}
with open(tmp_path, 'w', encoding='utf-8') as fh:
    json.dump(doc, fh, indent=2)
    fh.write('\n')
PY
  chmod 0600 "$tmp"
  mv -f "$tmp" "$state_file"
  log "Saved signed baseline ($signed_compose)."
}

wait_panel_health() {
  local port=$1 expected_rev=${2:-}
  local attempt
  for attempt in $(seq 1 45); do
    if python3 - "$port" "$expected_rev" <<'PY' 2>/dev/null
import json, sys, urllib.request
port, expected_rev = sys.argv[1], sys.argv[2]
with urllib.request.urlopen(f'http://127.0.0.1:{port}/api/v1/health', timeout=3) as resp:
    if resp.status != 200:
        raise SystemExit(1)
    data = json.load(resp)
if data.get('status') != 'ok' or not isinstance(data.get('version'), str):
    raise SystemExit(1)
if expected_rev and data.get('revision') != expected_rev:
    raise SystemExit(1)
PY
    then
      return 0
    fi
    sleep 2
  done
  return 1
}

check_host_domain_ingress() {
  local data_dir=$1
  local active_file=$data_dir/host-domain/active.json
  [[ -f $active_file ]] || return 0
  local hostname
  hostname=$(python3 - "$active_file" <<'PY' 2>/dev/null || true
import json, sys
print(json.load(open(sys.argv[1], encoding='utf-8')).get('hostname', ''))
PY
)
  [[ -n $hostname ]] || return 0
  local i attached=""
  for i in $(seq 1 25); do
    attached=$(trusted_docker inspect servus-api-1 --format '{{if index .NetworkSettings.Networks "panel-ingress"}}ok{{end}}' 2>/dev/null || true)
    if [[ $attached == ok ]]; then
      break
    fi
    sleep 1
  done
  if [[ $attached != ok ]]; then
    log "Warning: servus-api-1 did not attach to panel-ingress within 25s (inspect docker logs servus-agent-1)."
    return 0
  fi
  if curl -fsS --max-time 5 "https://$hostname/api/v1/health" >/dev/null 2>&1; then
    log "Verified HTTPS panel health at https://$hostname/api/v1/health."
  else
    log "panel-ingress attached for https://$hostname (external HTTPS probe skipped or unreachable from host)."
  fi
}

prune_old_dev_images() {
  local keep_image=$1
  local to_remove
  to_remove=$(trusted_docker images --format '{{.Repository}}:{{.Tag}}' servus-dev 2>/dev/null | grep -v '<none>' | awk -v keep="$keep_image" '
    $0 == keep { next }
    { list[++n] = $0 }
    END {
      for (i = 3; i <= n; i++) print list[i]
    }
  ' || true)
  if [[ -n $to_remove ]]; then
    while IFS= read -r ref; do
      [[ -n $ref ]] || continue
      trusted_docker rmi "$ref" >/dev/null 2>&1 || true
    done <<< "$to_remove"
  fi
}

usage() {
  cat <<'USAGE'
Usage: servus-dev-update [MODE] [OPTIONS]

Developer-only CLI to update a test Servus VPS from a local/dev build outside GitHub Releases.
Must run as root on the target Linux host. Preserves signed installation files for --restore-signed.

Modes (choose exactly one):
  --url <http(s)://...>   Download a dev build archive (.tar.gz/.tgz/.tar of source repo or docker save tar)
  --file <path>           Apply a local dev build archive (.tar.gz/.tgz/.tar of source repo or docker save tar)
  --source <dir>          Build directly from a local Servus monorepo checkout on the VPS
  --image <ref>           Switch to a dev Docker image ref (registry or local with --no-pull)
  --status                Show current mode (dev vs signed), image, systemd units, and panel health
  --restore-signed        Restore the original signed Servus installation and re-enable updater services
  --help, -h              Show this help message

Options:
  --header "Name: Value"  Extra HTTP header for --url (repeatable; passed privately to curl)
  --sha256 <64-hex>       Verify archive SHA-256 checksum (allowed with --url or --file)
  --revision <40-hex>     Explicit 40-char lowercase Git SHA for SERVUS_BUILD_REVISION (source builds)
  --label <text>          Short label (1-64 [a-zA-Z0-9._-]) stored in Docker label and state metadata
  --no-pull               Use a local-only Docker image with --image without pulling
  --config-dir <dir>      Servus config dir (default: /etc/servus)
  --dev-dir <dir>         Dev state dir (default: /var/lib/servus-dev)
USAGE
}

OPT_MODE=
OPT_URL=
OPT_FILE=
OPT_SOURCE=
OPT_IMAGE=
OPT_SHA256=
OPT_REVISION=
OPT_LABEL=
OPT_NO_PULL=0
OPT_HEADERS=()

parse_args() {
  OPT_MODE=
  OPT_URL=
  OPT_FILE=
  OPT_SOURCE=
  OPT_IMAGE=
  OPT_SHA256=
  OPT_REVISION=
  OPT_LABEL=
  OPT_NO_PULL=0
  OPT_HEADERS=()

  local mode_count=0
  while (( $# )); do
    case "$1" in
      --help|-h)
        usage
        return 2
        ;;
      --url)
        (( $# >= 2 )) || fail 'Missing value for --url'
        validate_url "$2"
        OPT_MODE=url; OPT_URL=$2; mode_count=$((mode_count + 1)); shift 2 ;;
      --file)
        (( $# >= 2 )) || fail 'Missing value for --file'
        [[ -n $2 ]] || fail 'Missing path for --file'
        OPT_MODE=file; OPT_FILE=$2; mode_count=$((mode_count + 1)); shift 2 ;;
      --source)
        (( $# >= 2 )) || fail 'Missing value for --source'
        [[ -n $2 ]] || fail 'Missing directory for --source'
        OPT_MODE=source; OPT_SOURCE=$2; mode_count=$((mode_count + 1)); shift 2 ;;
      --image)
        (( $# >= 2 )) || fail 'Missing value for --image'
        [[ -n $2 ]] || fail 'Missing image reference for --image'
        OPT_MODE=image; OPT_IMAGE=$2; mode_count=$((mode_count + 1)); shift 2 ;;
      --status)
        OPT_MODE=status; mode_count=$((mode_count + 1)); shift ;;
      --restore-signed)
        OPT_MODE=restore; mode_count=$((mode_count + 1)); shift ;;
      --header)
        (( $# >= 2 )) || fail 'Missing value for --header'
        validate_header_line "$2"
        OPT_HEADERS+=("$2"); shift 2 ;;
      --sha256)
        (( $# >= 2 )) || fail 'Missing value for --sha256'
        validate_sha256 "$2"
        OPT_SHA256=$(tolower "$2"); shift 2 ;;
      --revision)
        (( $# >= 2 )) || fail 'Missing value for --revision'
        validate_revision "$2"
        OPT_REVISION=$2; shift 2 ;;
      --label)
        (( $# >= 2 )) || fail 'Missing value for --label'
        validate_label "$2"
        OPT_LABEL=$2; shift 2 ;;
      --no-pull)
        OPT_NO_PULL=1; shift ;;
      --config-dir)
        (( $# >= 2 )) || fail 'Missing value for --config-dir'
        validate_dir_arg "$2"
        SERVUS_DEV_CONFIG_DIR=$2; shift 2 ;;
      --dev-dir)
        (( $# >= 2 )) || fail 'Missing value for --dev-dir'
        validate_dir_arg "$2"
        SERVUS_DEV_STATE_DIR=$2; shift 2 ;;
      *)
        fail "Unknown option: $1"
        ;;
    esac
  done

  if (( mode_count != 1 )); then
    fail 'Specify exactly one mode: --url, --file, --source, --image, --status, or --restore-signed.'
  fi
  if (( ${#OPT_HEADERS[@]} > 0 )) && [[ $OPT_MODE != url ]]; then
    fail '--header can only be used with --url.'
  fi
  if [[ -n $OPT_SHA256 && $OPT_MODE != url && $OPT_MODE != file ]]; then
    fail '--sha256 can only be used with --url or --file.'
  fi
  if [[ -n $OPT_REVISION && $OPT_MODE != url && $OPT_MODE != file && $OPT_MODE != source ]]; then
    fail '--revision can only be used with --url, --file, or --source.'
  fi
  if (( OPT_NO_PULL )) && [[ $OPT_MODE != image ]]; then
    fail '--no-pull can only be used with --image.'
  fi
}

cmd_status() {
  local config_dir=$SERVUS_DEV_CONFIG_DIR dev_dir=$SERVUS_DEV_STATE_DIR
  local mode=signed
  if [[ -f $dev_dir/current.json ]]; then
    mode=dev
  fi
  local data_dir port
  data_dir=$(read_env_value "$config_dir/servus.env" SERVUS_DATA_DIR)
  data_dir=${data_dir:-/var/lib/servus}
  port=$(read_env_value "$config_dir/servus.env" SERVUS_PORT)
  port=${port:-4180}

  local sup_state upd_state tmr_state api_image api_image_id api_status health_json host_domain
  sup_state=$(systemctl is-active servus-supervisor.service 2>/dev/null | head -n1 || true); sup_state=${sup_state:-unknown}
  upd_state=$(systemctl is-active servus-updater.service 2>/dev/null | head -n1 || true); upd_state=${upd_state:-unknown}
  tmr_state=$(systemctl is-active servus-host-update.timer 2>/dev/null | head -n1 || true); tmr_state=${tmr_state:-unknown}
  api_image=$(trusted_docker inspect servus-api-1 --format '{{.Config.Image}}' 2>/dev/null || echo missing)
  api_image_id=$(trusted_docker inspect servus-api-1 --format '{{.Image}}' 2>/dev/null || echo missing)
  api_status=$(trusted_docker inspect servus-api-1 --format '{{.State.Status}}' 2>/dev/null || echo missing)
  health_json=$(curl -fsS --max-time 3 "http://127.0.0.1:$port/api/v1/health" 2>/dev/null || echo '{}')
  host_domain=$(python3 - "$data_dir/host-domain/active.json" <<'PY' 2>/dev/null || true
import json, sys
print(json.load(open(sys.argv[1], encoding='utf-8')).get('hostname', ''))
PY
)
  printf 'mode: %s\n' "$mode"
  printf 'container_status: %s\n' "$api_status"
  printf 'container_image: %s\n' "$api_image"
  printf 'container_image_id: %s\n' "$api_image_id"
  printf 'systemd: supervisor=%s updater=%s timer=%s\n' "$sup_state" "$upd_state" "$tmr_state"
  if [[ -n $host_domain ]]; then
    printf 'host_domain: https://%s\n' "$host_domain"
  fi
  printf 'health: %s\n' "$health_json"
  if [[ -f $dev_dir/current.json ]]; then
    printf 'dev_state:\n'
    cat "$dev_dir/current.json"
  fi
}

cmd_restore_signed() {
  local config_dir=$SERVUS_DEV_CONFIG_DIR dev_dir=$SERVUS_DEV_STATE_DIR
  local state_file=$dev_dir/signed-state.json
  [[ -f $state_file ]] || fail "No saved signed state at $state_file (already in signed mode or never switched to dev)."

  local signed_compose signed_image
  signed_compose=$(python3 - "$state_file" <<'PY'
import json, sys
print(json.load(open(sys.argv[1], encoding='utf-8')).get('signed_compose_file', ''))
PY
)
  signed_image=$(python3 - "$state_file" <<'PY'
import json, sys
print(json.load(open(sys.argv[1], encoding='utf-8')).get('signed_image', ''))
PY
)
  [[ -n $signed_compose && -f $signed_compose ]] || fail "Signed compose file missing: $signed_compose"

  local port data_dir
  port=$(read_env_value "$config_dir/servus.env" SERVUS_PORT); port=${port:-4180}
  data_dir=$(read_env_value "$config_dir/servus.env" SERVUS_DATA_DIR); data_dir=${data_dir:-/var/lib/servus}

  log "Restoring signed Servus installation ($signed_image)."
  if [[ -f $dev_dir/compose-dev.yaml && -f $dev_dir/dev.env ]]; then
    trusted_docker compose --env-file "$config_dir/servus.env" --env-file "$dev_dir/dev.env" -f "$dev_dir/compose-dev.yaml" -p servus down --remove-orphans >/dev/null || true
  fi

  systemctl start servus-updater-socket.service
  systemctl start servus-supervisor.service

  local i ready=0
  for i in $(seq 1 30); do
    if systemctl is-active --quiet servus-supervisor.service && [[ -S $config_dir/supervisor-control/socket && -S $config_dir/supervisor-control/command ]]; then
      ready=1; break
    fi
    sleep 0.5
  done
  (( ready )) || fail 'servus-supervisor.service did not publish its control sockets in time.'

  trusted_docker compose --env-file "$config_dir/servus.env" -f "$signed_compose" -p servus up -d --force-recreate --remove-orphans
  wait_panel_health "$port" "" || fail 'Signed panel containers did not pass health check after restore.'

  systemctl start servus-updater.service
  systemctl start servus-host-update.timer || true

  local sup_state upd_state
  sup_state=$(systemctl is-active servus-supervisor.service || true)
  upd_state=$(systemctl is-active servus-updater.service || true)
  [[ $sup_state == active && $upd_state == active ]] || fail "Host services failed to activate (supervisor=$sup_state updater=$upd_state)."

  check_host_domain_ingress "$data_dir"
  rm -f -- "$dev_dir/current.json" "$dev_dir/dev.env" "$state_file"
  log "Signed installation restored cleanly (supervisor=$sup_state updater=$upd_state)."
}

cmd_apply_dev() {
  local config_dir=$SERVUS_DEV_CONFIG_DIR dev_dir=$SERVUS_DEV_STATE_DIR
  [[ -f $config_dir/servus.env ]] || fail "Servus configuration missing at $config_dir/servus.env"

  local port data_dir
  port=$(read_env_value "$config_dir/servus.env" SERVUS_PORT); port=${port:-4180}
  data_dir=$(read_env_value "$config_dir/servus.env" SERVUS_DATA_DIR); data_dir=${data_dir:-/var/lib/servus}

  ensure_signed_state "$config_dir" "$dev_dir"

  SERVUS_DEV_TEMP_DIR=$(mktemp -d "$dev_dir/.tmp.XXXXXXXX")
  chmod 0700 "$SERVUS_DEV_TEMP_DIR"

  local target_image="" target_revision="" source_kind="" build_dir="" archive_path="" archive_sha256=""

  case "$OPT_MODE" in
    image)
      target_image=$OPT_IMAGE
      if (( ! OPT_NO_PULL )); then
        log "Pulling dev image $target_image."
        trusted_docker pull "$target_image"
      fi
      target_revision=$(trusted_docker image inspect --format '{{index .Config.Labels "org.opencontainers.image.revision"}}' "$target_image" 2>/dev/null || true)
      source_kind="image"
      ;;
    source)
      [[ -d $OPT_SOURCE ]] || fail "Source directory not found: $OPT_SOURCE"
      build_dir=$(cd "$OPT_SOURCE" && pwd -P)
      [[ -f $build_dir/Dockerfile && -f $build_dir/apps/panel/package.json ]] || fail "Source must contain Dockerfile and apps/panel/package.json."
      source_kind="source-dir"
      ;;
    url|file)
      if [[ $OPT_MODE == url ]]; then
        archive_path=$SERVUS_DEV_TEMP_DIR/dev-build.archive
        log "Downloading dev build archive."
        download_with_curl "$OPT_URL" "$archive_path" ${OPT_HEADERS[@]+"${OPT_HEADERS[@]}"}
      else
        [[ -f $OPT_FILE ]] || fail "Archive file not found: $OPT_FILE"
        archive_path=$OPT_FILE
      fi
      archive_sha256=$(sha256_file "$archive_path")
      if [[ -n $OPT_SHA256 && $archive_sha256 != "$OPT_SHA256" ]]; then
        fail "Archive SHA-256 mismatch (expected $OPT_SHA256, got $archive_sha256)."
      fi
      build_dir=$SERVUS_DEV_TEMP_DIR/extracted
      local detected_kind
      detected_kind=$(detect_and_extract_archive "$archive_path" "$build_dir") || return 1
      if [[ $detected_kind == docker-image ]]; then
        local load_out
        log "Loading dev Docker image archive."
        load_out=$(trusted_docker load -i "$archive_path")
        printf '%s\n' "$load_out"
        local loaded_ref
        loaded_ref=$(printf '%s\n' "$load_out" | python3 -c 'import re,sys; refs=[m.group(1).strip() for line in sys.stdin for m in [re.match(r"^Loaded image(?: ID)?:\s*(.+)$", line.strip())] if m]; print(refs[-1] if refs else "")')
        [[ -n $loaded_ref ]] || fail "Could not determine loaded Docker image from docker load output."
        target_image="servus-dev:$(date -u +%Y%m%d%H%M%S)-${archive_sha256:0:12}"
        trusted_docker tag "$loaded_ref" "$target_image"
        target_revision=$(trusted_docker image inspect --format '{{index .Config.Labels "org.opencontainers.image.revision"}}' "$target_image" 2>/dev/null || true)
        source_kind="image-archive"
      else
        source_kind="source-archive"
      fi
      ;;
  esac

  if [[ $source_kind == source-dir || $source_kind == source-archive ]]; then
    local pkg_version rev ts tag_suffix
    pkg_version=$(read_panel_version "$build_dir/apps/panel/package.json") || return 1
    if [[ -n $OPT_REVISION ]]; then
      rev=$OPT_REVISION
    else
      rev=$(derive_source_revision "$build_dir" "${archive_sha256:-}") || return 1
    fi
    validate_revision "$rev"
    target_revision=$rev
    ts=$(date -u +%Y%m%d%H%M%S)
    tag_suffix=${rev:0:12}
    target_image="servus-dev:$ts-$tag_suffix"
    log "Building dev Docker image $target_image (version=$pkg_version, revision=$rev)."
    local build_args=(
      --build-arg "SERVUS_BUILD_VERSION=$pkg_version"
      --build-arg "SERVUS_BUILD_REVISION=$rev"
      --label "io.servus.dev=true"
      --label "org.opencontainers.image.version=v$pkg_version"
      --label "org.opencontainers.image.revision=$rev"
      --tag "$target_image"
    )
    if [[ -n $OPT_LABEL ]]; then
      build_args+=(--label "io.servus.dev.label=$OPT_LABEL")
    fi
    local res_arg
    while IFS= read -r res_arg; do
      [[ -n $res_arg ]] && build_args+=("$res_arg")
    done < <(dev_build_resource_args)
    trusted_build_docker build "${build_args[@]}" "$build_dir"
  fi

  log "Probing dev image $target_image before container swap."
  probe_dev_image "$target_image"
  local target_image_id
  target_image_id=$(trusted_docker image inspect --format '{{.Id}}' "$target_image")

  log "Stopping signed update/supervisor daemons during dev testing."
  systemctl stop servus-host-update.timer 2>/dev/null || true
  systemctl stop servus-updater.service 2>/dev/null || true
  systemctl stop servus-supervisor.service 2>/dev/null || true

  local dev_env_tmp
  dev_env_tmp=$(mktemp "$dev_dir/.dev-env.XXXXXXXX")
  printf 'SERVUS_DEV_IMAGE=%s\n' "$target_image" > "$dev_env_tmp"
  chmod 0600 "$dev_env_tmp"
  mv -f "$dev_env_tmp" "$dev_dir/dev.env"

  render_dev_compose "$dev_dir/compose-dev.yaml"

  log "Starting Servus containers from $target_image."
  trusted_docker compose --env-file "$config_dir/servus.env" --env-file "$dev_dir/dev.env" -f "$dev_dir/compose-dev.yaml" -p servus up -d --force-recreate --remove-orphans

  if ! wait_panel_health "$port" "$target_revision"; then
    trusted_docker compose --env-file "$config_dir/servus.env" --env-file "$dev_dir/dev.env" -f "$dev_dir/compose-dev.yaml" -p servus logs --tail=40 >&2 || true
    fail "Dev panel did not become healthy on 127.0.0.1:$port (run --restore-signed to revert)."
  fi

  check_host_domain_ingress "$data_dir"

  local state_tmp
  state_tmp=$(mktemp "$dev_dir/.current.XXXXXXXX")
  python3 - "$state_tmp" "$OPT_MODE" "$source_kind" "$target_image" "$target_image_id" "${target_revision:-}" "${OPT_LABEL:-}" "${archive_sha256:-}" "${OPT_URL:-}" <<'PY'
import datetime, json, sys
out, mode, kind, image, image_id, revision, label, sha256, url = sys.argv[1:10]
doc = {
    'mode': 'dev',
    'source_mode': mode,
    'source_kind': kind,
    'image': image,
    'image_id': image_id,
    'revision': revision or None,
    'label': label or None,
    'archive_sha256': sha256 or None,
    'url': url.split('?', 1)[0] if url else None,
    'updated_at': datetime.datetime.now(datetime.timezone.utc).isoformat().replace('+00:00', 'Z'),
}
with open(out, 'w', encoding='utf-8') as fh:
    json.dump(doc, fh, indent=2)
    fh.write('\n')
PY
  chmod 0600 "$state_tmp"
  mv -f "$state_tmp" "$dev_dir/current.json"

  prune_old_dev_images "$target_image"
  log "Dev update active (image=$target_image revision=${target_revision:-unknown}${OPT_LABEL:+ label=$OPT_LABEL})."
  log "Use 'sudo servus-dev-update --restore-signed' to return to signed production mode."
}

main() {
  local parse_rc=0
  parse_args "$@" || parse_rc=$?
  if (( parse_rc == 2 )); then
    return 0
  elif (( parse_rc != 0 )); then
    return "$parse_rc"
  fi

  if [[ $OPT_MODE == status ]]; then
    cmd_status
    return 0
  fi

  [[ $(uname -s) == Linux ]] || fail 'Host update execution requires Linux.'
  [[ $(id -u) == 0 ]] || fail 'Run servus-dev-update as root (for example with sudo).'

  install -d -m 0700 -o root -g root "$SERVUS_DEV_STATE_DIR"
  command -v flock >/dev/null || fail 'flock is required.'
  exec 9> "$SERVUS_DEV_STATE_DIR/dev-update.lock"
  flock -n 9 || fail 'Another servus-dev-update process is already running.'

  trap cleanup_dev_update EXIT

  if [[ $OPT_MODE == restore ]]; then
    cmd_restore_signed
  else
    cmd_apply_dev
  fi
}

if [[ ${SERVUS_DEV_UPDATE_LIBRARY:-0} != 1 ]]; then
  main "$@"
fi
