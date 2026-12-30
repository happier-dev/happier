import { mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';

import { resolveNativeAgentLaunchEnvironment } from '@/agent/runtime/launchEnvironment';
import { readAgentStateSharingDescriptor } from '@/session/handoff/agentBundle/guestHome';
import { resolveRequesterNativeHomeEnvironment } from '@/daemon/connectedServices/materialize/requesterNativeHome';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { writeExecutableShimSync } from '@/testkit/fs/executableShim';
import { createTempDir, removeTempDir } from '@/testkit/fs/tempDir';
import { readOpenCodeServerEndpoint } from '../../../../../packages/plugins/opencode/src/agent/runtime/server/endpoint';
import { buildSpawnChildProcessEnv } from './buildSpawnChildProcessEnv';
import { resolveSpawnChildEnvironment } from './resolveSpawnChildEnvironment';

/**
 * What the owner of a computer exported for their own OpenCode never reaches a
 * guest's Session. Real: the admitted plugin, the launch's environment owners, the
 * runner's launch environment and OpenCode's choice of a server. Only the program is a stand-in.
 */
const OWNER_SERVER = 'http://127.0.0.1:49777';
let fixture: Awaited<ReturnType<typeof createAdmittedPluginRuntimeFixture>>;
let home: string;
let guestHome: string;

beforeEach(async () => {
  home = await createTempDir('happier-guest-opencode-', tmpdir());
  guestHome = join(home, 'guest');
  await mkdir(guestHome);
  fixture = await createAdmittedPluginRuntimeFixture({ runtimeOptions: { pluginIds: ['happier.agent.opencode'] } });
});
afterEach(async () => {
  await fixture.dispose();
  await removeTempDir(home);
});

/** The launch environment OpenCode's runtime receives, after the daemon's and the runner's owners. */
async function launch(guest: boolean, chosen: Record<string, string> = {}): Promise<Readonly<Record<string, string>>> {
  const descriptor = await readAgentStateSharingDescriptor(fixture.registry, 'opencode');
  if (!descriptor?.nativeHome) throw new Error('OpenCode declares no home');
  const program = writeExecutableShimSync({ dir: home, fileName: 'opencode', contents: '#!/bin/sh\necho 1.19.6\n' });
  const processEnv = { PATH: '/usr/bin:/bin', HOME: join(home, 'owner'), HAPPIER_HOME_DIR: fixture.happyHomeDir, HAPPIER_OPENCODE_PATH: program,
    HAPPIER_OPENCODE_SERVER_URL: OWNER_SERVER, HAPPIER_OPENCODE_SERVER_URL_EXPLICIT: '1',
    OPENCODE_DB: join(home, 'owner/opencode.db'), OPENCODE_CONFIG: join(home, 'owner/opencode.json') };
  const child = await resolveSpawnChildEnvironment({
    happyHomeDir: fixture.happyHomeDir, pluginRuntimeRegistry: fixture.registry,
    options: { directory: home, backendTarget: { kind: 'backend', backendId: 'opencode', sourceKind: 'built_in' } },
    profileEnvironmentVariables: chosen, daemonSpawnHooks: null, processEnv,
    ...(guest ? { allowNativeAccountCredentials: false } : {}),
    connectedServiceAuth: guest ? { env: { ...resolveRequesterNativeHomeEnvironment(guestHome, descriptor.nativeHome) },
      targetMaterializedRoot: guestHome, cleanupOnFailure: null, cleanupOnExit: null,
      qualifiedPurposeBindingSnapshot: null } : null,
    logDebug: () => {}, logInfo: () => {}, logWarn: () => {},
  });
  if (!child.ok) throw new Error(child.errorMessage);
  return resolveNativeAgentLaunchEnvironment({ processEnv: buildSpawnChildProcessEnv({
    processEnv, extraEnv: child.extraEnvForChild, unsetEnvKeys: child.unsetEnvKeys }) }).values;
}
const endpointOf = (values: Readonly<Record<string, string>>) => readOpenCodeServerEndpoint({ config: { values } }, { env: values });

it.skipIf(process.platform === 'win32')('gives the owner\'s OpenCode server and database to the owner\'s own Session only', async () => {
  const own = await launch(false);
  expect(endpointOf(own)).toMatchObject({ mode: 'external-attach', baseUrl: OWNER_SERVER });
  expect(own).toHaveProperty('OPENCODE_DB');

  const guest = await launch(true);
  expect(endpointOf(guest)).toEqual({ mode: 'managed-spawn' });
  expect(guest).not.toHaveProperty('OPENCODE_DB');
  expect(guest).toMatchObject({ XDG_DATA_HOME: guestHome });
  expect(Object.values(guest).filter(value => value.startsWith(join(home, 'owner')))).toEqual([]);
});

it.skipIf(process.platform === 'win32').each([
  ['kept', () => ({ HOME: guestHome })], ['not kept', () => ({})],
] as const)('reopens a stopped guest Session with the program in the owner\'s home (own home %s)', async (_, kept) => {
  const descriptor = await readAgentStateSharingDescriptor(fixture.registry, 'opencode');
  if (!descriptor?.nativeHome) throw new Error('OpenCode declares no home');
  const ownerHome = join(home, 'owner');
  await mkdir(join(ownerHome, '.opencode/bin'), { recursive: true });
  const program = writeExecutableShimSync({ dir: join(ownerHome, '.opencode/bin'), fileName: 'opencode', contents: '#!/bin/sh\necho 1.19.6\n' });
  const ownSignIn = { ...resolveRequesterNativeHomeEnvironment(guestHome, descriptor.nativeHome), HOME: guestHome };
  const child = await resolveSpawnChildEnvironment({
    happyHomeDir: fixture.happyHomeDir, pluginRuntimeRegistry: fixture.registry,
    options: { directory: home, existingSessionId: 'session', backendTarget: { kind: 'backend', backendId: 'opencode', sourceKind: 'built_in' } },
    profileEnvironmentVariables: kept(), daemonSpawnHooks: null,
    processEnv: { PATH: '/usr/bin:/bin', HOME: ownerHome, HAPPIER_HOME_DIR: fixture.happyHomeDir },
    allowNativeAccountCredentials: false,
    connectedServiceAuth: { env: ownSignIn, targetMaterializedRoot: guestHome, cleanupOnFailure: null, cleanupOnExit: null,
      qualifiedPurposeBindingSnapshot: null },
    logDebug: () => {}, logInfo: () => {}, logWarn: () => {},
  });
  if (!child.ok) throw new Error(`${child.errorCode}: ${child.errorMessage}`);
  expect(JSON.stringify(child.agentCliLaunchSpec)).toContain(program);
  expect(child.extraEnvForChild).toMatchObject(ownSignIn);
});

it.skipIf(process.platform === 'win32')('keeps the server a guest chose', async () => {
  expect(endpointOf(await launch(true, { HAPPIER_OPENCODE_SERVER_URL: 'http://guest.invalid' })))
    .toMatchObject({ mode: 'external-attach', baseUrl: 'http://guest.invalid' });
});
