import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const devUpdateScript = fileURLToPath(new URL('../../scripts/dev-update.sh', import.meta.url));
const devPushScript = fileURLToPath(new URL('../../scripts/dev-push-vps.sh', import.meta.url));
const installScript = fileURLToPath(new URL('../../scripts/install.sh', import.meta.url));
const releaseFilesList = fileURLToPath(new URL('../../scripts/release-install-files.txt', import.meta.url));

const tempDirs = [];
process.on('exit', () => {
  for (const dir of tempDirs) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function makeTempDir(prefix = 'servus-dev-update-test-') {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), prefix));
  tempDirs.push(dir);
  return dir;
}

function runDevUpdate(args) {
  return spawnSync('bash', [devUpdateScript, ...args], { encoding: 'utf8' });
}

function runDevUpdateLib(fnCall, extraArgs = []) {
  return spawnSync(
    'bash',
    ['-c', `set -Eeuo pipefail; source "$1"; shift; ${fnCall}`, 'dev-update-lib', devUpdateScript, ...extraArgs],
    { env: { ...process.env, SERVUS_DEV_UPDATE_LIBRARY: '1' }, encoding: 'utf8' },
  );
}

test('dev-update --help succeeds without root and documents all modes', () => {
  const res = runDevUpdate(['--help']);
  assert.equal(res.status, 0, res.stderr);
  for (const flag of ['--url', '--file', '--source', '--image', '--status', '--restore-signed']) {
    assert.ok(res.stdout.includes(flag), `Expected --help output to mention ${flag}`);
  }
});

test('dev-update argument validation rejects invalid flag combinations and values', () => {
  const cases = [
    [['--bogus'], /Unknown option/],
    [['--status', '--url', 'https://example.test/build.tar.gz'], /Specify exactly one mode/],
    [['--url', 'https://example.test/build.tar.gz', '--file', '/tmp/a.tar.gz'], /Specify exactly one mode/],
    [['--url', 'https://example.test/build.tar.gz', '--restore-signed'], /Specify exactly one mode/],
    [['--url', 'file:///etc/passwd'], /http:\/\/ or https:\/\//],
    [['--url', 'ftp://example.test/build.tar.gz'], /http:\/\/ or https:\/\//],
    [['--file', '/tmp/a.tar.gz', '--sha256', 'not-hex'], /64 hexadecimal/],
    [['--source', '/tmp/src', '--revision', '1234'], /40-character lowercase hexadecimal/],
    [['--file', '/tmp/a.tar.gz', '--header', 'Authorization: Bearer tok'], /--header can only be used with --url/],
    [['--image', 'servus-dev:1', '--sha256', 'a'.repeat(64)], /--sha256 can only be used/],
    [['--url', 'https://example.test/build.tar.gz', '--no-pull'], /--no-pull can only be used with --image/],
  ];

  for (const [args, pattern] of cases) {
    const res = runDevUpdateLib('parse_args "$@"', args);
    assert.notEqual(res.status, 0, `Expected failure for args: ${args.join(' ')}`);
    assert.match(res.stderr, pattern);
  }
});

test('detect_and_extract_archive handles root-level source, prefixed source, docker image tar, and rejects unsafe archives', () => {
  const dir = makeTempDir();

  const createTar = (archivePath, builderPy) => {
    const res = spawnSync('python3', ['-c', builderPy, archivePath], { encoding: 'utf8' });
    assert.equal(res.status, 0, res.stderr);
  };

  // 1. Root-level source archive
  const rootTar = join(dir, 'root-src.tar.gz');
  createTar(
    rootTar,
    `
import io, sys, tarfile
with tarfile.open(sys.argv[1], 'w:gz') as tf:
    for name, data in [('Dockerfile', b'FROM scratch\\n'), ('apps/panel/package.json', b'{"version":"0.1.0"}')]:
        info = tarfile.TarInfo(name)
        info.size = len(data)
        tf.addfile(info, io.BytesIO(data))
`,
  );
  const rootDest = join(dir, 'out-root');
  const rootRes = runDevUpdateLib('detect_and_extract_archive "$1" "$2"', [rootTar, rootDest]);
  assert.equal(rootRes.status, 0, rootRes.stderr);
  assert.equal(rootRes.stdout.trim(), 'source');
  assert.ok(existsSync(join(rootDest, 'Dockerfile')));
  assert.ok(existsSync(join(rootDest, 'apps/panel/package.json')));

  // 2. Single-prefix source archive (GitHub/release tarball layout)
  const prefixTar = join(dir, 'prefix-src.tar.gz');
  createTar(
    prefixTar,
    `
import io, sys, tarfile
with tarfile.open(sys.argv[1], 'w:gz') as tf:
    for name, data in [('servus-dev-123/Dockerfile', b'FROM scratch\\n'), ('servus-dev-123/apps/panel/package.json', b'{"version":"0.1.0"}')]:
        info = tarfile.TarInfo(name)
        info.size = len(data)
        tf.addfile(info, io.BytesIO(data))
`,
  );
  const prefixDest = join(dir, 'out-prefix');
  const prefixRes = runDevUpdateLib('detect_and_extract_archive "$1" "$2"', [prefixTar, prefixDest]);
  assert.equal(prefixRes.status, 0, prefixRes.stderr);
  assert.equal(prefixRes.stdout.trim(), 'source');
  assert.ok(existsSync(join(prefixDest, 'Dockerfile')));
  assert.ok(existsSync(join(prefixDest, 'apps/panel/package.json')));

  // 3. Docker save image archive (manifest.json)
  const imgTar = join(dir, 'docker-save.tar');
  createTar(
    imgTar,
    `
import io, sys, tarfile
with tarfile.open(sys.argv[1], 'w') as tf:
    data = b'[{"Config":"cfg.json","RepoTags":["servus-dev:1"],"Layers":[]}]'
    info = tarfile.TarInfo('manifest.json')
    info.size = len(data)
    tf.addfile(info, io.BytesIO(data))
`,
  );
  const imgDest = join(dir, 'out-img');
  const imgRes = runDevUpdateLib('detect_and_extract_archive "$1" "$2"', [imgTar, imgDest]);
  assert.equal(imgRes.status, 0, imgRes.stderr);
  assert.equal(imgRes.stdout.trim(), 'docker-image');

  // 4. Reject traversal, absolute paths, and escaping symlinks
  const unsafeBuilders = [
    [
      'traversal.tar',
      `
import io, sys, tarfile
with tarfile.open(sys.argv[1], 'w') as tf:
    info = tarfile.TarInfo('../escape')
    info.size = 1
    tf.addfile(info, io.BytesIO(b'x'))
`,
      /traversal/,
    ],
    [
      'absolute.tar',
      `
import io, sys, tarfile
with tarfile.open(sys.argv[1], 'w') as tf:
    info = tarfile.TarInfo('/tmp/evil')
    info.size = 1
    tf.addfile(info, io.BytesIO(b'x'))
`,
      /absolute archive path/,
    ],
    [
      'symlink-escape.tar',
      `
import sys, tarfile
with tarfile.open(sys.argv[1], 'w') as tf:
    info = tarfile.TarInfo('badlink')
    info.type = tarfile.SYMTYPE
    info.linkname = '../../etc/shadow'
    tf.addfile(info)
`,
      /escapes archive root/,
    ],
  ];

  for (const [name, script, pattern] of unsafeBuilders) {
    const badTar = join(dir, name);
    createTar(badTar, script);
    const badDest = join(dir, `out-${name}`);
    const badRes = runDevUpdateLib('detect_and_extract_archive "$1" "$2"', [badTar, badDest]);
    assert.notEqual(badRes.status, 0, `Expected unsafe archive ${name} to fail`);
    assert.match(badRes.stderr, pattern);
  }
});

test('render_dev_compose generates standalone dev compose without supervisor bindings', () => {
  const dir = makeTempDir();
  const out = join(dir, 'compose-dev.yaml');
  const res = runDevUpdateLib('render_dev_compose "$1"', [out]);
  assert.equal(res.status, 0, res.stderr);
  const yaml = readFileSync(out, 'utf8');
  assert.ok(yaml.includes('SERVUS_DEV_IMAGE'));
  assert.ok(yaml.includes('SERVUS_DATA_DIR'));
  assert.ok(yaml.includes('SERVUS_HOST_DOMAINS_API_URL'));
  assert.ok(yaml.includes('SERVUS_HOST_DOMAINS_AUTOMATIC'));
  assert.ok(yaml.includes('PANEL_UPDATER_APPLY_ENABLED: "false"'));
  assert.ok(yaml.includes('entrypoint: [/usr/local/bin/node]'));
  assert.ok(yaml.includes('cpu_shares: 2048'));
  assert.ok(yaml.includes('cpu_shares: 1024'));
  assert.ok(yaml.includes('oom_score_adj: -500'));
  assert.ok(yaml.includes('oom_score_adj: -300'));
  assert.equal(yaml.includes('PANEL_SUPERVISOR_SOCKET'), false);
  assert.equal(yaml.includes('PANEL_SUPERVISOR_SECRET_FILE'), false);
  assert.equal(yaml.includes('lifecycle-gate.sh'), false);
});

test('dev_build_resource_args and scripts/harden-host.sh compute bounded host limits without root', () => {
  const res = spawnSync(
    'bash',
    ['-c', 'set -Eeuo pipefail; source "$1"; SERVUS_HOST_CPUS=2 SERVUS_HOST_MEM_MB=1895 SERVUS_CGROUP_ROOT=/nonexistent dev_build_resource_args', 'dev-args', devUpdateScript],
    { env: { ...process.env, SERVUS_DEV_UPDATE_LIBRARY: '1' }, encoding: 'utf8' },
  );
  assert.equal(res.status, 0, res.stderr);
  assert.deepEqual(res.stdout.trim().split('\n'), [
    '--cpu-shares',
    '256',
    '--cpu-period',
    '100000',
    '--cpu-quota',
    '100000',
    '--memory',
    '947m',
  ]);

  const hardenHostScript = fileURLToPath(new URL('../../scripts/harden-host.sh', import.meta.url));
  const helpRes = spawnSync('bash', [hardenHostScript, '--help'], { encoding: 'utf8' });
  assert.equal(helpRes.status, 0, helpRes.stderr);
  assert.match(helpRes.stdout, /servus-builds\.slice/);

  const dryRes = spawnSync('bash', [hardenHostScript, '--dry-run'], {
    env: { ...process.env, SERVUS_HOST_CPUS: '2', SERVUS_HOST_MEM_MB: '1895' },
    encoding: 'utf8',
  });
  assert.equal(dryRes.status, 0, dryRes.stderr);
  assert.match(dryRes.stdout, /CPUQuota=120% MemoryHigh=947M MemoryMax=1231M TasksMax=512/);
  assert.match(dryRes.stdout, /CPUWeight=500 IOWeight=500 OOMScoreAdjust=-900/);
  assert.match(dryRes.stdout, /vm\.swappiness=10/);

  const calcRes = spawnSync(
    'bash',
    ['-c', 'set -Eeuo pipefail; source "$1"; compute_build_slice_limits 1 1024; compute_build_slice_limits 4 8192', 'harden-calc', hardenHostScript],
    { env: { ...process.env, SERVUS_HARDEN_HOST_LIBRARY: '1' }, encoding: 'utf8' },
  );
  assert.equal(calcRes.status, 0, calcRes.stderr);
  assert.deepEqual(calcRes.stdout.trim().split('\n'), ['60 512 665', '280 5734 6553']);
});

test('dev-push-vps.sh --pack-only creates a clean source archive compatible with dev-update', () => {
  const dir = makeTempDir();
  const outTar = join(dir, 'packed.tar.gz');
  const packRes = spawnSync('bash', [devPushScript, '--pack-only', outTar], { encoding: 'utf8' });
  assert.equal(packRes.status, 0, packRes.stderr);
  assert.match(packRes.stdout, /^sha256: [0-9a-f]{64}$/m);
  assert.match(packRes.stdout, /^revision: [0-9a-f]{40}$/m);
  assert.match(packRes.stdout, /sudo \/usr\/local\/sbin\/servus-dev-update --url/);

  const listRes = spawnSync('tar', ['-tzf', outTar], { encoding: 'utf8' });
  assert.equal(listRes.status, 0, listRes.stderr);
  const entries = listRes.stdout.splitlines ? listRes.stdout.splitlines() : listRes.stdout.split('\n').filter(Boolean);
  assert.ok(entries.some(e => e === './Dockerfile' || e === 'Dockerfile'), 'Archive must include Dockerfile');
  assert.ok(
    entries.some(e => e === './apps/panel/package.json' || e === 'apps/panel/package.json'),
    'Archive must include apps/panel/package.json',
  );
  for (const forbidden of ['.git/', 'node_modules/', '.data/', 'artifacts/', '.env']) {
    assert.equal(
      entries.some(e => e.includes(`/${forbidden}`) || e === forbidden.replace(/\/$/, '')),
      false,
      `Archive must exclude ${forbidden}`,
    );
  }

  const extractDir = join(dir, 'extracted-pack');
  const extractRes = runDevUpdateLib('detect_and_extract_archive "$1" "$2"', [outTar, extractDir]);
  assert.equal(extractRes.status, 0, extractRes.stderr);
  assert.equal(extractRes.stdout.trim(), 'source');
  assert.ok(existsSync(join(extractDir, 'Dockerfile')));
});

test('dev update tooling stays isolated from customer installer and signed release manifest', () => {
  const manifest = readFileSync(releaseFilesList, 'utf8');
  assert.equal(manifest.includes('dev-update.sh'), false);
  assert.equal(manifest.includes('dev-push-vps.sh'), false);
  const installer = readFileSync(installScript, 'utf8');
  assert.equal(installer.includes('dev-update'), false);
});

test('dev-push-vps.sh documents --fast-dist and rejects conflicting actions', () => {
  const helpRes = spawnSync('bash', [devPushScript, '--help'], { encoding: 'utf8' });
  assert.equal(helpRes.status, 0, helpRes.stderr);
  assert.match(helpRes.stdout, /--fast-dist/);

  const conflictRes = spawnSync('bash', [devPushScript, '--fast-dist', '--status'], { encoding: 'utf8' });
  assert.notEqual(conflictRes.status, 0);
  assert.match(conflictRes.stderr, /Specify at most one action/);
});
