import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, rename } from 'node:fs/promises';
import { hostname } from 'node:os';
import { join, resolve } from 'node:path';
import { it } from 'vitest';
import { MACHINE_LIST_ACTION_ID_V1, type ActionId } from '@happier-dev/protocol/actions/actionIds';
import { bindExternalActionExecutionAuthorizationHttpPathV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { ActionOperationGetV1ResponseSchema } from '@happier-dev/protocol/actions/operations/v1';
import { MACHINE_SETUP_APPLY_ACTION_ID_V1, MACHINE_SETUP_PLAN_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import { MACHINE_REMOVE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/specs/machineConnectionActionIdsV1';
import { PluginContributionIdentityV1Schema } from '@happier-dev/protocol/plugins/contributionIdentity';
import { CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION, buildAccountStoredContentCompatibilityHttpHeadersV1 } from '@happier-dev/protocol/clientCompatibility/accountStoredContentCompatibilityV1';
import { ManagedCancelOutputV1Schema, ManagedControllerReportV1Schema, ManagedGetOutputV1Schema, ManagedListOutputV1Schema, MachineSetupApplyResultV1Schema,
  MachineSetupPlanResultV1Schema, machineSetupApplyTargetFromPlanV1, unwrapManagedMachineReadV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { PluginJsonValueV2Schema } from '@happier-dev/protocol/plugins/contributions/jsonSchema';
import { MACHINE_PROVISIONER_DIMENSIONS_V1, type MachineProvisionerSelectionV1 } from '@happier-dev/protocol/plugins/contributions/machineProvisioners';
import { createRunDirs } from '../../src/testkit/runDir';
import { repoRootDir } from '../../src/testkit/paths';
import type { EnvOverrides } from '../../src/testkit/env';
import { runCliJson } from '../../src/testkit/uiE2e/cliJson';

/**
 * Real-provider variant; requires an explicitly selected disposable provider on
 * the selected controller host, creating a fresh SSH guest with a first-use
 * Trust prompt. Costs and guest deletion are part of this run.
 * The guest must reach server-light's loopback URL in the runner's network
 * namespace, and have the selected real Agent usable after enrollment. A remote
 * VM needs an existing reachable-Home fixture; this suite creates no transport.
 *
 * Required env: HAPPIER_E2E_MANAGED_JOURNEY=1,
 * HAPPIER_E2E_MANAGED_CONTROLLER_HOST, HAPPIER_E2E_MANAGED_PROVIDER_JSON,
 * HAPPIER_E2E_MANAGED_SELECTORS_JSON, HAPPIER_E2E_MANAGED_SELECTION_JSON,
 * HAPPIER_E2E_MANAGED_AGENT_TARGET_JSON, HAPPIER_E2E_MANAGED_GUEST_DIRECTORY,
 * HAPPIER_E2E_MANAGED_JOURNEY_TIMEOUT_MS, HAPPIER_TEST_POSTGRES_DATABASE_URL.
 * Source-server preparation supplies the guest CLI archive. Optional controller process
 * env (real provider configuration): HAPPIER_E2E_MANAGED_CONTROLLER_ENV_JSON.
 * Set HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT=1 before starting Vitest.
 * Opt-out is a skip, never successful composed evidence.
 */
const enabled = process.env.HAPPIER_E2E_MANAGED_JOURNEY === '1';
const required = (key: string) => {
  const value = process.env[key]?.trim();
  assert.ok(value, `Managed journey requires ${key}`);
  return value;
};
const timeoutMs = enabled ? Number(required('HAPPIER_E2E_MANAGED_JOURNEY_TIMEOUT_MS')) : 0;
if (enabled) assert.ok(Number.isSafeInteger(timeoutMs) && timeoutMs > 0, 'Journey timeout must be positive milliseconds');

it.skipIf(!enabled)('J1/J2 Create, Trust, Online, Stop, Start and both asleep Send routes deliver once before Delete', async () => {
  const deadlineAt = Date.now() + timeoutMs;
  assert.equal(hostname(), required('HAPPIER_E2E_MANAGED_CONTROLLER_HOST'), 'Run on the explicitly selected real controller');
  const provider = PluginContributionIdentityV1Schema.parse(JSON.parse(required('HAPPIER_E2E_MANAGED_PROVIDER_JSON')));
  const selectors = PluginJsonValueV2Schema.parse(JSON.parse(required('HAPPIER_E2E_MANAGED_SELECTORS_JSON')));
  const rawSelection: unknown = JSON.parse(required('HAPPIER_E2E_MANAGED_SELECTION_JSON'));
  assert.ok(rawSelection && typeof rawSelection === 'object' && !Array.isArray(rawSelection));
  const selection: Partial<Record<keyof MachineProvisionerSelectionV1, string>> = {};
  for (const [dimension, value] of Object.entries(rawSelection)) {
    const key = MACHINE_PROVISIONER_DIMENSIONS_V1.find(candidate => candidate === dimension);
    assert.ok(key, `Unknown native option dimension: ${dimension}`);
    assert.equal(typeof value, 'string', `Native option id for ${dimension} must be a string`);
    if (typeof value === 'string') selection[key] = value;
  }
  const agentTarget: unknown = JSON.parse(required('HAPPIER_E2E_MANAGED_AGENT_TARGET_JSON'));
  const guestDirectory = required('HAPPIER_E2E_MANAGED_GUEST_DIRECTORY');
  const controllerEnv: EnvOverrides = {};
  if (process.env.HAPPIER_E2E_MANAGED_CONTROLLER_ENV_JSON) {
    const env: unknown = JSON.parse(process.env.HAPPIER_E2E_MANAGED_CONTROLLER_ENV_JSON);
    assert.ok(env && typeof env === 'object' && !Array.isArray(env));
    for (const [key, value] of Object.entries(env)) {
      assert.equal(typeof value, 'string', `Controller environment ${key} must be a string`);
      if (typeof value === 'string') controllerEnv[key] = value;
    }
  }
  const [{ startTeamSetupFFixture }, { connectUiPersonActionClient }, { runManagedMachineJourney }] = await Promise.all([
    import('../../src/testkit/teamSetupF'), import('@happier-tests/ui-action-client'),
    import('../../src/scenarios/managedMachines.scenario'),
  ]);
  const run = createRunDirs({ runLabel: 'managed-machine-journey' });
  const testDir = run.testDir('create-trust-power-both-send-delete');
  const fixture = await startTeamSetupFFixture({ testDir, dbProvider: 'postgres', serverEnv: {
    DATABASE_URL: required('HAPPIER_TEST_POSTGRES_DATABASE_URL'), HAPPIER_DEV_GUEST_CLI_EXPORT: '1',
  } });
  let ui: Awaited<ReturnType<typeof connectUiPersonActionClient>> | undefined;
  try {
    const account = await fixture.createAccount('managed-journey-owner');
    const controller = await fixture.enrollDaemon(account, { env: controllerEnv });
    ui = await connectUiPersonActionClient({ serverUrl: fixture.server.baseUrl, accountSecret: account.auth.accountSigningSeed });
    await runManagedMachineJourney({ fixture, account, controller, ui, testDir, provider, selectors,
      selection, agentTarget, guestDirectory, deadlineAt,
      enrollmentIdentity: { kind: 'existingUser', role: 'personal' }, requireSshTrust: true });
  } finally {
    try { await ui?.close(); } finally { await fixture.stop(); }
  }
}, timeoutMs);

// Linux Docker variant using the official DockerLibrary bookworm-scm image.
// Only the third-party Agent is deterministic.
// Provider allocation, PostgreSQL Home, Account pairing, separate enrolled guest
// daemon, native power and both public Send paths remain real. Unlike placed
// sandbox Sessions, this calls ordinary acquire and requires enrolledMachineId.
const cancelLateEnrollment = process.env.HAPPIER_E2E_MANAGED_CANCEL_LATE_ENROLLMENT === '1';
const removeEnrolledGuest = process.env.HAPPIER_E2E_MANAGED_REMOVE_ENROLLED_GUEST === '1';
const replaceController = process.env.HAPPIER_E2E_MANAGED_CONTROLLER_REPLACEMENT === '1';
const nativeDockerTest = replaceController
  ? 'U6 managed Setup continues across a same-Machine Controller installation replacement'
  : cancelLateEnrollment
  ? 'J2 native Docker guest refuses registration after cancellation and confirms approved Delete'
  : removeEnrolledGuest
    ? 'ADS.F1 removing an enrolled Docker child keeps its paired parent signed in'
    : 'J2 native Docker guest wakes for UI and CLI Send and processes each input once';
it(nativeDockerTest, async () => {
  // Source-server preparation supplies the canonical guest CLI archive.
  // Immutable multi-platform index; DockerLibrary revision d0ecd4b7313e9bc6b00d9a4fe62ad5787bc197ae.
  const image = process.env.HAPPIER_TEST_SANDBOX_IMAGE?.trim()
    || 'docker.io/library/buildpack-deps@sha256:5bac6b3020afcf0358de87990605d5dc4c3f060629381912266b9b9278375af3';
  const [{ startTeamSetupFFixture }, { startDatabaseWorkbenchPostgres },
    { connectUiPersonActionClient }, { runManagedMachineJourney }, { waitFor }] = await Promise.all([
    import('../../src/testkit/teamSetupF'), import('../../src/testkit/process/databaseWorkbenchPostgres'),
    import('@happier-tests/ui-action-client'), import('../../src/scenarios/managedMachines.scenario'), import('../../src/testkit/timing'),
  ]);
  const run = createRunDirs({ runLabel: 'managed-native-wake-journey' });
  const testDir = run.testDir('docker-enrolled-both-send-delete');
  const vendorPath = join(testDir, 'sandbox-claude');
  execFileSync('cc', [resolve(repoRootDir(), 'packages/tests/fixtures/machines/sandbox-claude.c'), '-o', vendorPath]);
  const vendorBytes = (await readFile(vendorPath)).toString('base64');
  // Advertise the real host interface reachable through Docker's ordinary
  // default bridge. A PostgreSQL Home is not a personal SQLite Home and does
  // not publish a same-host identity or choose host networking for this guest.
  const guestHomeHost = execFileSync('docker', ['network', 'inspect', 'bridge',
    '--format', '{{(index .IPAM.Config 0).Gateway}}'], { encoding: 'utf8' }).trim();
  assert.ok(guestHomeHost, 'The selected Docker bridge must expose its actual host gateway');
  const database = process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL ? undefined
    : await startDatabaseWorkbenchPostgres({ preloadStatistics: false });
  let fixture: Awaited<ReturnType<typeof startTeamSetupFFixture>> | undefined;
  let ui: Awaited<ReturnType<typeof connectUiPersonActionClient>> | undefined;
  let boundId: string | undefined;
  let guestRegistrationStarted = false;
  let lateRegistrationStatus: number | undefined;
  let cancelBoundGuest: ((managedId: string) => Promise<void>) | undefined;
  const reportPath = '/v1/machines/managed/controller/report';
  const registrationPath = '/v1/machines';
  // U6: hold one admitted Setup Apply's Home authorization response across the Controller replacement.
  const applyAuthorizationPath = bindExternalActionExecutionAuthorizationHttpPathV1(MACHINE_SETUP_APPLY_ACTION_ID_V1);
  let heldMint: PromiseWithResolvers<void> | undefined;
  let heldMintStatus: number | null | undefined;
  const nativeContainers = (managedId: string) => execFileSync('docker', ['ps', '--all', '--quiet',
    '--filter', `label=happier.managed-machine=${managedId}`], { encoding: 'utf8' }).trim().split('\n').filter(Boolean);
  try {
    fixture = await startTeamSetupFFixture({ testDir, dbProvider: 'postgres', guestReachableHome: { host: guestHomeHost }, serverEnv: {
      DATABASE_URL: database?.homeDatabaseUrl ?? process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL,
      HAPPIER_DEV_GUEST_CLI_EXPORT: '1',
      ...(cancelLateEnrollment ? { HAPPIER_HOME_IROH_MODE: 'disabled' } : {}),
    }, ...(cancelLateEnrollment ? {
      captureRequestBody: request => request.path === reportPath,
      async beforeHttpRequest(request) {
        if (!boundId || guestRegistrationStarted || request.method !== 'POST' || request.path !== registrationPath) return;
        if (!cancelBoundGuest) throw new Error('Missing the real person’s cancel Action');
        guestRegistrationStarted = true;
        await cancelBoundGuest(boundId);
      },
      beforeForwardResponse(request) {
        if (!boundId && request.path === reportPath && request.statusCode === 200) {
          const report = ManagedControllerReportV1Schema.parse((JSON.parse(request.body?.text ?? 'null') as { body?: unknown } | null)?.body);
          if (report.result.kind === 'bound') boundId = report.managedId;
        }
        if (guestRegistrationStarted && request.method === 'POST' && request.path === registrationPath && request.statusCode !== null) {
          lateRegistrationStatus ??= request.statusCode;
        }
      },
    } : replaceController ? {
      async beforeForwardResponse(request) {
        if (!heldMint || heldMintStatus !== undefined || request.method !== 'POST' || request.path !== applyAuthorizationPath) return;
        heldMintStatus = request.statusCode;
        await heldMint.promise;
      },
    } : {}) });
    const account = await fixture.createAccount('native-wake-owner');
    assert.equal((await fixture.claimHomeOwner(account)).result.status, 'claimed');
    assert.ok(fixture.guestHomeCaCertificatePath, 'The native guest needs the real fixture Home public CA');
    const homeCaBytes = (await readFile(fixture.guestHomeCaCertificatePath)).toString('base64');
    // The reviewed setup supplies the native Node payload's libatomic prerequisite,
    // public OS trust and the third-party Agent fixture before real enrollment.
    const selectors = { runtime: 'docker', configuration: { kind: 'image', image,
      setupScript: `apt-get update && apt-get install -y --no-install-recommends libatomic1 && printf '%s' '${homeCaBytes}' | base64 -d > /usr/local/share/ca-certificates/happier-fixture.crt && update-ca-certificates && printf '%s' '${vendorBytes}' | base64 -d > /usr/local/bin/journey-claude && chmod 0755 /usr/local/bin/journey-claude` } };
    const controller = await fixture.enrollDaemon(account);
    ui = await connectUiPersonActionClient({ serverUrl: fixture.server.baseUrl, accountSecret: account.auth.accountSigningSeed });
    const homeId = fixture.serverId;
    const home = fixture;
    cancelBoundGuest = async managedId => {
      const target = { homeId, managedId };
      const read = await account.execute('machines.managed.get', target);
      if (!read.ok) throw new Error(`Could not read the bound guest (${read.errorCode})`);
      const bound = unwrapManagedMachineReadV1(ManagedGetOutputV1Schema.parse(read.result));
      assert.equal(bound.allocation, 'bound');
      assert.equal(bound.enrolledMachineId, undefined);
      assert.equal(nativeContainers(managedId).length, 1, 'Cancellation must target a real Docker resource');
      const canceled = await account.executeAsPerson('machines.managed.cancel', {
        ...target, expectedIntentRevision: bound.intentRevision,
      }, { presentUserConfirmation: { actionId: 'machines.managed.cancel' } });
      if (!canceled.ok) throw new Error(`Could not cancel the bound guest (${canceled.errorCode})`);
      assert.equal(ManagedCancelOutputV1Schema.parse(canceled.result).machine.creationState, 'canceled');
    };
    const rawJourneyTimeoutMs = Number(process.env.HAPPIER_E2E_MANAGED_JOURNEY_TIMEOUT_MS);
    const dockerJourneyTimeoutMs = Number.isSafeInteger(rawJourneyTimeoutMs) && rawJourneyTimeoutMs > 0 ? rawJourneyTimeoutMs : 180_000;
    const emit = (step: string, facts: Record<string, unknown> = {}) => console.info(`U6_MANAGED_CTRL ${JSON.stringify({ step, ...facts })}`);
    const fromCli = (actionId: string, actionInput: unknown) => runCliJson({
      testDir, cliHomeDir: controller.homeDir, serverUrl: home.actionServerApiUrl, webappUrl: home.server.baseUrl,
      env: { ...process.env, NODE_OPTIONS: home.sourceOptions, NODE_EXTRA_CA_CERTS: home.guestHomeCaCertificatePath },
      label: `controller-cli-${actionId}`, launchOptions: { preferSourceEntrypoint: true, skipSharedDepsBuild: true },
      acceptedExitCodes: [1],
      args: ['actions', 'invoke', actionId, '--input-json', JSON.stringify(actionInput), '--yes', '--json'],
    });
    // Same Machine ID, new Controller installation: the existing native lifecycle regenerates a missing local identity.
    const continueAcrossControllerReplacement = async (guestMachineId: string) => {
      const target = { homeId, machineId: guestMachineId };
      const execute = (actionId: ActionId, input: unknown) => ui!.executeConfirmed(actionId, input, {
        surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, serverId: ui!.serverId,
        serverIdentityId: homeId, actionRequestId: randomUUID(), externalActionTarget: { kind: 'machine', machineId: guestMachineId },
      });
      const accepted = async (actionId: ActionId, input: unknown) => {
        const result = await execute(actionId, input);
        assert.equal(result.ok, true, `${actionId}: ${JSON.stringify(result)}`);
        if (!result.ok) throw new Error(`${actionId} refused (${result.errorCode})`);
        return result.result;
      };
      const homeInventory = async () => {
        const response = await fetch(new URL('/v1/machines', home.server.baseUrl), { headers: {
          ...buildAccountStoredContentCompatibilityHttpHeadersV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION),
          Authorization: `Bearer ${account.auth.token}` } });
        assert.equal(response.status, 200);
        const rows = await response.json() as Array<{ id: string; installationId?: string | null }>;
        const installation = (id: string) => rows.find(row => row.id === id)?.installationId ?? undefined;
        return { controller: installation(controller.target.machineId), guest: installation(guestMachineId) };
      };
      const ledger = '/workspace/pq-u6-setup-effects';
      const marker = '/workspace/pq-u6-resume';
      const managed = ManagedListOutputV1Schema.parse(await accepted('machines.managed.list', { homeId })).machines
        .map(unwrapManagedMachineReadV1).find(row => row.enrolledMachineId === guestMachineId);
      assert.ok(managed && managed.allocation === 'bound', 'The Setup target is the enrolled managed guest');
      const containers = nativeContainers(managed.id);
      assert.equal(containers.length, 1);
      const [container] = containers;
      assert.ok(container);
      const guest = (command: string, user?: string) => execFileSync('docker', ['exec', ...(user ? ['--user', user] : []), container, 'sh', '-c', command], { encoding: 'utf8' });
      const interruptedScripts = [`printf 'first\\n' >> '${ledger}'`,
        `test -f '${marker}' || exit 23\nprintf 'second\\n' >> '${ledger}'`, `printf 'last\\n' >> '${ledger}'`];
      const planApply = async (bodies: readonly string[]) => {
        const plan = MachineSetupPlanResultV1Schema.parse(await accepted(MACHINE_SETUP_PLAN_ACTION_ID_V1, {
          ...target, mode: 'effects', sources: [{ kind: 'direct', setup: { scripts: bodies.map(body => ({ body, affects: 'none' })) } }],
        }));
        return { ...target, targets: [machineSetupApplyTargetFromPlanV1(target, plan)] };
      };
      const settled = async (operationId: string) => {
        const read = ActionOperationGetV1ResponseSchema.parse(await accepted('action.operations.get', {
          serverId: ui!.serverId, machineId: guestMachineId, operationId, waitForTerminal: true }));
        assert.equal(read.kind, 'found');
        if (read.kind !== 'found') throw new Error('Setup operation missing');
        return read.operation;
      };

      const interrupted = MachineSetupApplyResultV1Schema.parse(await accepted(MACHINE_SETUP_APPLY_ACTION_ID_V1, await planApply(interruptedScripts)));
      const failed = await settled(interrupted.operationId);
      assert.equal(failed.state, 'failed', JSON.stringify(failed.error));
      assert.equal(failed.error?.errorCode, 'machine_setup_setup_failed');
      assert.equal(guest(`cat '${ledger}'`), 'first\n');
      const before = await homeInventory();
      assert.ok(before.controller && before.guest);
      emit('interrupted managed Setup stopped after its first effect', { guestMachineId, operationId: interrupted.operationId, ...before });

      // The person's Retry re-plans the run's own sources. Admit it on Home, then hold that admitted
      // authorization while the Controller is replaced; it must continue without a second approval.
      // (A different direct Apply in between would replace the Machine's direct setup and its pending facts.)
      guest(`: > '${marker}'`);
      const admittedInput = await planApply(interruptedScripts);
      const mint = Promise.withResolvers<void>();
      heldMint = mint;
      const admittedApply = execute(MACHINE_SETUP_APPLY_ACTION_ID_V1, admittedInput);
      void admittedApply.catch(() => {});
      let after: Awaited<ReturnType<typeof homeInventory>>;
      try {
        await waitFor(() => heldMintStatus !== undefined, { timeoutMs: dockerJourneyTimeoutMs, context: 'admitted Apply reaches Home authorization' });
        assert.equal(heldMintStatus, 200);
        const identity = join(controller.homeDir, 'installation-identity.json');
        await rename(identity, join(controller.homeDir, 'held-pq-u6-controller-installation.json'));
        await controller.restart();
        after = await homeInventory();
        assert.ok(after.controller && after.controller !== before.controller, 'Home accepted a new Controller installation');
        await waitFor(() => ui!.isMachineControlReady(guestMachineId), { timeoutMs: dockerJourneyTimeoutMs, context: 'guest control after Controller replacement' });
        emit('Controller replaced on the same Machine', { controllerMachineId: controller.target.machineId,
          originalInstallation: before.controller, replacementInstallation: after.controller, guestInstallation: after.guest });
        const managedRead = unwrapManagedMachineReadV1(ManagedGetOutputV1Schema.parse(await accepted('machines.managed.get', {
          homeId, managedId: managed.id })));
        emit('managed row after replacement', { controller: managedRead.controller, enrolledMachineId: managedRead.enrolledMachineId,
          allocation: managedRead.allocation });
        assert.deepEqual(managedRead.controller, { machineId: controller.target.machineId, installationId: after.controller },
          'The managed guest stays on the same Controller Machine under its replacement installation');
      } finally {
        mint.resolve();
        heldMint = undefined;
      }
      const resumed = await admittedApply;
      emit('already-admitted Apply after Controller replacement', resumed.ok ? { ok: true } : { ok: false, errorCode: resumed.errorCode });
      assert.equal(resumed.ok, true, JSON.stringify(resumed));
      if (!resumed.ok) throw new Error('admitted Apply refused');
      const admittedOperation = await settled(MachineSetupApplyResultV1Schema.parse(resumed.result).operationId);
      assert.equal(admittedOperation.state, 'succeeded', JSON.stringify(admittedOperation.error));
      assert.equal(guest(`cat '${ledger}'`), 'first\nsecond\nlast\n');
      emit('interrupted Setup continued on the replacement Controller without repeating its first effect', { operationId: admittedOperation.operationId });

      const fresh = MachineSetupApplyResultV1Schema.parse(await accepted(MACHINE_SETUP_APPLY_ACTION_ID_V1,
        await planApply([`printf 'fresh\\n' >> '${ledger}.fresh'`])));
      const freshOperation = await settled(fresh.operationId);
      assert.equal(freshOperation.state, 'succeeded', JSON.stringify(freshOperation.error));
      assert.equal(guest(`cat '${ledger}.fresh'`), 'fresh\n');
      emit('new approved Apply ran on the replacement Controller', { operationId: fresh.operationId });

      // A different client path: the replaced Controller's own CLI reads the same Machine and outcomes.
      const listed = await fromCli(MACHINE_LIST_ACTION_ID_V1, { serverId: homeId });
      assert.equal(listed.ok, true, JSON.stringify(listed));
      assert.ok(JSON.stringify(listed.data).includes(guestMachineId), 'CLI lists the same guest Machine');
      const outcomes: Record<string, unknown> = {};
      for (const [name, operationId] of [['interrupted', interrupted.operationId], ['continued', admittedOperation.operationId],
        ['fresh', fresh.operationId]] as const) {
        const read = await fromCli('action.operations.get', { serverId: homeId, machineId: guestMachineId, operationId });
        assert.equal(read.ok, true, JSON.stringify(read));
        const text = JSON.stringify(read.data);
        outcomes[name] = /"state":"(\w+)"/u.exec(text)?.[1];
      }
      assert.deepEqual(outcomes, { interrupted: 'failed', continued: 'succeeded', fresh: 'succeeded' });
      const final = await homeInventory();
      assert.deepEqual(final, after!);
      emit('CLI readback matches the App path', { guestMachineId, guestInstallation: final.guest, controllerInstallation: final.controller, outcomes });

      // Negative control: an Apply admitted for the guest's installation is refused once the guest itself has a new installation.
      const staleInput = await planApply([`printf 'stale\\n' >> '${ledger}.stale'`]);
      heldMintStatus = undefined;
      const staleMint = Promise.withResolvers<void>();
      heldMint = staleMint;
      const staleApply = execute(MACHINE_SETUP_APPLY_ACTION_ID_V1, staleInput);
      void staleApply.catch(() => {});
      try {
        await waitFor(() => heldMintStatus !== undefined, { timeoutMs: dockerJourneyTimeoutMs, context: 'stale Apply reaches Home authorization' });
        assert.equal(heldMintStatus, 200);
        // The guest-process daemon is `daemon start-sync`; restart that exact process without its local installation identity.
        const daemonPid = guest(`for p in /proc/[0-9]*; do if tr '\\0' '\\n' < "$p/cmdline" 2>/dev/null | grep -qx start-sync; then echo "\${p#/proc/}"; fi; done`).trim().split('\n')[0];
        assert.match(daemonPid ?? '', /^\d+$/u, 'guest daemon process');
        const daemonUser = guest(`stat -c %u /proc/${daemonPid}`).trim();
        guest(`set -eu; pid=${daemonPid}; cp /proc/$pid/environ /tmp/pq-u6-env; cp /proc/$pid/cmdline /tmp/pq-u6-cmd
          readlink /proc/$pid/cwd > /tmp/pq-u6-cwd
          home_dir=$(tr '\\0' '\\n' < /tmp/pq-u6-env | sed -n 's/^HAPPIER_HOME_DIR=//p')
          if [ -z "$home_dir" ]; then home_dir="$(tr '\\0' '\\n' < /tmp/pq-u6-env | sed -n 's/^HOME=//p')/.happier"; fi
          test -f "$home_dir/installation-identity.json"
          kill -TERM "$pid"; while kill -0 "$pid" 2>/dev/null; do sleep 0.2; done
          mv "$home_dir/installation-identity.json" "$home_dir/held-pq-u6-guest-installation.json"
          cat /tmp/pq-u6-env /tmp/pq-u6-cmd > /tmp/pq-u6-launch`, daemonUser);
        guest(`cd "$(cat /tmp/pq-u6-cwd)"; setsid xargs -0 -a /tmp/pq-u6-launch env -i > /tmp/pq-u6-daemon.log 2>&1 < /dev/null &`, daemonUser);
        let replaced: Awaited<ReturnType<typeof homeInventory>> | undefined;
        await waitFor(async () => {
          replaced = await homeInventory();
          return !!replaced.guest && replaced.guest !== final.guest && ui!.isMachineControlReady(guestMachineId);
        }, { timeoutMs: dockerJourneyTimeoutMs, context: 'guest registers a new installation on the same Machine' });
        emit('guest installation replaced on the same Machine', { guestMachineId, originalInstallation: final.guest, replacementInstallation: replaced?.guest });
      } finally {
        staleMint.resolve();
        heldMint = undefined;
      }
      const stale = await staleApply;
      emit('Apply admitted for the replaced guest installation', stale.ok ? { ok: true } : { ok: false, errorCode: stale.errorCode });
      assert.equal(stale.ok, false, 'An authorization bound to the replaced guest installation must not run');
      assert.equal(guest(`test -e '${ledger}.stale' && echo present || echo absent`).trim(), 'absent');
    };
    const result = await runManagedMachineJourney({ fixture, account, controller, ui, testDir,
      provider: { pluginId: 'happier.devcontainer', localId: 'devcontainer' }, selectors, selection: {},
      agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
      guestDirectory: '/workspace', enrollmentIdentity: { kind: 'guestProcess', role: 'sandbox' },
      deadlineAt: Date.now() + dockerJourneyTimeoutMs,
      requireSshTrust: false, sessionEnvironment: { HAPPIER_CLAUDE_PATH: '/usr/local/bin/journey-claude' },
      ...(cancelLateEnrollment ? { async assertLateEnrollmentRefused() {
        await waitFor(() => lateRegistrationStatus !== undefined, { context: 'late native Machine registration response' });
        assert.equal(lateRegistrationStatus, 409);
      } } : removeEnrolledGuest ? { async removeEnrolledGuest(guestMachineId: string) {
        assert.notEqual(guestMachineId, controller.target.machineId);
        const invokeFromParent = (actionId: string, actionInput: unknown) => runCliJson({
          testDir, cliHomeDir: controller.homeDir, serverUrl: home.actionServerApiUrl, webappUrl: home.server.baseUrl,
          env: { ...process.env, NODE_OPTIONS: home.sourceOptions, NODE_EXTRA_CA_CERTS: home.guestHomeCaCertificatePath },
          label: `paired-parent-${actionId}`, launchOptions: { preferSourceEntrypoint: true, skipSharedDepsBuild: true },
          acceptedExitCodes: [1],
          args: ['actions', 'invoke', actionId, '--input-json', JSON.stringify(actionInput), '--yes', '--json'],
        });
        const removed = await invokeFromParent(MACHINE_REMOVE_ACTION_ID_V1, { serverId: homeId, machineId: guestMachineId });
        assert.equal(removed.ok, true, `Remove child: ${JSON.stringify(removed)}`);
        const parent = await invokeFromParent(MACHINE_LIST_ACTION_ID_V1, { serverId: homeId });
        assert.equal(parent.ok, true, `Parent CLI stays signed in: ${JSON.stringify(parent)}`);
      } } : replaceController ? { removeEnrolledGuest: continueAcrossControllerReplacement } : {}) });
    if (cancelLateEnrollment) {
      assert.ok(result.managedId);
      assert.deepEqual(nativeContainers(result.managedId), [], 'Approved Delete must also leave the native resource absent');
    }
  } finally {
    try { await ui?.close(); } finally {
      try { await fixture?.stop(); } finally { await database?.stop(); }
    }
  }
});

// Opt in only on the selected Lima controller after obtaining the native allocation slot.
it.skipIf(process.env.HAPPIER_E2E_MANAGED_LIMA !== '1')('MR-R6 native Lima guest enrolls, runs an Agent and retains its identity across power and Send', async () => {
  const [{ startTeamSetupFFixture }, { startDatabaseWorkbenchPostgres },
    { connectUiPersonActionClient }, { runManagedMachineJourney }, { LimaResourceSchema }] = await Promise.all([
    import('../../src/testkit/teamSetupF'), import('../../src/testkit/process/databaseWorkbenchPostgres'),
    import('@happier-tests/ui-action-client'), import('../../src/scenarios/managedMachines.scenario'),
    import('../../../plugins/machine-lima/src/machine/schemas'),
  ]);
  const testDir = createRunDirs({ runLabel: 'managed-lima-journey' }).testDir('native-lima-agent-power-delete');
  const store = join(testDir, 'lima-store');
  await mkdir(store, { recursive: true });
  const vendorPath = join(testDir, 'sandbox-claude');
  execFileSync('cc', [resolve(repoRootDir(), 'packages/tests/fixtures/machines/sandbox-claude.c'), '-o', vendorPath]);
  const vendorBytes = await readFile(vendorPath);
  const database = await startDatabaseWorkbenchPostgres({ preloadStatistics: false });
  let fixture: Awaited<ReturnType<typeof startTeamSetupFFixture>> | undefined;
  let ui: Awaited<ReturnType<typeof connectUiPersonActionClient>> | undefined;
  let trustedManagedId: string | undefined;
  try {
    fixture = await startTeamSetupFFixture({ testDir, dbProvider: 'postgres', guestReachableHome: true,
      serverEnv: { DATABASE_URL: database.homeDatabaseUrl, HAPPIER_DEV_GUEST_CLI_EXPORT: '1',
        HAPPIER_HOME_IROH_MODE: 'disabled' },
      captureRequestBody: request => request.path === '/v1/machines/managed/controller/report',
      async beforeForwardResponse(request) {
        if (request.path !== '/v1/machines/managed/controller/report' || request.statusCode !== 200) return;
        const report = ManagedControllerReportV1Schema.parse((JSON.parse(request.body?.text ?? 'null') as { body?: unknown } | null)?.body);
        if (report.result.kind !== 'bound' || report.managedId === trustedManagedId) return;
        assert.ok(fixture?.guestHomeCaCertificatePath, 'The native guest needs the fixture Home public CA');
        // E2EE reports keep native values sealed. Open the committed resource
        // through its actual Account before configuring this OS trust fixture.
        const read = await account.execute('machines.managed.get', { homeId: fixture.serverId, managedId: report.managedId });
        assert.equal(read.ok, true, JSON.stringify(read));
        if (!read.ok) throw new Error('Bound Lima resource unavailable to its actual custodian');
        const machine = unwrapManagedMachineReadV1(ManagedGetOutputV1Schema.parse(read.result));
        assert.ok(machine.resource);
        const resource = LimaResourceSchema.parse(machine.resource.value);
        execFileSync('limactl', ['shell', '--workdir=/', resource.instance, '--', 'sudo', '-n', '--', 'sh', '-c',
          'umask 022; cat > /usr/local/share/ca-certificates/happier-fixture.crt && update-ca-certificates'],
        { env: { ...process.env, LIMA_HOME: resource.store }, input: await readFile(fixture.guestHomeCaCertificatePath) });
        trustedManagedId = report.managedId;
      },
    });
    const account = await fixture.createAccount('native-lima-owner');
    assert.equal((await fixture.claimHomeOwner(account)).result.status, 'claimed');
    const controller = await fixture.enrollDaemon(account);
    // A fresh controller has no managed Lima and checking never installs it.
    // The person approves the provider's own repair Action in the Inbox, as the picker offers.
    const installed = await account.executeReviewed('action.invoke',
      { action: { pluginId: 'happier.machine.lima', localId: 'install' }, input: {} },
      { externalActionTarget: { kind: 'machine', machineId: controller.target.machineId },
        presentUserConfirmation: { actionId: 'action.invoke' } });
    assert.equal(installed.ok, true, JSON.stringify(installed));
    ui = await connectUiPersonActionClient({ serverUrl: fixture.server.baseUrl, accountSecret: account.auth.accountSigningSeed });
    await runManagedMachineJourney({ fixture, account, controller, ui, testDir,
      provider: { pluginId: 'happier.machine.lima', localId: 'lima' },
      // Native Lima defaults from nl1 info: x86_64/qemu, 4 CPUs, 4GiB RAM,
      // 100GiB sparse disk. Options resolves the template before acquisition.
      selectors: { store, image: 'template:ubuntu-24.04', arch: 'x86_64', vmType: 'qemu',
        cpus: 4, memoryGiB: 4, diskGiB: 100, mounts: [] }, selection: { size: '4/4/100' },
      agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
      guestDirectory: '/tmp', enrollmentIdentity: { kind: 'existingUser', role: 'personal' }, requireSshTrust: false,
      sessionEnvironment: { HAPPIER_CLAUDE_PATH: '/tmp/journey-claude' },
      async installAgentFixture(machine) {
        assert.ok(machine.resource, 'Real enrollment must retain its native Lima resource');
        const resource = LimaResourceSchema.parse(machine.resource.value);
        // Only the third-party Agent is a fixture. Allocation, bootstrap,
        // enrollment, separate daemon, power, Home and Session remain real.
        execFileSync('limactl', ['shell', '--workdir=/', resource.instance, '--', 'sh', '-c',
          'umask 022; cat > /tmp/journey-claude && chmod 0755 /tmp/journey-claude'],
        { env: { ...process.env, LIMA_HOME: resource.store }, input: vendorBytes });
      },
    });
  } finally {
    try { await ui?.close(); } finally {
      try { await fixture?.stop(); } finally { await database.stop(); }
    }
  }
});
