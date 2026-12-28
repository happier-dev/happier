import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  applyMachineSetupEffectPlan, checkMachineSetupEffectPlan, createMachineSetupNativeBackend, runMachineSetupNativeCommand,
} from '@happier-dev/cli-common/machineSetup';
import { MachineRecipeStepV1Schema } from '@happier-dev/protocol/machines/setup/machineRecipeV1';
import { expect, it, onTestFinished } from 'vitest';
import { coolify } from './coolify.js';

function installation(state: string) {
  const root = mkdtempSync(join(tmpdir(), 'happier-coolify-check-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, 'uname'), '#!/bin/sh\necho Linux\n', { mode: 0o755 });
  writeFileSync(join(root, 'docker'), `#!/bin/sh
[ "$FIXTURE_STATE" != denied ] || exit 1
case "$1 $2" in
  'info ') exit 0 ;;
  'container ls')
    [ "$FIXTURE_STATE" != list-failed ] || exit 1
    # A healthy sibling must never count as the Coolify app.
    echo coolify-proxy
    case "$FIXTURE_STATE:$*" in
      healthy:*) echo coolify ;;
      stopped:*--all*) echo coolify ;;
      unhealthy:*health=healthy*|starting:*health=healthy*) ;;
      unhealthy:*|starting:*) echo coolify ;;
    esac ;;
  *) exit 99 ;;
esac
`, { mode: 0o755 });
  const install = coolify.steps.find(step => step.id === 'install');
  if (install?.kind !== 'script' || !install.check) throw new Error('Missing Coolify install probe');
  const backend = createMachineSetupNativeBackend({ platform: 'linux', run: command => {
    // All cases use the authored probe. Never run the vendor installer against
    // this fixture. A settled setup must skip the installer entirely.
    if (Buffer.from(command.inputBytes ?? []).toString() !== install.check?.body) throw new Error('Unexpected install effect');
    return runMachineSetupNativeCommand({ ...command, env: {
      ...command.env, PATH: `${root}:/usr/bin:/bin`, FIXTURE_STATE: state,
    } });
  } });
  const plan = () => checkMachineSetupEffectPlan({
    basis: { kind: 'setup', machineId: 'coolify-fixture', desiredRevision: 0 },
    steps: [MachineRecipeStepV1Schema.parse(install)], backend,
  });
  return { plan, apply: async () => applyMachineSetupEffectPlan({ plan: await plan(), backend }) };
}

it.skipIf(process.platform === 'win32')('skips the Coolify installer when its own container is running and healthy', async () => {
  const fixture = installation('healthy');
  expect((await fixture.plan()).nativeFacts).toMatchObject([{ stepId: 'install', status: 'satisfied' }]);
  expect(await fixture.apply()).toMatchObject({ status: 'applied', completedStepIds: [] });
});

it.skipIf(process.platform === 'win32').each(['stopped', 'unhealthy', 'starting', 'absent'])(
  'offers Coolify installation or repair when the app is %s', async state => {
    expect((await installation(state).plan()).nativeFacts).toMatchObject([{ stepId: 'install', status: 'drifted' }]);
  },
);

it.skipIf(process.platform === 'win32').each(['denied', 'list-failed'])(
  'keeps Coolify unavailable when Docker cannot establish container health (%s)', async state => {
    expect(await installation(state).apply()).toMatchObject({ status: 'unavailable', reason: 'required_fact_unavailable' });
  },
);
