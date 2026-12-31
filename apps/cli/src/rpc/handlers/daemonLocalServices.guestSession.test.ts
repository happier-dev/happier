import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { readMachineActionRpcResult } from '@happier-dev/protocol/actions/executor/actionFailureEnvelope';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { DaemonLocalServiceSessionProgramSummaryWatchResponseV1Schema } from '@happier-dev/protocol/local/services/inventory/v1';
import { LocalServiceActionResultV1Schema } from '@happier-dev/protocol/local/services/actions/v1';
import { createLocalServicesDaemonRuntime } from '@/daemon/local/services/runtime';
import { createLocalServicesDaemonRuntimeActionExecutor } from '@/daemon/local/services/actions/runtimeActionExecutor';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { readProcessCensus } from '@/processes/census/processCensus';
import { isPidAlive, readTestProcessPid, spawnInlineNodeTestProcess, waitForProcessExit } from '@/testkit/process/spawn';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { buildSessionCreationCorrespondence } from '@happier-dev/protocol/sessions/creation/sessionCreationCorrespondenceV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';
import { DaemonLocalServiceLauncherStartRequestV1Schema } from '@happier-dev/protocol/local/services/launcher/v1';
import { createTargetedActionRpcRequestV1 } from '@happier-dev/protocol/actions/actionRpcTransport';
import { ActionOperationSnapshotV1Schema } from '@happier-dev/protocol/actions/operations/v1';
import type { RpcHandlerContext } from '@/api/rpc/types';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { authorizeMachineRpcRequest } from '@/api/machine/machineRpcAuthorization';
import { createLocalServiceInventoryRoutes } from '@/daemon/local/services/inventory/routes';
import { createLocalServiceInventoryRegistry } from '@/daemon/local/services/inventory/registry';
import { createLocalServicePreviewRegistry } from '@/daemon/local/services/preview/registry';
import { createLocalServiceLauncherFeed } from '@/daemon/local/services/launch/feed';
import { createLocalServiceLauncherRoutes } from '@/daemon/local/services/launch/routes';
import { discoverLocalServiceRunTargets } from '@/daemon/local/services/launch/runTargets';
import { createRequesterSessionAccountContextCustody } from '@/daemon/sessionEncryption/requesterSessionAccountContextCustody';
import type { RequesterSessionRuntimeContext } from '@/daemon/sessionEncryption/requesterSessionCredentials';
import { readSessionWorkspacePaths } from '@/daemon/local/services/inventory/workspaces';
import { forgetStoppedScopedSession, removeSessionMarker, writeSessionMarker } from '@/daemon/sessionRegistry';
import { legacyPidSessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';
import type { TrackedSession } from '@/daemon/types';
import { createSessionNotificationContextFixture } from '@/testkit/backends/sessionFixtures';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { buildSessionMetadataEnvelopeFields } from '@/session/metadata/buildSessionMetadataEnvelopeCreateFields';
import { registerDaemonLocalServicesMachineRpcHandlers } from './daemonLocalServices';
import { findCompiledActionCliCommand, listCompiledActionCliCommands } from '@/cli/actions/compiledCommands';
import { runCompiledActionCliCommand } from '@/cli/actions/executeCommand';
import { captureStdoutJsonOutput } from '@/testkit/logger/captureOutput';
import { createRequesterHopFixture } from '@/testkit/auth/requesterHop';
import { createCliLocalServiceActionDeps } from '@/session/actions/cliActionDeps/localServices';
import type { ActionExecutorContext } from '@happier-dev/protocol';
import type { ProcessTreeTerminationInput, ProcessTreeTerminationResult } from '@/processes/terminate/terminateProcessTree';

const attribution = (accountId: string) => ({
  serverId: 'home-a',
  accountId,
  machineId: 'machine_1',
  installationId: 'installation_1',
});

/**
 * The Services ingress admission for a guest on another person's Machine (owner ruling 2026-11-23,
 * "A guest with Use on a shared Machine can start Services there"). Real: the RPC manager, the
 * Machine RPC authorizer, the Services registrations and Machine core's Session custody owner.
 * Replaced: Home's admission-currentness answer and the retained Session-birth resolver (the cold
 * custody store), which returns the context the daemon already holds for a tracked Session.
 */
describe("Services ingress admission of a guest's own Session", () => {
  const setup = (stopBackgroundProgramTree?: (input: ProcessTreeTerminationInput) => Promise<ProcessTreeTerminationResult>) => {
    const guestSession: TrackedSession = {
      trackingKey: legacyPidSessionTrackingKey(4101),
      pid: 4101,
      startedBy: 'daemon',
      happySessionId: 'guest-session',
      requesterWorkAttributionV1: attribution('guest'),
    };
    const releases: string[] = [];
    const sessionAccounts = createRequesterSessionAccountContextCustody({
      trackedSessions: new Map([[guestSession.trackingKey, guestSession]]),
      // The held context carries only the bootstrap facts this admission reads.
      resolveRequesterSessionRuntimeContext: async (sessionId, retained) =>
        sessionId === 'guest-session' && retained
          ? ({
              bootstrap: {
                attribution: retained,
                getBoundSessionId: () => sessionId,
                credentials: {
                  token: 'guest-session-bearer',
                  encryption: null,
                },
              },
            } as unknown as RequesterSessionRuntimeContext)
          : null,
      releaseRequesterSessionRuntimeContext: async (context) => {
        releases.push(context.bootstrap.attribution.accountId);
      },
      externalActionAccountId: 'custodian',
      serverId: 'home-a',
      machineId: 'machine_1',
      isRetired: () => false,
    });
    const rpc = new RpcHandlerManager({
      scopePrefix: 'machine_1',
      localMachineId: 'machine_1',
      encryptionMode: 'plain',
      logger: () => {},
      authorizeRequest: (request) =>
        authorizeMachineRpcRequest(request, {
          machineId: 'machine_1',
          resolveCustodianAccountId: async () => 'custodian',
          resolveInstallationId: () => 'installation_1',
          verifyMachineAdmission: async () => true,
        }),
    });
    const seen: (RpcHandlerContext['requesterSessionBootstrap'] | null)[] = [];
    const runtime = createLocalServicesDaemonRuntime({ machineId: 'machine_1', accountId: 'custodian',
      // The published programs below are this computer's current observation; nothing scans the real one.
      now: () => 1_000, startLoop: false, inventoryEnabled: () => true, stopBackgroundProgramTree });
    const { inventoryRegistry } = runtime;
    const ownProgram = { id: 'guest-worker', sessionId: 'guest-session', workspacePath: '/guest',
      pid: 4102, label: 'Guest worker', command: 'guest-worker', status: 'running' as const, ports: [] };
    const listener = { ...ownProgram, id: 'guest-listener', pid: 4103, ports: [4321, 4321, 4322].map((port, index) => ({
      port, inventoryId: `listener-${index}`, address: index === 1 ? '::1' : '127.0.0.1',
      addressLabel: `:${port}`, protocol: 'tcp' as const,
    })) };
    const listenerEntries = listener.ports.map(({ port, inventoryId, address, protocol }) => ({
      id: inventoryId, machineId: 'machine_1', port, protocol, detectedAt: 1_000, lastSeenAt: 1_000,
      address: { kind: 'loopback' as const, host: address, family: address === '::1' ? 'ipv6' as const : 'ipv4' as const },
      state: 'listening' as const, source: 'detected' as const, labels: [], confidence: 'high' as const,
      classification: { kind: 'vite', displayName: 'Vite', confidence: 'high' as const, lowSignal: false, signals: [] },
      processOwnershipConfidence: 'high' as const, workspaceAssociationConfidence: 'high' as const, diagnostics: [],
    }));
    let generatedAt = 1_000;
    const publishPrograms = (listening: boolean, privateWorkers: number) => inventoryRegistry.replaceSnapshot({
      v: 1, machineId: 'machine_1', generatedAt: generatedAt++, refreshState: 'idle', entries: listening ? listenerEntries : [], diagnostics: [],
      backgroundPrograms: [
        ...(listening ? [listener] : []),
        ...Array.from({ length: privateWorkers }, (_, index) => ({
          ...ownProgram, id: `guest-worker-${index}`, pid: ownProgram.pid + 10 + index,
        })),
        { ...ownProgram, id: 'owner-worker', sessionId: 'owner-session', workspacePath: '/owner', pid: 8502 },
        { ...ownProgram, id: 'owner-worker-two', sessionId: 'owner-session', workspacePath: '/owner', pid: 8503 },
      ], recordedProgramFailures: [{ terminalId: 'failed-worker', terminalKey: 'worker',
        sessionId: 'guest-session', cwd: '/guest', ended: true, exit: { exitCode: 1, signal: null } }] });
    publishPrograms(true, 1);
    const feed = createLocalServiceLauncherFeed({
      machineId: 'machine_1',
      inventoryRegistry,
      previewRegistry: createLocalServicePreviewRegistry(),
    });
    registerDaemonLocalServicesMachineRpcHandlers(rpc, {
      machineId: 'machine_1',
      serverId: 'home-a',
      accountId: 'custodian',
      sessionAccounts,
      localServicesInventory: createLocalServiceInventoryRoutes({ registry: inventoryRegistry, accountId: 'custodian', machineId: 'machine_1' }),
      localServicesActions: runtime.actionRoutes,
      localServicesLauncher: createLocalServiceLauncherRoutes({
        feed,
        resolveStartTarget: async () =>
          ({ ok: false, reasonCode: 'launcher_target_unknown' }) as const,
      }),
      resolveLauncherActionExecutor: ({ ingress, actionId }) => actionId === 'localServices.actions.terminateDetected'
        ? createActionExecutor({ ...createUnavailableActionTransportDeps(),
            readActionsSettings: () => normalizeActionsSettingsV1({ v: 1,
              approvalWaivedSurfaces: { 'localServices.actions.terminateDetected': ['rpc'] } }),
            runtimeActionExecute: createLocalServicesDaemonRuntimeActionExecutor({
              routes: runtime, ingress, featureGate: { isEnabled: () => true, async refresh() {} },
            }),
          })
        : ({
        execute: async () => {
          seen.push(ingress?.requesterSessionBootstrap ?? null);
          return {
            ok: false,
            errorCode: 'fixture_stop',
            error: 'fixture_stop',
          };
        },
      }),
    });
    const start = (
      actorAccountId: string,
      role: 'use' | 'manage',
      sessionId?: string,
    ) =>
      rpc.handleRequest({
        method: `machine_1:${RPC_METHODS.DAEMON_LOCAL_SERVICES_LAUNCHER_START}`,
        params: createTargetedActionRpcRequestV1(
          {
            machineId: 'machine_1',
            targetId: 'declared-worker',
            ...(sessionId ? { sessionId } : {}),
          },
          { kind: 'machine', machineId: 'machine_1' },
        ),
        machineAdmission: {
          actorAccountId,
          custodianAccountId: 'custodian',
          machineId: 'machine_1',
          installationId: 'installation_1',
          role,
          encryptionMode: 'plain',
        },
      });
    const summary = (sessionId: string, actorAccountId = 'guest') => rpc.handleRequest({
      method: `machine_1:${RPC_METHODS.DAEMON_LOCAL_SERVICES_INVENTORY_WATCH}`,
      params: { machineId: 'machine_1', sessionProgramSummary: { sessionId } },
      machineAdmission: { actorAccountId, custodianAccountId: 'custodian', machineId: 'machine_1',
        installationId: 'installation_1', role: 'use', encryptionMode: 'plain' },
    });
    const asAccount = (actorAccountId: string, method: string, params: unknown, requestId?: string) => rpc.handleRequest({
      method: `machine_1:${method}`, params, requestId,
      machineAdmission: { actorAccountId, custodianAccountId: 'custodian', machineId: 'machine_1',
        installationId: 'installation_1', role: actorAccountId === 'custodian' ? 'manage' : 'use', encryptionMode: 'plain' },
    });
    const asGuest = (method: string, params: unknown, requestId?: string) => asAccount('guest', method, params, requestId);
    const watch = (sessionId: string, held?: unknown, requestId?: string) =>
      asGuest(RPC_METHODS.DAEMON_LOCAL_SERVICES_INVENTORY_WATCH,
        { machineId: 'machine_1', sessionProgramSummary: { sessionId, includePrograms: true, held } }, requestId);
    const stop = (inventoryEntryId: string, sessionId = 'guest-session', defaultSessionId = sessionId) =>
      asGuest(RPC_METHODS.DAEMON_LOCAL_SERVICES_ACTIONS_TERMINATE_DETECTED, createTargetedActionRpcRequestV1(
        { requestId: `stop-${inventoryEntryId}`, action: 'terminate_detected',
          target: { kind: 'inventory_entry', inventoryEntryId, machineId: 'machine_1', sessionId } },
        { kind: 'machine', machineId: 'machine_1' }, { defaultSessionId },
      ));
    const publish = (programs: (typeof ownProgram | typeof listener)[], listening = false) => inventoryRegistry.replaceSnapshot({
      v: 1, machineId: 'machine_1', generatedAt: generatedAt++, refreshState: 'idle',
      entries: listening ? listenerEntries : [], diagnostics: [], backgroundPrograms: programs,
    });
    return { start, seen, releases, summary, publishPrograms, asAccount, asGuest, watch, stop, publish, ownProgram, listener, runtime, inventoryRegistry, rpc, sessionAccounts };
  };

  it('lets an admitted guest read the program summary only for their own Session', async () => {
    const { summary, publishPrograms } = setup();
    await expect(summary('owner-session')).resolves.toMatchObject({
      error: 'requester_credentials_unavailable', errorCode: RPC_ERROR_CODES.METHOD_NOT_AVAILABLE,
    });
    const guestSummary = (runningCount: number, ports: number[]) =>
      expect.soft(summary('guest-session')).resolves.toEqual({
        protocolVersion: 1, changed: true, summary: { runningCount, ports },
      });
    await guestSummary(3, [4321, 4322]);
    await expect(summary('guest-session', 'custodian')).resolves.toEqual({
      protocolVersion: 1, changed: true, summary: { runningCount: 2, exitedCount: 1, ports: [4321, 4322] },
    });
    publishPrograms(true, 2);
    await guestSummary(3, [4321, 4322]);
    publishPrograms(true, 3);
    await guestSummary(3, [4321, 4322]);

    publishPrograms(true, 0);
    await guestSummary(2, [4321, 4322]);
    publishPrograms(false, 0);
    await guestSummary(0, []);

    publishPrograms(true, 1);
    await guestSummary(3, [4321, 4322]);
    publishPrograms(false, 1);
    await guestSummary(1, []);
    publishPrograms(false, 0);
    await guestSummary(0, []);
  });

  it('lists an admitted guest’s own programs through the CLI and Agent Action and reopens after targeted Stop', async () => {
    const stoppedPids: number[] = [];
    const { asAccount, publish, stop, ownProgram, runtime, sessionAccounts } = setup(async ({ targets }) => {
      stoppedPids.push(...targets.map(({ pid }) => pid));
      publish([sibling, foreign]);
      return { status: 'complete', outcomes: [] };
    });
    const selected = { ...ownProgram, startedAt: 1000 };
    const sibling = { ...ownProgram, id: 'guest-sibling', pid: 4103 };
    const foreign = { ...ownProgram, id: 'owner-private-worker', sessionId: 'owner-session', pid: 5103 };
    publish([selected, sibling, foreign]);
    const actors = createRequesterHopFixture({
      installed: { accountId: 'custodian' }, requester: { accountId: 'guest' },
      foreign: { accountId: 'foreign' }, sessionId: selected.sessionId,
    });
    const executorFor = (actor: typeof actors.installed) => createActionExecutor({
      ...createUnavailableActionTransportDeps(),
      readActionsSettings: () => normalizeActionsSettingsV1(null),
      ...createCliLocalServiceActionDeps({ credentials: actor.credentials, serverId: 'home-a' }, {
        projectHomeId: 'home-a', projectHomeAdmission: async () => null, withProjectHome: run => run(),
        executionRunActionFailure: (errorCode, error = errorCode) => ({ ok: false, errorCode, error }),
        // This replaces the Home RPC transport, including its admission envelope.
        callMachineAction: async ({ method, request }) => readMachineActionRpcResult(await asAccount(actor.accountId, method, request)),
      }),
    });
    const guest = executorFor(actors.requester);
    const agent: ActionExecutorContext = { surface: 'agent', actionCaller: { ...actors.agentSession, starterDepth: 0, turnDepth: 0 },
      authority: 'present_user', defaultSessionId: selected.sessionId, defaultSessionMachineId: 'machine_1',
      serverId: 'home-a', runtimeAccountId: actors.requester.accountId };
    const scoped = { machineId: 'machine_1', sessionId: selected.sessionId, projection: 'session_programs' };
    const path = ['services', 'inventory', 'list'];
    const command = findCompiledActionCliCommand(path, listCompiledActionCliCommands());
    if (!command) throw new Error('Named inventory list command is missing');
    const readCli = async () => {
      const output = captureStdoutJsonOutput<{ ok: boolean; data: { summary: { programs: { id: string }[] } } }>();
      const exitCode = process.exitCode;
      try {
        await runCompiledActionCliCommand({ command,
          argv: [...path, '--json', '--server-id', 'home-a', '--input-json', JSON.stringify(scoped)],
          deps: { readCredentialsForServerIdFn: async () => actors.requester.credentials,
            getServerProfileFn: async () => ({ id: 'home-a', name: 'Selected Home', serverUrl: 'https://selected-home.example',
              webappUrl: 'https://selected-home.example', createdAt: 1, updatedAt: 1, lastUsedAt: 1 }),
            createExecutorFn: () => ({ execute: guest.execute,
              resolveSessionTarget: async (sessionId) => ({ ok: true as const, sessionId, machineId: 'machine_1' }) }),
          },
        });
        return output.json();
      } finally {
        output.restore();
        process.exitCode = exitCode;
      }
    };
    try {
      const listed = await readCli();
      expect(listed, JSON.stringify(listed)).toMatchObject({ ok: true, data: { summary: { programs: [
        { id: sibling.id, label: sibling.label, ports: [] }, { id: selected.id, label: selected.label, ports: [] },
      ] } } });
      await expect(guest.execute(command.actionId, scoped, agent)).resolves.toMatchObject({ ok: true, result: listed.data });
      const held = await sessionAccounts.resolveSessionAccountContext(selected.sessionId);
      if (!held) throw new Error('Expected the Agent Session to hold requester custody');
      try {
        const ingress: RpcHandlerContext = {
          requesterSessionBootstrap: held.bootstrap, signal: new AbortController().signal,
          machineAdmission: { machineId: 'machine_1', installationId: 'installation_1', actorAccountId: actors.requester.accountId,
            custodianAccountId: actors.installed.accountId, role: 'use', encryptionMode: 'plain' },
          verifyMachineAdmissionCurrent: async () => true,
        };
        const nativeAgent = createActionExecutor({
          ...createUnavailableActionTransportDeps(),
          readActionsSettings: () => normalizeActionsSettingsV1(null),
          runtimeActionExecute: createLocalServicesDaemonRuntimeActionExecutor({ routes: runtime, ingress,
            featureGate: { isEnabled: () => true, async refresh() {} } }),
        });
        await expect(nativeAgent.execute(command.actionId, scoped, agent)).resolves.toMatchObject({ ok: true, result: listed.data });
        await expect(nativeAgent.execute(command.actionId, { ...scoped, sessionId: foreign.sessionId }, agent))
          .resolves.toMatchObject({ ok: false, errorCode: RPC_ERROR_CODES.METHOD_NOT_AVAILABLE });
      } finally {
        await sessionAccounts.releaseSessionAccountContext(held);
      }
      const owner = executorFor(actors.installed);
      const ownerContext: ActionExecutorContext = { ...agent, actionCaller: { kind: 'host' },
        surface: 'cli', runtimeAccountId: actors.installed.accountId };
      await expect(owner.execute(command.actionId, { machineId: 'machine_1' }, ownerContext))
        .resolves.toMatchObject({ ok: true, result: { machineId: 'machine_1' } });
      await expect(owner.execute(command.actionId, { ...scoped, sessionId: foreign.sessionId }, ownerContext))
        .resolves.toMatchObject({ ok: true, result: { summary: { programs: [{ id: foreign.id }] } } });
      await expect(guest.execute(command.actionId, { machineId: 'machine_1' }, agent))
        .resolves.toMatchObject({ ok: false, errorCode: RPC_ERROR_CODES.METHOD_NOT_AVAILABLE });
      await expect(guest.execute(command.actionId, { ...scoped, sessionId: foreign.sessionId }, agent))
        .resolves.toMatchObject({ ok: false, errorCode: RPC_ERROR_CODES.METHOD_NOT_AVAILABLE });
      await expect(executorFor(actors.foreign).execute(command.actionId, scoped, { ...agent, runtimeAccountId: actors.foreign.accountId }))
        .resolves.toMatchObject({ ok: false, errorCode: RPC_ERROR_CODES.METHOD_NOT_AVAILABLE });
      const returnedId = listed.data.summary.programs[1]!.id;
      expect(LocalServiceActionResultV1Schema.parse(await stop(returnedId))).toMatchObject({ status: 'succeeded' });
      expect(stoppedPids).toEqual([selected.pid]);
      expect(await readCli()).toMatchObject({ ok: true, data: { summary: { programs: [{ id: sibling.id }] } } });
    } finally {
      await runtime.stop();
    }
  });

  it('watches only the guest Session’s program occurrences through replacements and port changes', async () => {
    const { watch, publish, asGuest, ownProgram, listener, inventoryRegistry, rpc } = setup();
    const first = { ...ownProgram, id: 'first-worker', command: 'guest-private-command' };
    const replacement = { ...first, id: 'replacement-worker', pid: first.pid + 1, command: 'guest-private-command replacement' };
    const sibling = { ...first, id: 'same-name-worker', pid: first.pid + 2, command: 'guest-private-command sibling' };
    const sameGuestsOtherSession = { ...first, id: 'different-session-worker', sessionId: 'another-guest-session' };
    const ownersWorker = { ...first, id: 'owner-worker', sessionId: 'owner-session',
      command: 'owner-private-command', label: 'Owner private worker', workspacePath: '/private-owner-folder' };
    const requestId = randomUUID();
    const subscribed = vi.spyOn(inventoryRegistry, 'subscribe');
    try {
      publish([first, sibling, sameGuestsOtherSession, ownersWorker]);
      const open = await watch('guest-session');
      expect(open).toMatchObject({ protocolVersion: 1, changed: true,
        summary: { programs: [
          { id: first.id, label: first.label, pid: first.pid, ports: [] },
          { id: sibling.id, label: first.label, pid: sibling.pid, ports: [] },
        ] } });
      const read = async (result: Promise<unknown>) => {
        const response = DaemonLocalServiceSessionProgramSummaryWatchResponseV1Schema.parse(await result);
        if (!response.changed) throw new Error('Expected the projected program list to change');
        return response.summary;
      };
      const held = await read(Promise.resolve(open));
      expect(JSON.stringify(held)).not.toMatch(/different-session-worker|owner-worker|private-command|private-owner-folder/);
      const refreshed = inventoryRegistry.getSnapshot();
      inventoryRegistry.replaceSnapshot({
        ...refreshed,
        generatedAt: refreshed.generatedAt + 1,
        refreshState: 'error',
        diagnostics: [{ code: 'scan_failed', severity: 'error', message: 'private scanner diagnostic' }],
      });
      await expect(watch('guest-session')).resolves.toEqual({
        protocolVersion: 1, changed: true, summary: { ...held, refreshUnavailable: true },
      });
      publish([first, sibling, sameGuestsOtherSession, ownersWorker]);
      await expect(watch('guest-session')).resolves.toEqual(open);
      const parkedWatch = (previous: typeof held) => {
        subscribed.mockClear();
        const response = watch('guest-session', previous, requestId);
        return { response: () => read(response), parked: vi.waitFor(() => expect(subscribed).toHaveBeenCalled()) };
      };
      const replaced = parkedWatch(held);
      await replaced.parked;
      publish([replacement, sibling, sameGuestsOtherSession, ownersWorker]);
      const afterReplacement = await replaced.response();
      expect(afterReplacement).toMatchObject({ programs: [
        { id: replacement.id, label: first.label, pid: replacement.pid, ports: [] },
        { id: sibling.id, label: first.label, pid: sibling.pid, ports: [] },
      ] });

      const gained = parkedWatch(afterReplacement);
      await gained.parked;
      publish([{ ...replacement, ports: listener.ports }, sameGuestsOtherSession, ownersWorker], true);
      const afterGain = await gained.response();
      expect(afterGain).toMatchObject({ programs: [{ id: replacement.id,
        ports: listener.ports.map(({ inventoryId, port }) => ({ inventoryId, port })) }] });
      const lost = parkedWatch(afterGain);
      await lost.parked;
      publish([replacement, sameGuestsOtherSession, ownersWorker]);
      await expect(lost.response()).resolves.toMatchObject({ programs: [{ id: replacement.id, pid: replacement.pid, ports: [] }] });
      await expect(watch('owner-session')).resolves.toMatchObject({ errorCode: RPC_ERROR_CODES.METHOD_NOT_AVAILABLE });
      await expect(asGuest(RPC_METHODS.DAEMON_LOCAL_SERVICES_INVENTORY_SNAPSHOT, { machineId: 'machine_1' }))
        .resolves.toMatchObject({ errorCode: RPC_ERROR_CODES.METHOD_NOT_AVAILABLE });
    } finally {
      rpc.cancelTransportRequest(requestId);
      subscribed.mockRestore();
    }
  });

  it.skipIf(process.platform !== 'linux' && process.platform !== 'darwin')(
    'stops the guest’s exact program tree and leaves same-named programs of other Sessions alive', async () => {
      const { publish, stop, watch, ownProgram, runtime } = setup();
      const workerSource = "setInterval(() => {}, 1_000)";
      const root = spawnInlineNodeTestProcess(
        `const child = require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(workerSource)}], { stdio: 'ignore' });
          console.log(child.pid); setInterval(() => {}, 1_000);`, { stdio: ['ignore', 'pipe', 'ignore'] });
      const sibling = spawnInlineNodeTestProcess(workerSource);
      const other = spawnInlineNodeTestProcess(workerSource);
      let childPid: number | undefined;
      try {
        childPid = await readTestProcessPid(root);
        const pid = root.pid!;
        const census = await readProcessCensus({ freshness: 'fresh', pids: [pid] });
        if (census.status !== 'ok') throw new Error('Process census unavailable');
        const startedAt = census.rows.find(row => row.pid === pid)?.start?.startTimeMs;
        if (startedAt === undefined) throw new Error('The test process has no observed start time');
        const program = { ...ownProgram, id: 'current-worker', pid, startedAt };
        const sameSession = { ...ownProgram, id: 'same-session-worker', pid: sibling.pid! };
        const otherSession = { ...ownProgram, id: 'other-session-worker', sessionId: 'another-guest-session', pid: other.pid! };
        publish([program, sameSession, otherSession]);
        await expect(stop('replaced-worker')).resolves.toMatchObject({ status: 'denied', reasonCode: 'unknown_inventory_entry' });
        await expect(stop(otherSession.id, otherSession.sessionId, 'guest-session'))
          .resolves.toMatchObject({ status: 'denied', reasonCode: 'unknown_inventory_entry' });
        const opened = DaemonLocalServiceSessionProgramSummaryWatchResponseV1Schema.parse(await watch('guest-session'));
        if (!opened.changed) throw new Error('Expected the projected program list');
        const selected = opened.summary.programs?.find(row => 'pid' in row && row.pid === pid);
        expect(selected?.id).toBe(program.id);
        expect(LocalServiceActionResultV1Schema.parse(await stop(selected!.id))).toMatchObject({ status: 'succeeded' });
        expect(await waitForProcessExit(pid)).toBe(true);
        expect(await waitForProcessExit(childPid)).toBe(true);
        expect(isPidAlive(sibling.pid!)).toBe(true);
        expect(isPidAlive(other.pid!)).toBe(true);
      } finally {
        if (childPid && isPidAlive(childPid)) process.kill(childPid, 'SIGKILL');
        for (const process of [root, sibling, other]) process.kill('SIGKILL');
        await runtime.stop();
      }
    },
  );

  it.each(['use', 'manage'] as const)(
    "lends a %s guest their own Session's custody once and releases it",
    async (role) => {
      const { start, seen, releases } = setup();
      await start('guest', role, 'guest-session');
      expect(seen).toHaveLength(1);
      expect(seen[0]?.attribution.accountId).toBe('guest');
      expect(releases).toEqual(['guest']);
    },
  );

  it("lends nothing for another person's Session, no Session, or the Machine owner", async () => {
    const { start, seen } = setup();
    await start('someone-else', 'manage', 'guest-session');
    await start('guest', 'use');
    await start('custodian', 'manage', 'guest-session');
    expect(seen).toEqual([null, null, null]);
  });
});

/**
 * An own-Session read (owner decision 2026-11-23; security review SEC-RU2-1123 F1). The lent
 * Session lets a guest ACT; what they READ stays their own Session's workspace and their own
 * Services, whatever scope or folder they name. Real: the RPC manager, the Machine RPC authorizer,
 * the Services ingress, the read custody, the snapshot reader, the launcher feed and its package
 * discovery over real folders. Replaced: Home's admission-currentness answer, the retained
 * Session-birth resolver, the folder of a Session that holds its person's sign-in, and the managed-services
 * owner (no Service is running in this case).
 * A Session that runs here without its person's sign-in is read by this computer's own start record.
 * One that ended with their sign-in here has no such record: Home (an HTTP server here) still holds the Session.
 */
describe("Services ingress read of a guest's own Session", () => {
  const dirs: string[] = [];
  const homes: ReturnType<typeof createServer>[] = [];
  const homeOf = async (metadata: ReturnType<typeof createTestMetadata>) => {
    const reads: string[] = [];
    const fields = buildSessionMetadataEnvelopeFields({ writePolicy: admitAccountWritePolicy({ mode: 'plain', accountScopedWriteV2At: null }),
      credentials: { token: 'guest-session-bearer', encryption: null }, accountEncryptionMode: 'plain', storedContentMode: 'plain', metadata, agentState: null });
    const session = { ...createSessionNotificationContextFixture('guest-session'), encryptionMode: 'plain', metadataLayoutVersion: 1,
      metadata: fields.sharedMetadata.ciphertext, ownerMetadata: fields.ownerMetadata };
    const server = createServer((request, response) => {
      const url = request.url ?? '';
      response.setHeader('Content-Type', 'application/json');
      if (!url.startsWith('/v2/sessions/')) return void response.end(JSON.stringify({ mode: 'plain', updatedAt: 0 }));
      reads.push(url);
      const own = request.headers.authorization === 'Bearer guest-session-bearer' && url.startsWith('/v2/sessions/guest-session');
      response.statusCode = own ? 200 : 404;
      response.end(JSON.stringify(own ? { session } : { error: 'Session not found' }));
    });
    homes.push(server);
    await new Promise<void>(ready => server.listen(0, '127.0.0.1', ready));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Home did not bind');
    return { reads, serverHttpBaseUrl: `http://127.0.0.1:${address.port}` };
  };
  afterEach(async () => { await Promise.all(homes.splice(0).map(home => new Promise(done => home.close(done)))); await removeSessionMarker(legacyPidSessionTrackingKey(4102)); await forgetStoppedScopedSession('guest-session'); await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true }))); });

  const setup = async (withoutSignIn?: Readonly<{ managedTargetPlacement?: Readonly<{ managedId: string; workspaceRoot: string }> }>, settingsWithheld?: true, separateUsers = false,
    signedIn?: Readonly<{ ended: boolean; inManagedComputer?: true }>) => {
    const definitionAccounts: unknown[] = [];
    const base = await mkdtemp(join(tmpdir(), 'guest-services-read-'));
    dirs.push(base);
    const guestRoot = join(base, 'guest-project');
    const ownerRoot = join(base, 'owner-private');
    for (const [root, name] of [[guestRoot, 'guest-app'], [ownerRoot, 'owner-app']] as const) {
      await mkdir(root, { recursive: true });
      await writeFile(join(root, 'package.json'), JSON.stringify({ name, scripts: { dev: `${name}-dev-command` } }));
    }
    const born = buildSessionCreationCorrespondence({ identity: { callerCreationNamespace: 'guest', creationKey: 'start' },
      recipe: { execution: { machineId: 'machine_1', directory: { kind: 'path', path: guestRoot } }, organization: { folderId: null, tagIds: [] },
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } } });
    const home = signedIn && await homeOf(createTestMetadata({ path: guestRoot, machineId: 'machine_1', ...(signedIn.inManagedComputer ? {
      sessionCreationCorrespondenceV1: { ...born, recipe: { ...born.recipe, managedTargetPlacement: { managedId: 'managed-1', workspaceRoot: guestRoot } } } } : {}) }));
    const guestSession: TrackedSession = {
      trackingKey: legacyPidSessionTrackingKey(4102), pid: 4102, startedBy: 'daemon',
      happySessionId: 'guest-session',
      ...(withoutSignIn ? { scopedSessionRequester: { attribution: attribution('guest'), homeServerIdentityId: 'home-a' } }
        : { requesterWorkAttributionV1: attribution('guest') }),
    };
    if (withoutSignIn) await writeSessionMarker({ trackingKey: guestSession.trackingKey, pid: guestSession.pid, happySessionId: 'guest-session',
      scopedSessionRequester: { attribution: attribution('guest'), homeServerIdentityId: 'home-a', sessionKeyDigest: 'c'.repeat(64),
        start: { v: 1, token: 'signed-start', binding: { actionId: 'session.spawn_new', authentication: { kind: 'account', tokenEpoch: 1 },
          accountEncryptionMode: 'plain', accountId: 'guest', custodianAccountId: 'custodian', serverIdentityId: 'home-a', machineId: 'machine_1',
          installationId: 'installation_1', requestId: 'start', requestEnvelopeDigest: 'a'.repeat(43), restrictedTarget: true,
          target: { kind: 'machine', machineId: 'machine_1' } } } },
      respawn: { version: 1, directory: guestRoot, ...withoutSignIn } });
    if (signedIn?.ended === false) await writeSessionMarker({ trackingKey: guestSession.trackingKey, pid: guestSession.pid, happySessionId: 'guest-session',
      requesterWorkAttributionV1: attribution('guest'), respawn: { version: 1, directory: guestRoot } });
    const sessionAccounts = createRequesterSessionAccountContextCustody({
      trackedSessions: new Map(signedIn?.ended ? [] : [[guestSession.trackingKey, guestSession]]),
      resolveRequesterSessionRuntimeContext: async (sessionId, retained) => sessionId === 'guest-session' && (retained || signedIn) && !withoutSignIn
        ? ({ bootstrap: { attribution: retained ?? attribution('guest'), ...home, getBoundSessionId: () => sessionId, ...(settingsWithheld ? { settingsWithheld } : {}),
          credentials: { token: 'guest-session-bearer', encryption: null } } } as unknown as RequesterSessionRuntimeContext)
        : null,
      releaseRequesterSessionRuntimeContext: async () => {},
      externalActionAccountId: 'custodian', serverId: 'home-a', machineId: 'machine_1', isRetired: () => false,
    });
    const rpc = new RpcHandlerManager({
      scopePrefix: 'machine_1', localMachineId: 'machine_1', encryptionMode: 'plain', logger: () => {},
      authorizeRequest: (request) => authorizeMachineRpcRequest(request, {
        machineId: 'machine_1', resolveCustodianAccountId: async () => 'custodian',
        resolveInstallationId: () => 'installation_1', verifyMachineAdmission: async () => true,
      }),
    });
    const inventoryRegistry = createLocalServiceInventoryRegistry();
    const listener = (id: string, port: number, folderLabel: string, cwd: string, sessionId?: string) => ({
      id, machineId: 'machine_1', address: { kind: 'loopback' as const, host: '127.0.0.1', family: 'ipv4' as const },
      endpoint: { scheme: 'http' as const, host: '127.0.0.1', port, probeState: 'ready' as const, probedAt: 2_000 }, port,
      protocol: 'tcp' as const, detectedAt: 1_000, lastSeenAt: 2_000, state: 'listening' as const, source: 'detected' as const,
      presentation: { displayName: id, folderLabel, addressLabel: `localhost:${port}` }, labels: [],
      confidence: 'high' as const, processOwnershipConfidence: 'high' as const, workspaceAssociationConfidence: 'high' as const, diagnostics: [],
      provenance: { process: { pid: port, ppid: 300, lineagePids: [port, 300], command: `${id}-command`, cwd, redacted: true as const },
        ...(sessionId ? { session: { id: sessionId } } : {}) },
      classification: { kind: 'vite' as const, displayName: 'Vite', confidence: 'high' as const, lowSignal: false, signals: ['vite'] } });
    inventoryRegistry.replaceSnapshot({ v: 1, machineId: 'machine_1', generatedAt: 2_000, refreshState: 'idle', diagnostics: [],
      entries: [listener('owner-listener', 5173, 'owner-private', ownerRoot),
        // The owner's own program in the folder the guest's Session works in stays the owner's.
        listener('owner-listener-here', 5174, 'guest-project', guestRoot, 'owner-session'),
        listener('guest-listener', 4321, 'guest-project', guestRoot, 'guest-session')] });
    const starting = (name: string, sessionId?: string) => ActionOperationSnapshotV1Schema.parse({ version: 1, operationId: `start-${name}`,
      revision: 1, actionId: 'localServices.launcher.start', state: 'running', title: name, createdAt: 1_000, startedAt: 1_000,
      scope: { accountId: 'custodian', machineId: 'machine_1', ...(sessionId ? { sessionId } : {}) }, cancellation: 'supported',
      domainRef: { kind: 'projectService', purpose: 'start',
        workspace: { serverId: 'home-a', machineId: 'machine_1', workspaceId: 'workspace_1', rootPath: guestRoot },
        declaration: { workspaceRefId: 'workspace_1', selection: { kind: 'manifest', name } } } });
    const feed = createLocalServiceLauncherFeed({
      machineId: 'machine_1', inventoryRegistry, previewRegistry: createLocalServicePreviewRegistry(), terminateDetectedEnabled: () => true,
      // Both are starting in the folder the guest's Session works in; one was started in that Session.
      startOperations: () => [starting('owner-starting'), starting('starting-here', 'guest-session')],
      // The Machine's known roots stand in for the daemon's accepted Projects.
      runTargets: (roots, options) => {
        definitionAccounts.push(options?.projectDefinitionAccount);
        return discoverLocalServiceRunTargets({ roots: roots ?? [guestRoot, ownerRoot], ...options });
      },
      resolveSessionWorkspacePaths: sessionId => withoutSignIn || signedIn ? readSessionWorkspacePaths(sessionId, 'machine_1') : sessionId === 'guest-session' ? [guestRoot] : [],
      projectManagedServices: { readProcessRoots: () => [],
        // No Service runs here: the complete read resolves, the incumbent read answers at once.
        listProjectServices: ((options?: unknown) => options ? Promise.resolve([]) : []) as never },
    });
    const launcher = createLocalServiceLauncherRoutes({ feed,
      resolveStartTarget: async () => ({ ok: false, reasonCode: 'launcher_target_unknown' }) as const });
    registerDaemonLocalServicesMachineRpcHandlers(rpc, {
      machineId: 'machine_1', serverId: 'home-a', accountId: 'custodian', sessionAccounts,
      readHomeServerIdentityId: () => 'home-identity', readAgentIsolation: () => ({ enabled: separateUsers }),
      localServicesLauncher: launcher,
      resolveLauncherActionExecutor: ({ ingress }) => ({ execute: async (_actionId, input) => ({ ok: true,
        result: await launcher.startTarget!(DaemonLocalServiceLauncherStartRequestV1Schema.parse(input), ingress, { serverId: 'home-a' }) }) }),
    });
    const start = async (targetId: string): Promise<string> => JSON.stringify(await rpc.handleRequest({
      method: `machine_1:${RPC_METHODS.DAEMON_LOCAL_SERVICES_LAUNCHER_START}`,
      params: createTargetedActionRpcRequestV1({ machineId: 'machine_1', targetId, sessionId: 'guest-session' }, { kind: 'machine', machineId: 'machine_1' }),
      machineAdmission: { actorAccountId: 'guest', custodianAccountId: 'custodian', machineId: 'machine_1', installationId: 'installation_1',
        role: 'use', encryptionMode: 'plain' } }));
    const snapshot = async (params: Record<string, unknown>, actorAccountId = 'guest', role: 'use' | 'manage' = 'use',
      encryptionMode: 'plain' | 'e2ee' = 'plain'): Promise<string> => JSON.stringify(
      await rpc.handleRequest({
        method: `machine_1:${RPC_METHODS.DAEMON_LOCAL_SERVICES_LAUNCHER_SNAPSHOT}`,
        params: { machineId: 'machine_1', ...params },
        machineAdmission: { actorAccountId, custodianAccountId: 'custodian', machineId: 'machine_1',
          installationId: 'installation_1', role, encryptionMode },
      }));
    return { snapshot, start, homeReads: home?.reads ?? [], guestRoot, ownerRoot, definitionAccounts };
  };
  const otherPersonsFacts = ['owner-app', 'owner-private', 'owner-listener', 'owner-starting', '5173', '5174'];

  it.each([
    ['the whole Machine', { scope: 'machine' }],
    ["another person's folder", { workspaceRoot: 'OWNER_ROOT' }],
    ['no scope', {}],
  ])('shows a guest asking for %s nothing of another person, and their own launch targets', async (_label, scope) => {
    const { snapshot, ownerRoot } = await setup();
    const read = await snapshot({ sessionId: 'guest-session',
      ...Object.fromEntries(Object.entries(scope).map(([key, value]) => [key, value === 'OWNER_ROOT' ? ownerRoot : value])) });
    for (const fact of otherPersonsFacts) expect(read).not.toContain(fact);
    expect(read).toContain('guest-app:dev');
    expect(read).toContain('localhost:4321');
    expect(read).toContain('starting-here');
  });

  it.each([
    ['the whole Machine', { scope: 'machine' }],
    ["another person's folder", { workspaceRoot: 'OWNER_ROOT' }],
    ['no scope', {}],
  ])('shows the same to a guest whose Session runs here without their sign-in and who asks for %s', async (_label, scope) => {
    const { snapshot, ownerRoot, definitionAccounts } = await setup({});
    const read = await snapshot({ sessionId: 'guest-session',
      ...Object.fromEntries(Object.entries(scope).map(([key, value]) => [key, value === 'OWNER_ROOT' ? ownerRoot : value])) });
    for (const fact of otherPersonsFacts) expect(read).not.toContain(fact);
    expect(read).toContain('guest-app:dev');
    expect(read).toContain('localhost:4321');
    expect(read).toContain('starting-here');
    // Told explicitly that no Account opens the Project's definition: the Machine owner's never does.
    expect(definitionAccounts).toEqual([null]);
  });

  it.each<[string, Parameters<typeof setup>]>([
    ['without their sign-in', [{}]],
    ['with their sign-in, but not the keys to their Projects', [undefined, true]],
  ])("lists what the files in their folder declare, under the id their own Projects have for it, without its command, in a Session that runs here %s", async (_label, session) => {
    const { snapshot, guestRoot, ownerRoot } = await setup(...session);
    for (const [root, name] of [[guestRoot, 'guest-api'], [ownerRoot, 'owner-api']] as const) {
      await mkdir(join(root, '.happier'), { recursive: true });
      await writeFile(join(root, '.happier', 'project.json'), JSON.stringify({ version: 1, services: {
        [name]: { source: { kind: 'command', command: `${name}-command --token hidden` }, port: 4400 } } }));
    }
    type Listed = { snapshot: { targets: { title: string; declaration?: { workspaceRefId: string }; workspace?: unknown; actions: string[]; serviceState?: string }[] } };
    const workspaceRef = { id: 'guest-folder', serverId: 'home-identity' };
    const read = await snapshot({ sessionId: 'guest-session', workspaceRoot: ownerRoot, workspaceRef });
    const declared = (JSON.parse(read) as Listed).snapshot.targets.find(target => target.title === 'guest-api');
    expect(declared).toMatchObject({ declaration: { workspaceRefId: 'guest-folder' }, serviceState: 'stopped', actions: ['start'],
      workspace: { workspaceId: 'guest-folder', serverId: 'home-identity', machineId: 'machine_1', rootPath: guestRoot } });
    expect(read).toContain('guest-app:dev');
    for (const fact of ['guest-api-command', 'hidden', ...otherPersonsFacts, 'owner-api']) expect(read).not.toContain(fact);
    // Without that id there is no Project of theirs to start it in.
    expect(await snapshot({ sessionId: 'guest-session' })).not.toContain('guest-api');
  });

  it.each([
    ['who can manage the Machine', 'manage', 'plain', false],
    ['who can use a Machine without separate users', 'use', 'plain', false],
    ['with an encrypted Account who can use a Machine without separate users', 'use', 'e2ee', false],
    ['who can manage a Machine with separate users', 'manage', 'plain', true],
  ] as const)("lists what their own Project's folder declares to a guest %s, and nothing that runs there for somebody else", async (_label, role, mode, separateUsers) => {
    const { snapshot, guestRoot, definitionAccounts } = await setup(undefined, undefined, separateUsers);
    await mkdir(join(guestRoot, '.happier'), { recursive: true });
    await writeFile(join(guestRoot, '.happier', 'project.json'), JSON.stringify({ version: 1, services: {
      'guest-api': { source: { kind: 'command', command: 'guest-api-command --token hidden' }, port: 4400 } } }));
    const page = { scope: 'workspace', workspaceRoot: guestRoot, workspaceRef: { id: 'guest-folder', serverId: 'home-identity' } };
    const read = await snapshot(page, 'guest', role, mode);
    type Listed = { snapshot: { targets: { title: string; actions: string[] }[] } };
    expect((JSON.parse(read) as Listed).snapshot.targets.find(target => target.title === 'guest-api')).toMatchObject({
      declaration: { workspaceRefId: 'guest-folder' }, serviceState: 'stopped', actions: ['start'] });
    expect(read).toContain('guest-app:dev');
    for (const fact of ['guest-api-command', 'hidden', 'starting-here', '4321', ...otherPersonsFacts]) expect(read).not.toContain(fact);
    expect(definitionAccounts).toEqual([null]);
    // Without the id of a Project of theirs, as before.
    expect(await snapshot({ ...page, workspaceRef: undefined }, 'guest', role, mode)).not.toMatch(/guest-api|guest-app/u);
  });

  it("shows a guest who can only use a Machine with separate users nothing of a folder they name", async () => {
    const { snapshot, guestRoot } = await setup(undefined, undefined, true);
    const page = { scope: 'workspace', workspaceRoot: guestRoot, workspaceRef: { id: 'guest-folder', serverId: 'home-identity' } };
    expect(await snapshot(page)).not.toMatch(/guest-api|guest-app/u);
  });

  it("lets a guest open their own program from the list, and only the Machine owner stop a found one", async () => {
    const { snapshot } = await setup();
    const actionsOf = async (read: Promise<string>, id: string) => (JSON.parse(await read) as { snapshot: { targets: { sourceClass?: { inventoryEntryId?: string }; actions: string[] }[] } })
      .snapshot.targets.find(target => target.sourceClass?.inventoryEntryId === id)?.actions;
    expect(await actionsOf(snapshot({ sessionId: 'guest-session' }), 'guest-listener')).toEqual(['register_preview']);
    expect(await actionsOf(snapshot({ scope: 'machine' }, 'custodian'), 'guest-listener')).toEqual(['register_preview', 'terminate_detected']);
  });

  it("shows nothing of that Session to another person, nor of one that ran in a managed computer", async () => {
    const own = await setup({});
    expect(await own.snapshot({ sessionId: 'guest-session' }, 'someone-else')).not.toMatch(/guest-app|4321|owner/u);
    const inside = await setup({ managedTargetPlacement: { managedId: 'managed-1', workspaceRoot: '/workspace' } });
    expect(await inside.snapshot({ sessionId: 'guest-session' })).not.toMatch(/guest-app|4321|owner/u);
  });

  it("still shows a guest what is in their folder after their Session's process ended, and nobody else", async () => {
    const { snapshot } = await setup({});
    await removeSessionMarker(legacyPidSessionTrackingKey(4102));
    const read = await snapshot({ sessionId: 'guest-session' });
    expect(read).toContain('guest-app:dev');
    expect(read).toContain('localhost:4321');
    for (const fact of otherPersonsFacts) expect(read).not.toContain(fact);
    expect(await snapshot({ sessionId: 'guest-session' }, 'someone-else')).not.toMatch(/guest-app|4321|owner/u);
  });

  it("shows a guest what is in their folder after their signed-in Session ended, and nobody else", async () => {
    const { snapshot, start, ownerRoot } = await setup(undefined, undefined, false, { ended: true });
    const read = await snapshot({ sessionId: 'guest-session', workspaceRoot: ownerRoot });
    expect(read).toContain('guest-app:dev');
    for (const fact of otherPersonsFacts) expect(read).not.toContain(fact);
    // A start there finds the same list; only what this fixture declares can't be started.
    const started = await start('declared-worker');
    expect(started).toContain('launcher_target_unknown');
    expect(started).toContain('guest-app:dev');
    expect(await snapshot({ sessionId: 'guest-session' }, 'someone-else')).not.toMatch(/guest-app|4321|owner/u);
  });

  it.each([
    ['on a Machine with separate users, where the named folder may be another person\'s', true, {}],
    ['that ran in a managed computer', false, { inManagedComputer: true }],
  ] as const)('reads no folder of this Machine for an ended Session %s', async (_label, separateUsers, session) => {
    const { snapshot } = await setup(undefined, undefined, separateUsers, { ended: true, ...session });
    const read = await snapshot({ sessionId: 'guest-session' });
    expect(read).toContain('local_service_workspace_scope_unavailable');
    expect(read).not.toMatch(/guest-app|owner/u);
  });

  it("doesn't ask Home for the folder of a Session that runs here", async () => {
    const { snapshot, homeReads } = await setup(undefined, undefined, false, { ended: false });
    expect(await snapshot({ sessionId: 'guest-session' })).toContain('guest-app:dev');
    expect(homeReads).toEqual([]);
  });

  it("keeps the Machine owner's full view", async () => {
    const { snapshot } = await setup();
    const read = await snapshot({ scope: 'machine' }, 'custodian');
    expect(read).toContain('owner-listener');
    expect(read).toContain('owner-starting');
  });
});
