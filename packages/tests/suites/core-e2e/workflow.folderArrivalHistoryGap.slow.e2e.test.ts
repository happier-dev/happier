import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { z } from 'zod';
import { WorkflowEventsListOutputV1Schema } from '@happier-dev/protocol/actions/specs/workflowEvents';
import { PluginEventAutomationSetupResultV1Schema } from '@happier-dev/protocol/automations/automationEventSetupResultV1';
import { AutomationEventActionHttpPathsV1, AutomationEventAdmitHttpResultV1Schema } from '@happier-dev/protocol/automations/event';
import { FOLDER_FILE_ARRIVED_EVENT_REF_V1 } from '@happier-dev/protocol/plugins/events/machineServiceObservationV1';
import { WorkflowTriggerListResultV1Schema, WorkflowTriggerWriteResultV1Schema } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import { WorkflowRunListResultV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { readStoredMachineRegistration, resolveMachineRegistrationPath, resolveRegisteredMachineId } from '@happier-dev/cli-common/firstPartyRuntime/cliMachineRegistration';
import { resolvePluginDaemonStorageFilePath } from '@happier-dev/cli-common/agents/runtimeResolution';
import { resolveCliHomeStoragePaths } from '../../../../apps/cli/src/configuration/homeStoragePaths';
import { resolvePluginStorePathLayout } from '../../../../apps/cli/src/plugins/store/pathLayout';
import { readAccountIdFromToken } from '../../../../apps/cli/src/cloud/decodeJwtPayload';
import { startProjectDaemonFixture, type ProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { replaceTestDaemonWithoutStoppingSessions, type StartedDaemon } from '../../src/testkit/daemon/daemon';
import { createServerLightDatabaseClient } from '../../src/testkit/process/serverLightDatabase';
import { createRunDirs } from '../../src/testkit/runDir';
import { waitFor } from '../../src/testkit/timing';

const run = createRunDirs({ runLabel: 'folder-offline-history-gap' });
const features = { HAPPIER_FEATURE_WORKFLOWS__ENABLED: '1', HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1' };
const statusPath = AutomationEventActionHttpPathsV1['automation.event.source.status.report'];
const admissionPath = AutomationEventActionHttpPathsV1['automation.event.admit'];
let fixture: ProjectDaemonFixture | undefined;
let replacement: StartedDaemon | undefined;
let ordinal = 0;
beforeEach(async () => {
  ordinal++;
  fixture = await startProjectDaemonFixture({ testDir: run.testDir(`home-${ordinal}`), dbProvider: 'sqlite',
    serverEnv: features, advertiseRequestObservationEndpoint: true,
    requestObservation: {
      captureRequestBody: request => request.path === statusPath,
      captureResponseBody: request => request.path === admissionPath,
    } });
});
afterEach(async () => {
  try { await replacement?.stop(); } finally { replacement = undefined; await fixture?.stop(); fixture = undefined; }
});

// Real catalog/setup/authored trigger/native observer → HTTP source status transaction → persisted History reader.
it.each([1, 2])('retains one dated Home History gap per restart, with %i offline files or an unchanged folder', async missed => {
  if (!fixture?.requestProxy) throw new Error('Expected the composed Home and observing ingress');
  const home = fixture;
  const proxy = fixture.requestProxy;
  const owner = await home.createAccount(`gap-owner-${ordinal}`);
  const machine = await home.enrollDaemon(owner, { env: features });
  const accountId = readAccountIdFromToken(owner.credentials.token);
  if (!accountId || !home.server.databaseUrl) throw new Error('Expected the enrolled Account and fixture database');
  const database = await createServerLightDatabaseClient('sqlite', home.server.databaseUrl);
  const requestedDirectory = join(machine.workspaceDir, 'inbox');
  await mkdir(requestedDirectory);
  const directory = await realpath(requestedDirectory);
  await writeFile(join(directory, "pre-watch.txt"), "already present before watch setup");
  const rows = async (sql: string, ...values: unknown[]) =>
    z.array(z.record(z.string(), z.unknown())).parse(await database.$queryRawUnsafe(sql, ...values));
  const readMachineId = async () => {
    const { serversDir } = resolveCliHomeStoragePaths(machine.homeDir);
    const registration = await readStoredMachineRegistration(resolveMachineRegistrationPath(serversDir, machine.cliServerId));
    if (!registration) throw new Error('Expected persisted Machine registration');
    return resolveRegisteredMachineId(registration, accountId);
  };
  try {
    expect(await readMachineId()).toBe(machine.target.machineId);
    const installationBefore = await readFile(join(machine.homeDir, 'installation-identity.json'), 'utf8');
    const catalogResult = await owner.execute('workflow.events.list', machine.target);
    if (!catalogResult.ok) throw new Error(JSON.stringify(catalogResult));
    const selected = WorkflowEventsListOutputV1Schema.parse(catalogResult.result).events.find(row =>
      row.event.identity.pluginId === FOLDER_FILE_ARRIVED_EVENT_REF_V1.pluginId
      && row.event.identity.localId === FOLDER_FILE_ARRIVED_EVENT_REF_V1.localId);
    if (!selected?.observationBinding) throw new Error('Folder Watch was not offered by the real Machine catalog');
    const { execute } = await owner.actionsFromEnrolledCli(machine);
    const setup = await execute('action.invoke', { action: selected.setupAction.identity,
      expectedContributorOccurrenceId: selected.setupAction.occurrenceId,
      input: { v: 1, machineId: machine.target.machineId, directoryPath: directory } },
    { externalActionTarget: { kind: 'machine', machineId: machine.target.machineId,
      project: { machineId: machine.target.machineId, directory: machine.workspaceDir } },
    presentUserConfirmation: { actionId: 'action.invoke' } });
    if (!setup.ok) throw new Error(JSON.stringify(setup));
    const source = PluginEventAutomationSetupResultV1Schema.parse(setup.result);
    const linked = await owner.executeReviewed('workflow.trigger.add', {
      observationOnly: { kind: 'observationOnly' },
      trigger: { kind: 'pluginEvent', enabled: true, eventRef: selected.event.identity,
        sourceInstanceId: source.sourceInstanceId, sourceContractVersion: source.sourceContractVersion,
        sourceConfig: source.sourceConfig, displayLabel: source.displayLabel,
        observationTransport: { kind: 'checkpointedPull', watcherMaterializationRef: selected.observationBinding.materializationRef },
        filter: null, maximumObservationAgeMs: null },
    });
    if (!linked.ok) throw new Error(JSON.stringify(linked));
    const saved = WorkflowTriggerWriteResultV1Schema.parse(linked.result);
    if (!saved.triggerId) throw new Error('Expected a real persisted observation-only trigger');
    const readSource = async () => {
      const result = await owner.execute('workflow.trigger.list', { automationId: saved.set.automationId, triggerId: saved.triggerId });
      if (!result.ok) throw new Error(JSON.stringify(result));
      const trigger = WorkflowTriggerListResultV1Schema.parse(result.result).sets.flatMap(set => set.triggers)
        .find(trigger => trigger.id === saved.triggerId);
      return trigger?.kind === 'pluginEvent' ? trigger.sourceStatus : null;
    };
    const observedEventReceipts = () => proxy.entries().flatMap(request => {
      const body = request.responseBody;
      if (request.path !== admissionPath || request.statusCode !== 200 || !body?.complete || body.truncated) return [];
      return AutomationEventAdmitHttpResultV1Schema.parse(JSON.parse(body.text)).results.filter(result => result.kind === 'observed');
    });
    const assertZeroRuns = async () => expect(await rows('SELECT "id" FROM "AutomationRun" WHERE "accountId" = ?', accountId)).toEqual([]);
    const checkpointFile = resolvePluginDaemonStorageFilePath(resolvePluginStorePathLayout(machine.homeDir).storageDir, selected.event.identity.pluginId);
    const checkpoint = async () => {
      const raw = await readFile(checkpointFile, 'utf8').catch((error: NodeJS.ErrnoException) => { if (error.code === 'ENOENT') return null; throw error; });
      if (raw === null) return null;
      const { values } = z.object({ values: z.record(z.string(), z.unknown()) }).passthrough().parse(JSON.parse(raw));
      return Object.entries(values).filter(([key]) => key.startsWith('folder-arrival:v1:')).map(([, value]) => z.object({
        directoryPath: z.string(), files: z.record(z.string(), z.unknown()), lastObservedAt: z.number() }).passthrough().parse(value))
        .find(value => value.directoryPath === directory) ?? null;
    };

    const history = async () => {
      const result = await owner.execute('workflow.run.list', { automationId: saved.set.automationId,
        triggerId: saved.triggerId, includeTriggerDispositions: true });
      if (!result.ok) throw new Error(JSON.stringify(result));
      return (WorkflowRunListResultV1Schema.parse(result.result).triggerDispositions ?? [])
        .filter(row => row.reasonCode === 'observation_gap');
    };
    const storedGaps = () => rows('SELECT "id", "observedAt", "disposition", "reasonCode", "runId" FROM "AutomationTriggerDisposition" WHERE "triggerId" = ? AND "reasonCode" = ?', saved.triggerId!, 'observation_gap');
    const restart = async (label: string, downtime: () => Promise<void>) => {
      const current = replacement ?? machine.daemon;
      replacement = await replaceTestDaemonWithoutStoppingSessions({ testDir: run.testDir(`${ordinal}-${label}`),
        happyHomeDir: machine.homeDir, originalDaemon: current, requireMachineControlReady: true,
        env: { ...process.env, ...features, NODE_OPTIONS: home.sourceOptions, HAPPIER_VARIANT: 'dev',
          HAPPIER_HOME_DIR: machine.homeDir, HAPPIER_SERVER_URL: home.actionServerApiUrl, HAPPIER_WEBAPP_URL: home.server.baseUrl,
          HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT: '1', HAPPIER_E2E_PROVIDER_SKIP_CLI_SHARED_DEPS_BUILD: '1' },
        afterOriginalDaemonExit: downtime });
      expect(await readMachineId()).toBe(machine.target.machineId);
      expect(await readFile(join(machine.homeDir, 'installation-identity.json'), 'utf8')).toBe(installationBefore);
    };
    await waitFor(async () => Boolean((await checkpoint())?.files['pre-watch.txt']) && (await readSource())?.state === 'observing',
      { context: 'Real setup and authored trigger persist the pre-watch native baseline' });
    expect(observedEventReceipts()).toEqual([]);
    expect(await history()).toEqual([]);
    expect(await storedGaps()).toEqual([]);
    await assertZeroRuns();
    const beforeGap = Date.now();
    const beforeRequest = Math.max(0, ...proxy.entries().map(request => request.id));
    await restart('missed-files', async () => {
      for (let i = 0; i < missed; i++) await writeFile(join(directory, `offline-${i}.txt`), 'no observer process exists');
    });
    await waitFor(async () => { const awaitedCheckpoint = await checkpoint(); return (await history()).length === 1 &&
      Array.from({ length: missed }, (_, i) => `offline-${i}.txt`).every(name =>
        Boolean(awaitedCheckpoint?.files[name])); },
      { context: 'Real restarted observer reports one HTTP gap and Home retains one dated History disposition' });
    const [gap] = await history();
    if (!gap) throw new Error('Expected the dated History disposition');
    expect(gap).toMatchObject({ disposition: 'source_unavailable', reasonCode: 'observation_gap' });
    expect(gap.observedAt).toBeGreaterThanOrEqual(beforeGap);
    expect(gap.observedAt).toBeLessThanOrEqual(Date.now());
    expect(await storedGaps()).toEqual([expect.objectContaining({ id: gap.id, disposition: 'source_unavailable', reasonCode: 'observation_gap', runId: null })]);
    expect(proxy.entries().some(request => request.id > beforeRequest && request.path === statusPath
      && request.statusCode === 200 && request.body?.complete && request.body.text.includes('observation_gap'))).toBe(true);
    expect(observedEventReceipts()).toEqual([]);
    await assertZeroRuns();
    await writeFile(join(directory, 'online.txt'), 'new arrival after the missed-files baseline');
    await waitFor(async () => observedEventReceipts().length === 1 && Boolean((await checkpoint())?.files['online.txt'])
      && (await readSource())?.state === 'observing', { context: 'Later real admission and ordinary observing status preserve the gap row' });
    expect(await history()).toEqual([gap]);
    const previousCheckpoint = await checkpoint();
    if (!previousCheckpoint) throw new Error('Expected the persisted post-arrival checkpoint');
    await restart('unchanged', async () => {});
    await waitFor(async () => ((await checkpoint())?.lastObservedAt ?? 0) > previousCheckpoint.lastObservedAt
      && (await readSource())?.state === 'observing', { context: 'An unchanged same-identity restart saves its baseline and returns to observing' });
    expect(await history()).toHaveLength(2);
    expect(await history()).toContainEqual(gap);
    expect(await storedGaps()).toHaveLength(2);
    expect(observedEventReceipts()).toHaveLength(1);
    await restart('next-gap', async () => { await writeFile(join(directory, 'next-offline.txt'), 'another distinct downtime'); });
    await waitFor(async () => (await history()).length === 3 && Boolean((await checkpoint())?.files['next-offline.txt']),
      { context: 'A later distinct downtime after observing adds one more dated gap without an Event' });
    expect(await history()).toContainEqual(gap);
    expect(await storedGaps()).toHaveLength(3);
    expect(observedEventReceipts()).toHaveLength(1);
    await assertZeroRuns();
  } finally { await database.$disconnect(); }
});
