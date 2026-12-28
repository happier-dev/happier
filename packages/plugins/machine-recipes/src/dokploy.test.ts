import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  applyMachineSetupEffectPlan, checkMachineSetupEffectPlan, createMachineSetupNativeBackend, runMachineSetupNativeCommand,
} from '@happier-dev/cli-common/machineSetup';
import { MachineRecipeStepV1Schema } from '@happier-dev/protocol/machines/setup/machineRecipeV1';
import { expect, it, onTestFinished } from 'vitest';
import { dokploy } from './dokploy.js';

// Execute the authored shell unchanged; Docker and destructive filesystem commands
// are OS boundaries, with no connection to the test host's engine or /etc.
function removal(mode: 'inactive' | 'manager' | 'populated' | 'denied' | 'query-failed') {
  const root = mkdtempSync(join(tmpdir(), 'happier-dokploy-remove-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const calls = join(root, 'calls');
  writeFileSync(calls, '');
  const executable = (name: string, body: string) => writeFileSync(join(root, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  executable('uname', 'echo Linux');
  executable('rm', 'printf "rm %s\\n" "$*" >> "$FAKE_CALLS"');
  // Swarm ends a removed service's containers a little later; until then Docker refuses to remove their volumes.
  const ending = join(root, 'ending');
  executable('sleep', 'exit 0');
  executable('docker', `
case "$1 $2" in
  'info '|'info --format')
    if [ "$FAKE_MODE" = denied ]; then echo 'permission denied connecting to Docker' >&2; exit 1; fi
    if [ "$2" = --format ]; then
      if [ "$FAKE_MODE" = inactive ]; then echo false; else echo true; fi
    fi ;;
  'service ls'|'secret ls')
    if [ "$FAKE_MODE" = inactive ]; then echo 'This node is not a swarm manager' >&2; exit 1; fi
    if [ "$FAKE_MODE" = query-failed ]; then echo 'Docker API unavailable' >&2; exit 1; fi
    if [ "$FAKE_MODE" = populated ]; then
      if [ "$1" = service ]; then printf '%s\\n' dokploy dokploy-postgres unrelated-service;
      else printf '%s\\n' dokploy_auth_secret dokploy_postgres_password unrelated-secret; fi
    fi ;;
  'container ls')
    case "$*" in *'label=com.docker.swarm.service.name=dokploy') if [ -s "$FAKE_ENDING" ]; then
      echo task-container; tail -c +2 "$FAKE_ENDING" > "$FAKE_ENDING.next"; mv "$FAKE_ENDING.next" "$FAKE_ENDING"; fi; exit 0 ;;
      *label=*) exit 0 ;; esac
    if [ "$FAKE_MODE" = populated ]; then printf '%s\\n' dokploy-traefik unrelated-container; fi ;;
  'volume ls')
    if [ "$FAKE_MODE" = populated ]; then printf '%s\\n' dokploy dokploy-postgres unrelated-volume; fi ;;
  'volume rm') if [ -s "$FAKE_ENDING" ]; then echo 'volume is in use' >&2; exit 1; fi; printf 'docker %s\\n' "$*" >> "$FAKE_CALLS" ;;
  'service rm') [ "$3" != dokploy ] || printf 'xx' > "$FAKE_ENDING"; printf 'docker %s\\n' "$*" >> "$FAKE_CALLS" ;;
  'secret rm'|'container rm') printf 'docker %s\\n' "$*" >> "$FAKE_CALLS" ;;
  *) echo "Unexpected Docker command: $*" >&2; exit 99 ;;
esac`);
  const step = dokploy.removeSteps?.find(candidate => candidate.kind === 'script');
  if (step?.kind !== 'script') throw new Error('Dokploy removal must have its authored script');
  return {
    run: () => spawnSync(step.shell, ['-s', '--'], { input: step.body, encoding: 'utf8',
      env: { ...process.env, PATH: `${root}:${process.env.PATH}`, FAKE_MODE: mode, FAKE_CALLS: calls, FAKE_ENDING: ending } }),
    calls: () => readFileSync(calls, 'utf8').trim().split('\n').filter(Boolean),
  };
}

it.skipIf(process.platform === 'win32').each(['inactive', 'manager'] as const)(
  'removes an absent Dokploy idempotently on an %s engine', mode => {
    const fixture = removal(mode);
    for (let attempt = 0; attempt < 2; attempt++) {
      const result = fixture.run();
      expect({ status: result.status, stderr: result.stderr }).toEqual({ status: 0, stderr: '' });
    }
    expect(fixture.calls()).toEqual(['rm -rf -- /etc/dokploy', 'rm -rf -- /etc/dokploy']);
  },
);

it.skipIf(process.platform === 'win32')('removes only Dokploy resources from an available manager', () => {
  const fixture = removal('populated');
  const result = fixture.run();
  expect({ status: result.status, stderr: result.stderr }).toEqual({ status: 0, stderr: '' });
  expect(fixture.calls()).toEqual([
    'docker service rm dokploy', 'docker service rm dokploy-postgres',
    'docker container rm --force dokploy-traefik',
    'docker volume rm dokploy', 'docker volume rm dokploy-postgres',
    'docker secret rm dokploy_postgres_password', 'docker secret rm dokploy_auth_secret',
    'rm -rf -- /etc/dokploy',
  ]);
});

it.skipIf(process.platform === 'win32').each(['denied', 'query-failed'] as const)(
  'surfaces a genuine Docker %s failure without claiming removal', mode => {
    const fixture = removal(mode);
    expect(fixture.run().status).toBe(1);
    expect(fixture.calls()).toEqual([]);
  },
);

function installation(initial: 'fresh' | 'service-only' | 'working' | 'denied' | 'service-query-failed') {
  const root = mkdtempSync(join(tmpdir(), 'happier-dokploy-install-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const executable = (name: string, body: string) => writeFileSync(join(root, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  const calls = join(root, 'calls');
  const shellEnv = join(root, 'bash-env');
  writeFileSync(calls, '');
  // Supply an eligible Linux host without exposing the test runner's /etc or
  // depending on whether the runner itself is containerized.
  writeFileSync(shellEnv, `function [ {
  if [[ "$*" == '-f /.dockerenv ]' ]]; then return 1; fi
  builtin [ "$@"
}
`);
  executable('uname', 'echo Linux');
  executable('id', 'echo 0');
  for (const name of ['mkdir', 'chmod', 'ss', 'ip', 'sleep']) executable(name, 'exit 0');
  executable('curl', 'exit 99');
  executable('openssl', 'echo fixture-placeholder-0123456789-abcdef');
  if (initial !== 'fresh') writeFileSync(join(root, 'swarm'), '');
  if (initial === 'service-only' || initial === 'working') writeFileSync(join(root, 'service'), '');
  if (initial === 'working') writeFileSync(join(root, 'proxy'), 'running');
  executable('docker', `
set -eu
cd "$FIXTURE_ROOT"
case "$1 \${2-}" in
  'info '|'info --format')
    [ "$FIXTURE_MODE" != denied ] || exit 1
    if [ "\${2-}" = --format ]; then
      if [ -f swarm ]; then echo active; else echo inactive; fi
    fi ;;
  'service ls')
    [ -f swarm ] && [ "$FIXTURE_MODE" != service-query-failed ] || exit 1
    if [ -f service ]; then echo dokploy; fi ;;
  'container ls')
    if [ -f proxy ]; then
      state=$(cat proxy)
      if [ "$state" = running ] || echo "$*" | grep -q -- --all; then
        printf 'dokploy-traefik %s\\n' "$state"
      fi
    fi ;;
  'swarm leave') echo swarm-leave >> calls; rm -f swarm service ;;
  'swarm init') echo swarm-init >> calls; touch swarm ;;
  'network rm'|'network create'|'secret create') ;;
  'service create')
    if [ "$4" = dokploy ]; then touch service; fi ;;
  'run -d')
    echo proxy-run >> calls
    if [ -f proxy ]; then exit 1; fi
    if [ "$FIXTURE_FAILURE" = created ]; then echo created > proxy; exit 1; fi
    if [ "$FIXTURE_FAILURE" = missing ]; then exit 1; fi
    if [ "$FIXTURE_FAILURE" = exits ]; then echo exited > proxy; else echo running > proxy; fi ;;
  'start dokploy-traefik')
    echo proxy-start >> calls
    [ -f proxy ] || exit 1
    echo running > proxy ;;
  *) echo "Unexpected Docker command: $*" >&2; exit 99 ;;
esac`);
  let failure: 'missing' | 'created' | 'exits' | 'none' = 'none';
  const backend = createMachineSetupNativeBackend({ platform: 'linux', run: command => {
    if (command.executable !== 'bash' && command.executable !== 'sh') throw new Error(`Unexpected command ${command.executable}`);
    return runMachineSetupNativeCommand({ ...command, env: {
      ...command.env, PATH: `${root}:/usr/bin:/bin`, BASH_ENV: shellEnv, FIXTURE_ROOT: root, FIXTURE_MODE: initial,
      FIXTURE_FAILURE: failure, DOKPLOY_VERSION: 'latest', ENDPOINT_MODE: 'dnsrr', ADVERTISE_ADDR: '192.0.2.1',
    } });
  } });
  // The footprint directory is covered by the native recipe tests. Run every
  // authored installer step through the same Plan and Apply interpreter.
  const steps = dokploy.steps.filter(step => step.kind === 'script').map(step => MachineRecipeStepV1Schema.parse(step));
  const plan = () => checkMachineSetupEffectPlan({ basis: { kind: 'setup', machineId: 'dokploy-fixture', desiredRevision: 0 }, steps, backend });
  return {
    plan,
    apply: async () => applyMachineSetupEffectPlan({ plan: await plan(), backend }),
    failProxy: (value: typeof failure) => { failure = value; },
    calls: () => readFileSync(calls, 'utf8').trim().split('\n').filter(Boolean),
  };
}

it.skipIf(process.platform === 'win32')('considers the service and running proxy together when planning Dokploy', async () => {
  const working = installation('working');
  expect((await working.plan()).nativeFacts.every(fact => fact.status === 'satisfied')).toBe(true);
  expect(await working.apply()).toMatchObject({ status: 'applied', completedStepIds: [] });
  expect(working.calls()).toEqual([]);

  const partial = installation('service-only');
  expect((await partial.plan()).nativeFacts.some(fact => fact.status === 'drifted')).toBe(true);
});

it.skipIf(process.platform === 'win32').each(['missing', 'created', 'exits'] as const)(
  'fails Apply when the proxy does not start (%s) and retries just the proxy',
  async failure => {
    const fixture = installation('fresh');
    fixture.failProxy(failure);
    expect(await fixture.apply()).toMatchObject({
      status: 'failed', stepId: 'proxy',
      reason: failure === 'exits' ? 'required_fact_unavailable' : 'native_effect_failed',
    });
    expect((await fixture.plan()).nativeFacts.some(fact => fact.status === 'drifted')).toBe(true);

    fixture.failProxy('none');
    expect(await fixture.apply()).toMatchObject({ status: 'applied', completedStepIds: ['proxy'] });
    expect((await fixture.plan()).nativeFacts.every(fact => fact.status === 'satisfied')).toBe(true);
    expect(fixture.calls()).toEqual(['swarm-leave', 'swarm-init', 'proxy-run', failure === 'missing' ? 'proxy-run' : 'proxy-start']);
  },
);

it.skipIf(process.platform === 'win32').each(['denied', 'service-query-failed'] as const)(
  'keeps Dokploy unavailable when Docker cannot establish Swarm state (%s)',
  async state => {
    const fixture = installation(state);
    expect(await fixture.apply()).toMatchObject({ status: 'unavailable', reason: 'required_fact_unavailable' });
    expect(fixture.calls()).toEqual([]);
  },
);
