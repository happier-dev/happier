import { expect, test, type Page, type Request } from '@playwright/test';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { delimiter, join } from 'node:path';

import { projectExternalActionMachineRuntimeDemandV1 } from '@happier-dev/protocol/actions/actionSpecs';
import { ExternalActionExecutionAuthorizationRequestV1Schema, ExternalActionRequestEnvelopeSchema } from '@happier-dev/protocol/actions/externalActionApi';
import { openExternalActionRequestV2 } from '@happier-dev/protocol/actions/externalActionEncryption';
import { ActionOperationListV1ResponseSchema, ActionOperationRevisionEphemeralV1Schema } from '@happier-dev/protocol/actions/operations/v1';
import { getMachineAdminAccessV1, mutateMachineAdminAccessV1 } from '@happier-dev/protocol/machines/adminAccessV1';
import { MachineSetupUpdatesRolloutInputV1Schema } from '@happier-dev/protocol/machines/managed/actionsV1';

import { createAccountServerMachineMetadataClient } from '../../../../apps/cli/src/api/machine/accountServerMachineMetadata';
import { readAccountIdFromToken, readCredentialEpochFromToken } from '../../../../apps/cli/src/cloud/decodeJwtPayload';
import { decodeStoredCredentials } from '../../../../apps/cli/src/persistence';
import type { TestAuth } from '../../src/testkit/auth';
import { startProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { repoRootDir } from '../../src/testkit/paths';
import { resolveUiWebBeforeAllTimeoutMs, resolveUiWebScriptFetchTotalTimeoutMs, startUiWeb } from '../../src/testkit/process/uiWeb';
import { createRunDirs } from '../../src/testkit/runDir';
import { buildAuthBootstrapStorageSnapshot } from '../../src/testkit/uiE2e/buildAuthBootstrapStorageSnapshot';
import { gotoCommittedWithRetries, normalizeLoopbackBaseUrl } from '../../src/testkit/uiE2e/pageNavigation';
import { installAuthBootstrapStorageSnapshot } from '../../src/testkit/uiE2e/readLegacyAuthSecretFromLocalStorage';
import { secretBearingBrowserCapturePolicy } from '../../src/testkit/uiE2e/secretBearingBrowserCapture';

const run = createRunDirs({ runLabel: 'ui-e2e' });
test.use(secretBearingBrowserCapturePolicy);
test.skip(process.platform !== 'linux', 'The fleet fixture exercises the Linux Apt package boundary.');

const rolloutAction = 'machines.setup.updates.rollout';

function readSubmittedRollout(request: Request, serverIdentityId: string, auth: TestAuth) {
  const body: unknown = request.postDataJSON();
  const direct = ExternalActionRequestEnvelopeSchema.safeParse(body);
  const envelope = direct.success ? direct.data : ExternalActionExecutionAuthorizationRequestV1Schema.parse(body).envelope;
  if (envelope.target?.kind !== 'machine') throw new Error('Rollout did not address a Machine');
  const accountId = readAccountIdFromToken(auth.token);
  const tokenEpoch = readCredentialEpochFromToken(auth.token);
  if (!accountId || tokenEpoch === null) throw new Error('Fixture Account authentication missing');
  const input = envelope.v === 1 ? envelope.input : openExternalActionRequestV2({
    envelope,
    binding: { serverIdentityId, accountId, authentication: { kind: 'account', tokenEpoch }, actionId: rolloutAction,
      requestId: envelope.requestId, target: envelope.target },
    material: { type: 'dataKey', machineKey: auth.accountMachineKey },
    projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
  })?.input;
  return { requestId: envelope.requestId, target: envelope.target, input: MachineSetupUpdatesRolloutInputV1Schema.parse(input) };
}

async function aptFixture(directory: string, name: string) {
  await mkdir(directory, { recursive: true });
  const installed = join(directory, 'installed');
  const candidate = join(directory, 'candidate');
  const attempts = join(directory, 'attempts');
  const uid = join(directory, 'sudo-uid.mjs');
  await writeFile(uid, 'process.getuid = () => 0;\n');
  await writeFile(installed, '1.0');
  await writeFile(candidate, '2.0');
  await writeFile(attempts, '');

  // Give only the interpreter child the simulated sudo identity. All writes
  // terminate at the fixture package commands, and no real sudo is invoked.
  await writeFile(join(directory, 'sudo'), `#!/bin/sh
if [ "$*" = '-n -u root true' ]; then exit 0; fi
if [ "$1 $2 $3 $4" != '-n -u root --' ]; then exit 2; fi
shift 4
case " $* " in
  *' machine effect-internal '*)
    executable="$1"
    shift
    exec "$executable" --import "$FLEET_APT_FIXTURE/sudo-uid.mjs" "$@";;
  *) exit 2;;
esac
`, { mode: 0o755 });
  const source = `#!${process.execPath}
import * as fs from 'node:fs';
import * as path from 'node:path';
const dir = process.env.FLEET_APT_FIXTURE;
const name = ${JSON.stringify(name)};
const args = process.argv.slice(2);
const installed = fs.readFileSync(path.join(dir, 'installed'), 'utf8');
const candidate = fs.readFileSync(path.join(dir, 'candidate'), 'utf8');
const out = value => process.stdout.write(value + '\\n');
switch (path.basename(process.argv[1])) {
  case 'python3':
    if (args[0] !== '-c' || !args[1]?.includes('apt_pkg')) process.exit(2);
    out(JSON.stringify({ architecture: 'amd64', packages: installed === candidate ? [] :
      [{ name, version: candidate, architecture: 'amd64', security: true }] }));
    break;
  case 'dpkg-query': out([name, 'install ok installed', installed, 'amd64'].join('\\t')); break;
  case 'dpkg': if (args[0] !== '--print-architecture') process.exit(2); out('amd64'); break;
  case 'apt-cache':
    if (args[0] === 'policy') out(name + ':\\n  Candidate: ' + candidate + '\\n     ' + candidate + ' 500');
    else if (args[0] === 'show') out('Package: ' + name + '\\nVersion: ' + candidate + '\\nArchitecture: amd64');
    else process.exit(2);
    break;
  case 'apt-get':
    if (args[0] === '--version') { out('apt 2.8'); break; }
    fs.appendFileSync(path.join(dir, 'attempts'), JSON.stringify(args) + '\\n');
    if (args[0] !== 'install' || args[args.length - 1] !== name + '=' + candidate) process.exit(2);
    fs.writeFileSync(path.join(dir, 'installed'), candidate);
    break;
  case 'lslocks': out('{"locks":[]}'); break;
  case 'test': process.exit(args.join(' ') === '-e /var/run/reboot-required' ? 1 : 2);
}
`;
  for (const command of ['python3', 'dpkg-query', 'dpkg', 'apt-cache', 'apt-get', 'lslocks', 'test']) {
    await writeFile(join(directory, command), source, { mode: 0o755 });
  }
  return {
    name,
    env: { PATH: [directory, process.env.PATH].join(delimiter), FLEET_APT_FIXTURE: directory },
    offer: (version: string) => writeFile(candidate, version),
    installed: () => readFile(installed, 'utf8'),
    attempts: async () => (await readFile(attempts, 'utf8')).trim().split('\n').filter(Boolean)
      .map(line => JSON.parse(line) as string[]),
  };
}

function observeFleetOperationPushes(page: Page) {
  const machines = new Set<string>();
  page.on('websocket', socket => socket.on('framereceived', ({ payload }) => {
    if (typeof payload !== 'string' || !payload.startsWith('42[')) return;
    const [, packet] = JSON.parse(payload.slice(2));
    const parsed = ActionOperationRevisionEphemeralV1Schema.safeParse(packet);
    if (parsed.success) machines.add(parsed.data.machineId);
  }));
  return machines;
}

test('reviews and rolls out exact packages across two Machines, then stops on a stale review', async ({ page }) => {
  const uiEnv = process.env;
  test.setTimeout(resolveUiWebBeforeAllTimeoutMs(uiEnv));
  const testDir = run.testDir('fleet');
  const fixture = await startProjectDaemonFixture({ testDir, dbProvider: 'sqlite', daemonAuthentication: 'unconfirmed-terminal' });
  try {
    const account = await fixture.createAccount('fleet-owner');
    const credentials = decodeStoredCredentials(account.uiCredentials);
    if (!credentials) throw new Error('Fixture Account credentials missing');
    const targets: { apt: Awaited<ReturnType<typeof aptFixture>>; machineId: string }[] = [];
    for (const name of ['fleet-alpha', 'fleet-beta']) {
      const apt = await aptFixture(join(testDir, name), name);
      const machine = await fixture.enrollDaemon(account, { env: {
        ...apt.env,
        HAPPIER_CLI_SUBPROCESS_ENTRYPOINT: join(repoRootDir(), 'apps/cli/src/index.ts'),
      } });
      const { machineId } = machine.target;
      const withMetadata = await createAccountServerMachineMetadataClient({ machineId, credentials,
        serverHttpBaseUrl: fixture.server.baseUrl });
      const configured = await withMetadata(async port => {
        const saved = await getMachineAdminAccessV1(port);
        if (saved.status !== 'ready') throw new Error(`Administrator fixture read: ${saved.status}`);
        return mutateMachineAdminAccessV1({ expectedMetadataVersion: saved.metadataVersion, expectedAdminAccess: saved.policy,
          adminAccess: { version: 1, mode: 'preauthorized' }, comparison: 'field' }, port);
      });
      expect(configured).toMatchObject({ status: 'applied', policy: { mode: 'preauthorized' } });
      targets.push({ apt, machineId });
    }
    const checkUpdates = async () => {
      for (const { machineId } of targets) {
        expect(await account.execute('machines.setup.plan', { homeId: fixture.serverId, machineId,
          updates: { scope: 'security' }, mode: 'check' })).toMatchObject({
          ok: true, result: { updates: { observation: { pendingSecurity: 1 } } },
        });
      }
    };
    await checkUpdates();
    const storageScope = `fleet-${run.runId}`;
    const serverUrl = fixture.server.baseUrl;
    const ui = await startUiWeb({ testDir, env: { ...uiEnv,
      EXPO_PUBLIC_HAPPY_SERVER_URL: serverUrl, EXPO_PUBLIC_HAPPY_STORAGE_SCOPE: storageScope } });
    try {
      const pushed = observeFleetOperationPushes(page);
      await installAuthBootstrapStorageSnapshot(page, buildAuthBootstrapStorageSnapshot({ auth: account.auth, mode: 'dataKey',
        serverUrl, serverIdentityId: fixture.serverId, storageScope }));
      await gotoCommittedWithRetries(page, `${normalizeLoopbackBaseUrl(ui.baseUrl)}/machines/updates?happier_hmr=0`);
      const id = (suffix: string) => page.getByTestId(`machines.updates.${suffix}`);
      for (const { machineId } of targets) await expect(id(`row.${machineId}`)).toBeVisible({ timeout: 180_000 });

      async function review() {
        await id('review').click();
        await id('prepare').click();
        const details = page.getByRole('button', { name: 'Technical details' });
        const approval = id('approval');
        const start = id('start');
        try {
          await expect(start.or(details).or(approval)).toBeVisible({ timeout: resolveUiWebScriptFetchTotalTimeoutMs(uiEnv) });
        } catch (error) {
          throw new Error(`Fleet review did not settle:\n${await page.locator('main').ariaSnapshot()}`, { cause: error });
        }
        if (await details.isVisible()) {
          await details.click();
          throw new Error(`Fleet plan review failed: ${await id('failed-details-code').innerText()}`);
        }
        if (await approval.isVisible()) throw new Error('Fleet plan review unexpectedly asked for approval');
        for (const { apt, machineId } of targets) await expect(id(`planned.${machineId}`)).toContainText(apt.name);
      }
      async function start(reviewedVersion: string) {
        const admitted = page.waitForRequest(request => request.method() === 'POST'
          && new URL(request.url()).pathname === `/v1/actions/${rolloutAction}`, { timeout: 60_000 });
        await id('start').click();
        const confirmation = id('confirmation');
        const request = await Promise.race([
          admitted,
          confirmation.waitFor({ timeout: 60_000 }).then(async () => { await id('start').click(); return admitted; }),
        ]);
        const { requestId, target, input } = readSubmittedRollout(request, fixture.serverId, account.auth);
        expect(input).toMatchObject({ homeId: fixture.serverId, machineId: target.machineId, failurePolicy: 'fail_stop' });
        expect(input.batches.map(batch => batch.length)).toEqual([1, 1]);
        const submitted = input.batches.flat();
        expect(submitted.map(batch => batch.machineId).sort()).toEqual(targets.map(({ machineId }) => machineId).sort());
        expect(new Set(submitted.map(batch => batch.plan.planDigest)).size).toBe(2);
        for (const { apt, machineId } of targets) {
          const entry = submitted.find(candidate => candidate.machineId === machineId);
          expect(entry?.reboot).toBeUndefined();
          expect(entry?.plan.steps.flatMap(step => step.kind === 'package' ? step.packages : []))
            .toMatchObject([{ name: apt.name, version: reviewedVersion }]);
        }
        return { input, requestId };
      }

      await review();
      const restart = id('restart').and(page.getByRole('switch'));
      await restart.click();
      await expect(restart).toHaveAttribute('aria-checked', 'false');
      for (const { apt } of targets) expect(await apt.attempts()).toEqual([]);
      pushed.clear();
      await start('2.0');
      await expect(page.getByText(/rolled out/i)).toBeVisible({ timeout: 120_000 });
      for (const { apt, machineId } of targets) {
        expect(await apt.installed()).toBe('2.0');
        expect(await apt.attempts()).toEqual([expect.arrayContaining([`${apt.name}=2.0`])]);
        expect(pushed.has(machineId)).toBe(true);
        await apt.offer('3.0');
      }

      await checkUpdates();
      await id('progress-secondary-action').click();
      await review();
      const firstPlan = await page.getByTestId(/^machines\.updates\.planned\./).first().getAttribute('data-testid');
      const firstTarget = targets.find(target => firstPlan === `machines.updates.planned.${target.machineId}`);
      if (!firstTarget) throw new Error('First reviewed target missing');
      await firstTarget.apt.offer('4.0');
      const stale = await start('3.0');
      expect(stale.input.batches[0]?.[0]?.machineId).toBe(firstTarget.machineId);
      await expect(id('progress-details-toggle')).toBeVisible({ timeout: 120_000 });
      for (const { apt } of targets) {
        expect(await apt.installed()).toBe('2.0');
        expect(await apt.attempts()).toEqual([expect.arrayContaining([`${apt.name}=2.0`])]);
      }
      const terminal = await account.execute('action.operations.list', { serverId: fixture.serverId,
        machineId: stale.input.machineId, requestIdentity: { actionId: rolloutAction, requestId: stale.requestId } });
      if (!terminal.ok) throw new Error(`Could not read the rollout operation: ${terminal.errorCode}`);
      expect(ActionOperationListV1ResponseSchema.parse(terminal.result).items).toMatchObject([
        { actionId: rolloutAction, state: 'failed', error: { errorCode: 'plan_changed' } },
      ]);
    } finally { await ui.stop(); }
  } finally { await fixture.stop(); }
});
