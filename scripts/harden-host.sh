#!/usr/bin/env bash
set -Eeuo pipefail
umask 022

# Idempotent host-level CPU, memory, I/O, OOM, and swap protection for Servus VPS hosts.
# Protects SSH, Docker daemon, Traefik ingress, and the Servus control plane when builds or apps spike to 100% CPU.

fail() { printf 'servus-harden-host: %s\n' "$*" >&2; return 1; }
log() { printf 'servus-harden-host: %s\n' "$*"; }

usage() {
  cat <<'USAGE'
Usage: servus-harden-host [OPTIONS]

Configure systemd CPU/Memory/IO weights, dedicated servus-builds.slice, OOM protection, sysctl tuning,
and an optional 2G /swapfile safety net so 100% CPU or memory spikes cannot freeze SSH, Docker, or Servus.

Options:
  --dry-run   Print calculated limits and planned changes without modifying the host
  --status    Print current cgroup slice, service weights, sysctl, and swap status
  --no-swap   Skip creating /swapfile even on low-memory hosts without swap
  --help, -h  Show this help message
USAGE
}

host_cpu_count() {
  local cpus=${SERVUS_HOST_CPUS:-}
  if [[ -z $cpus ]]; then
    cpus=$(nproc 2>/dev/null || getconf _NPROCESSORS_ONLN 2>/dev/null || echo 1)
  fi
  [[ $cpus =~ ^[1-9][0-9]*$ ]] || cpus=1
  printf '%s\n' "$cpus"
}

host_memory_mb() {
  local mem_mb=${SERVUS_HOST_MEM_MB:-}
  if [[ -z $mem_mb && -r /proc/meminfo ]]; then
    mem_mb=$(awk '/^MemTotal:/ { print int($2 / 1024); exit }' /proc/meminfo 2>/dev/null || true)
  fi
  [[ $mem_mb =~ ^[1-9][0-9]*$ ]] || mem_mb=2048
  printf '%s\n' "$mem_mb"
}

compute_build_slice_limits() {
  local cpus=${1:-$(host_cpu_count)}
  local mem_mb=${2:-$(host_memory_mb)}
  local build_cpu_quota_pct build_mem_high_mb build_mem_max_mb

  if (( cpus <= 1 )); then
    build_cpu_quota_pct=60
  elif (( cpus == 2 )); then
    build_cpu_quota_pct=120
  else
    local reserve_pct=$(( cpus * 30 ))
    if (( reserve_pct < 50 )); then reserve_pct=50; fi
    build_cpu_quota_pct=$(( cpus * 100 - reserve_pct ))
  fi

  if (( mem_mb <= 2560 )); then
    build_mem_high_mb=$(( mem_mb * 50 / 100 ))
    build_mem_max_mb=$(( mem_mb * 65 / 100 ))
  elif (( mem_mb <= 4096 )); then
    build_mem_high_mb=$(( mem_mb * 60 / 100 ))
    build_mem_max_mb=$(( mem_mb * 75 / 100 ))
  else
    build_mem_high_mb=$(( mem_mb * 70 / 100 ))
    build_mem_max_mb=$(( mem_mb * 80 / 100 ))
  fi

  if (( build_mem_high_mb < 512 )); then build_mem_high_mb=512; fi
  if (( build_mem_max_mb < 640 )); then build_mem_max_mb=640; fi

  printf '%s %s %s\n' "$build_cpu_quota_pct" "$build_mem_high_mb" "$build_mem_max_mb"
}

write_file_atomic() {
  local target=$1 mode=$2
  local dir tmp
  dir=$(dirname "$target")
  install -d -m 0755 "$dir"
  tmp=$(mktemp "$dir/.servus-tmp.XXXXXXXX")
  cat > "$tmp"
  chmod "$mode" "$tmp"
  mv -f "$tmp" "$target"
}

detect_ssh_unit() {
  local unit
  for unit in ssh.service sshd.service; do
    if command -v systemctl >/dev/null 2>&1 && systemctl cat "$unit" >/dev/null 2>&1; then
      printf '%s\n' "$unit"
      return 0
    fi
  done
  return 1
}

apply_live_oom_adj() {
  local unit=$1 adj=$2 pid
  command -v systemctl >/dev/null 2>&1 || return 0
  pid=$(systemctl show -p MainPID --value "$unit" 2>/dev/null || true)
  if [[ $pid =~ ^[1-9][0-9]*$ && -w /proc/$pid/oom_score_adj ]]; then
    printf '%s' "$adj" > "/proc/$pid/oom_score_adj" 2>/dev/null || true
  fi
}

ensure_swap_safety_net() {
  local mem_mb=$1
  if ! command -v swapon >/dev/null 2>&1 || ! command -v mkswap >/dev/null 2>&1; then
    log "Skipping swap check: swapon/mkswap unavailable."
    return 0
  fi
  if [[ -n $(swapon --show --noheadings 2>/dev/null || true) ]]; then
    log "Swap already active; leaving swap unchanged."
    return 0
  fi
  if (( mem_mb >= 8192 )); then
    log "Host has ${mem_mb} MiB RAM (>= 8192 MiB); swapfile not required."
    return 0
  fi
  local root_fs free_mb
  root_fs=$(df -T / 2>/dev/null | awk 'NR==2 { print $2 }' || true)
  if [[ $root_fs != ext4 && $root_fs != xfs ]]; then
    log "Root filesystem is '$root_fs' (not ext4/xfs); skipping swapfile creation."
    return 0
  fi
  free_mb=$(df -Pm / 2>/dev/null | awk 'NR==2 { print $4 }' || echo 0)
  if [[ ! $free_mb =~ ^[0-9]+$ ]] || (( free_mb < 8192 )); then
    log "Less than 8 GiB free on / (${free_mb} MiB); skipping swapfile creation."
    return 0
  fi
  if [[ -e /swapfile ]]; then
    log "/swapfile already exists; attempting swapon."
    swapon /swapfile 2>/dev/null || log "Existing /swapfile could not be activated."
    return 0
  fi

  log "Creating 2 GiB /swapfile safety net (${mem_mb} MiB RAM, ${free_mb} MiB free)."
  if ! (fallocate -l 2G /swapfile 2>/dev/null && chmod 0600 /swapfile && mkswap /swapfile >/dev/null && swapon /swapfile 2>/dev/null); then
    rm -f /swapfile
    dd if=/dev/zero of=/swapfile bs=1M count=2048 status=none
    chmod 0600 /swapfile
    mkswap /swapfile >/dev/null
    if ! swapon /swapfile 2>/dev/null; then
      rm -f /swapfile
      log "Warning: swap activation unsupported in this kernel/environment; continuing without swap."
      return 0
    fi
  fi
  if [[ -f /etc/fstab ]] && ! grep -Eq '^[^#]*[[:space:]]+/swapfile([[:space:]]|$)|^/swapfile[[:space:]]' /etc/fstab; then
    printf '/swapfile none swap sw 0 0\n' >> /etc/fstab
  fi
  log "Activated 2 GiB /swapfile."
}

print_status() {
  local cpus mem_mb quota_pct mem_high mem_max ssh_unit=""
  cpus=$(host_cpu_count)
  mem_mb=$(host_memory_mb)
  read -r quota_pct mem_high mem_max <<< "$(compute_build_slice_limits "$cpus" "$mem_mb")"
  printf 'Host: cpus=%s mem_mb=%s\n' "$cpus" "$mem_mb"
  printf 'Recommended build slice: CPUQuota=%s%% MemoryHigh=%sM MemoryMax=%sM\n' "$quota_pct" "$mem_high" "$mem_max"
  if command -v systemctl >/dev/null 2>&1; then
    printf '\n=== servus-builds.slice ===\n'
    systemctl show servus-builds.slice -p ActiveState -p CPUWeight -p IOWeight -p CPUQuotaPerSecUSec -p MemoryHigh -p MemoryMax -p TasksMax 2>/dev/null || true
    ssh_unit=$(detect_ssh_unit || true)
    for unit in ${ssh_unit:+"$ssh_unit"} docker.service containerd.service; do
      printf '\n=== %s ===\n' "$unit"
      systemctl show "$unit" -p CPUWeight -p IOWeight -p OOMScoreAdjust 2>/dev/null || true
    done
  fi
  if command -v sysctl >/dev/null 2>&1; then
    printf '\n=== sysctl ===\n'
    sysctl vm.swappiness vm.vfs_cache_pressure vm.oom_kill_allocating_task 2>/dev/null || true
  fi
  if command -v swapon >/dev/null 2>&1; then
    printf '\n=== swap ===\n'
    swapon --show 2>/dev/null || true
  fi
}

apply_hardening() {
  local dry_run=$1 no_swap=$2
  local cpus mem_mb quota_pct mem_high mem_max ssh_unit=""
  cpus=$(host_cpu_count)
  mem_mb=$(host_memory_mb)
  read -r quota_pct mem_high mem_max <<< "$(compute_build_slice_limits "$cpus" "$mem_mb")"

  if (( dry_run )); then
    log "Dry run: cpus=$cpus mem_mb=$mem_mb no_swap=$no_swap"
    printf 'servus-builds.slice: CPUWeight=20 IOWeight=20 CPUQuota=%s%% MemoryHigh=%sM MemoryMax=%sM TasksMax=512\n' "$quota_pct" "$mem_high" "$mem_max"
    printf 'ssh/sshd drop-in: CPUWeight=500 IOWeight=500 OOMScoreAdjust=-900\n'
    printf 'docker/containerd drop-in: CPUWeight=400 IOWeight=400 OOMScoreAdjust=-500\n'
    printf 'sysctl: vm.swappiness=10 vm.vfs_cache_pressure=50 vm.oom_kill_allocating_task=0\n'
    if (( no_swap )); then
      printf 'swap: skipped (--no-swap)\n'
    else
      printf 'swap: 2G /swapfile if swap inactive, RAM < 8192 MiB, ext4/xfs, free >= 8192 MiB\n'
    fi
    return 0
  fi

  [[ $(id -u) == 0 ]] || fail 'Must run as root.'
  [[ -d /run/systemd/system ]] || fail 'systemd host is required.'

  local sys_dir=/etc/systemd/system
  write_file_atomic "$sys_dir/servus-builds.slice" 0644 <<EOF
[Unit]
Description=Servus Bounded Build Slice

[Slice]
CPUAccounting=true
MemoryAccounting=true
IOAccounting=true
TasksAccounting=true
CPUWeight=20
IOWeight=20
CPUQuota=${quota_pct}%
MemoryHigh=${mem_high}M
MemoryMax=${mem_max}M
TasksMax=512
EOF

  if ssh_unit=$(detect_ssh_unit); then
    write_file_atomic "$sys_dir/${ssh_unit}.d/10-servus-protect.conf" 0644 <<'EOF'
[Service]
CPUWeight=500
IOWeight=500
OOMScoreAdjust=-900
EOF
  fi

  local svc
  for svc in docker.service containerd.service; do
    if systemctl cat "$svc" >/dev/null 2>&1; then
      write_file_atomic "$sys_dir/${svc}.d/10-servus-protect.conf" 0644 <<'EOF'
[Service]
CPUWeight=400
IOWeight=400
OOMScoreAdjust=-500
EOF
    fi
  done

  systemctl daemon-reload
  systemctl start servus-builds.slice
  systemctl set-property servus-builds.slice \
    CPUWeight=20 IOWeight=20 "CPUQuota=${quota_pct}%" \
    "MemoryHigh=${mem_high}M" "MemoryMax=${mem_max}M" TasksMax=512 2>/dev/null || true

  if [[ -n $ssh_unit ]]; then
    systemctl set-property "$ssh_unit" CPUWeight=500 IOWeight=500 2>/dev/null || true
    apply_live_oom_adj "$ssh_unit" -900
  fi
  for svc in docker.service containerd.service; do
    if systemctl is-active --quiet "$svc"; then
      systemctl set-property "$svc" CPUWeight=400 IOWeight=400 2>/dev/null || true
      apply_live_oom_adj "$svc" -500
    fi
  done

  write_file_atomic /etc/sysctl.d/99-servus-stability.conf 0644 <<'EOF'
vm.swappiness=10
vm.vfs_cache_pressure=50
vm.oom_kill_allocating_task=0
EOF
  if command -v sysctl >/dev/null 2>&1; then
    sysctl -p /etc/sysctl.d/99-servus-stability.conf >/dev/null 2>&1 || sysctl --system >/dev/null 2>&1 || true
  fi

  if (( ! no_swap )); then
    ensure_swap_safety_net "$mem_mb"
  fi

  log "Host protection applied cleanly (servus-builds.slice CPUQuota=${quota_pct}% MemoryHigh=${mem_high}M MemoryMax=${mem_max}M)."
}

main() {
  local mode=apply dry_run=0 no_swap=0
  while (( $# )); do
    case "$1" in
      --help|-h) usage; return 0 ;;
      --dry-run) dry_run=1; shift ;;
      --status) mode=status; shift ;;
      --no-swap) no_swap=1; shift ;;
      *) fail "Unknown option: $1" ;;
    esac
  done
  if [[ $mode == status ]]; then
    print_status
    return 0
  fi
  apply_hardening "$dry_run" "$no_swap"
}

if [[ ${SERVUS_HARDEN_HOST_LIBRARY:-0} != 1 ]]; then
  main "$@"
fi
