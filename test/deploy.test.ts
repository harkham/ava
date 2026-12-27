import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';

const root = resolve(import.meta.dirname, '..');

/** Runs deploy.sh for real, with an `ssh` that stays on this machine and a `docker` and a `kubectl` that only take notes. */
function deploy(rounds: string[], rmi = 'exit 0') {
  const home = mkdtempSync(join(tmpdir(), 'ava-deploy-'));
  try {
    const bin = join(home, 'bin');
    mkdirSync(bin);
    mkdirSync(join(home, 'overlay'));
    writeFileSync(join(home, 'overlay', 'kustomization.yaml'), '');
    const command = (name: string, body: string) => {
      writeFileSync(join(bin, name), `#!/usr/bin/env bash\n${body}\n`);
      chmodSync(join(bin, name), 0o755);
    };
    command('ssh', 'shift; exec bash -c "$*"');
    command('kubectl', 'echo "kubectl $*" >> "$HOME/calls"; [[ "$*" != *"apply -f -"* ]] || cat > /dev/null');
    // Each call to `docker images` gives the next round, then nothing.
    rounds.forEach((ids, i) => writeFileSync(join(home, `round-${i}`), ids));
    command('docker', `echo "docker $*" >> "$HOME/calls"
case "$1" in
  images) n=$(cat "$HOME/n" 2>/dev/null || echo 0); echo $((n + 1)) > "$HOME/n"; cat "$HOME/round-$n" 2>/dev/null || true ;;
  rmi) ${rmi} ;;
esac`);
    const { status, stderr } = spawnSync('bash', [join(root, 'deploy/deploy.sh')], {
      encoding: 'utf8',
      timeout: 60_000,
      env: { PATH: `${bin}:${process.env.PATH}`, HOME: home, HIVE_SSH_HOST: 'my-server', HIVE_OVERLAY: join(home, 'overlay'), HIVE_NAMESPACE: 'hive' },
    });
    return { status, stderr, calls: readFileSync(join(home, 'calls'), 'utf8').trim().split('\n') };
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

test('a deployment removes what its build leaves behind, step after step', () => {
  const { status, stderr, calls } = deploy(['aaa\nbbb\n', 'ccc\n']);
  assert.equal(status, 0, stderr);
  assert.deepEqual(calls.filter((c) => c.startsWith('docker rmi')), ['docker rmi aaa bbb', 'docker rmi ccc']);
  // Only unnamed images, and only those of this stage: the server also builds other projects.
  for (const call of calls.filter((c) => c.startsWith('docker images')))
    assert.equal(call, 'docker images -q --filter dangling=true --filter label=ava.stage=build');
  assert.ok(!calls.some((c) => c.includes('prune')));
  // Once the image is safe in the registry, and before k3s downloads its own copy.
  const at = (start: string) => calls.findIndex((c) => c.startsWith(start));
  assert.ok(at('docker push') < at('docker rmi') && at('docker rmi') < at('kubectl apply'));
});

test('a cleanup that fails does not stop the deployment', () => {
  const { status, stderr, calls } = deploy(['aaa\n', 'aaa\n', 'aaa\n'], 'exit 1');
  assert.equal(status, 0, stderr);
  assert.equal(calls.filter((c) => c.startsWith('docker rmi')).length, 1);
  assert.ok(calls.some((c) => c.includes('rollout status')));
});

test('every step of the build stage carries the label, and the final image does not', () => {
  const stages = readFileSync(join(root, 'deploy/Dockerfile'), 'utf8').split(/^(?=FROM )/m).slice(1);
  assert.equal(stages.length, 2);
  assert.match(stages[0]!, /^FROM \S+ AS build\n(#.*\n)*LABEL ava\.stage=build\n/);
  assert.ok(!stages[1]!.includes('ava.stage'));
});
