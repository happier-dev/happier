import { accountId, agentTarget, authorization, createDirectRunKeyFixture, currentness, freshSessionRecords, machineId, readNativeLaunchBoundary, openRowProgress, projectDirectory, readSessionReadiness, retainedConversationDefaults, rowFor, sealDirectAccepted, sessionId, sessionInputBoundary, step, unexpectedWorkflowDefinitions, workflowDaemonProcess, writeSessionReadiness } from './composedWorkflowHarness.composed.testkit';
import { type WorkflowRunUpdateResultV1 } from '@happier-dev/protocol/workflows/actionsV1';
import { WorkflowRunRevisionSubmissionV1Schema, type WorkflowRunRevisionAdmittedSubmissionV1 } from '@happier-dev/protocol/workflows/workflowRunStorageV1';
import { MachinePoolResolveInputV1Schema, MachinePoolWorkflowPlacementInputV1Schema } from '@happier-dev/protocol/machines/pools/v1';
import { SocketRpcMachineAdmissionContextV1Schema } from '@happier-dev/protocol/machines/machineAccessV1';
import { spawn } from 'node:child_process';
import { mkdir, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, onTestFinished, vi } from 'vitest';
import axios from 'axios';
import { randomUUID } from 'node:crypto';
import { getAgentCliRuntimeSpec } from '@happier-dev/agents/cli/runtime';
import { WORKFLOW_RUN_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { ActionIdSchema, type ActionExecuteResult, type ActionExecutorContext, type WorkflowAcceptedAuthorizationV1, type WorkflowDefinitionV1, type WorkflowValueReference } from '@happier-dev/protocol';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { createWorkflowRemoteSessionStartup } from './workflowRemoteSessionStartup';
import { type StoredCredentials } from '@/persistence';
import { createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { encodeBase64, encryptLegacy } from '@/api/encryption';
import { createWorkflowActionExecutor } from '@/session/actions/workflowActionExecutor';
import { createWorkflowRunActionOwner } from '@/session/actions/workflowRunActions';
import { type WorkflowSessionStartup } from './sessionStepExecutor';
import { deliverSessionTargetLaunch, type SessionTargetAgentCatalog } from '../spawn/prepareSessionTargetPlacement';
import { createWorkflowRunStorageTestkit, type WorkflowRunStorageTestkit, type WorkflowRunStorageTestkitOperation } from './workflowRunStorage.testkit';
import { projectDiscussionModelParticipantLaunchV1 } from '@happier-dev/protocol/discussions/participants';
import { toWorkflowClaimForCoordination } from './worker';
import { doesWorkflowImmediateEligibleStepTargetSession } from './coordinator';

export const negativeCheckRestartCases = [
  { path: 'called by a test', callers: ['test'], fails: true },
  { path: 'called twice by a test', callers: ['test', undefined], fails: true },
  { path: 'called by a test in a suite', callers: ['suite', 'test'], fails: true },
  { path: 'called by an ordinary Workflow', callers: [undefined], fails: false },
  { path: 'paused for review', callers: [], fails: true, pauseForReview: true },
  { path: 'called by a test and paused for review', callers: ['test'], fails: true, pauseForReview: true },
] as const;

export function makeCheckWorkflowCallChain(
  leaf: WorkflowDefinitionV1, callers: readonly WorkflowDefinitionV1['purpose'][],
): Pick<Parameters<typeof sealDirectAccepted>[0], 'definition' | 'readWorkflowDefinition'> {
  const definitions = new Map<string, WorkflowDefinitionV1>();
  const definition = callers.reduceRight((child, purpose, index): WorkflowDefinitionV1 => {
    const workflowRef = randomUUID();
    definitions.set(workflowRef, child);
    return { version: 1, ...(purpose === undefined ? {} : { purpose }), inputs: [], defaults: leaf.defaults,
      blocks: [{ kind: 'workflow', id: `call-${index}`, workflowRef, input: {} }] };
  }, leaf);
  return { definition, readWorkflowDefinition: async ref => {
    if (ref.kind !== 'artifact') return null;
    const child = definitions.get(ref.artifactId);
    return child ? { sourceKey: ref.artifactId, definition: child } : null;
  } };
}

export const nativeLaunchBoundary = readNativeLaunchBoundary();

/** Loses exactly one terminal parent settlement, leaving every durable row intact. */
export function storageLosingFirstSettlement(kit: WorkflowRunStorageTestkit) {
  let pending = true;
  return {
    execute: async (operation: WorkflowRunStorageTestkitOperation, options?: Readonly<{ signal?: AbortSignal }>) => {
      if (pending && String(operation.operation) === 'transition' && String(operation.state) !== 'running') {
        pending = false;
        throw new Error('simulated_daemon_loss_before_settlement');
      }
      return await kit.execute(operation, options);
    },
    settlementWasLost: () => !pending,
  };
}

export function fanOutDefinition(failurePolicy: 'collect_outcomes' | 'fail_stop'): WorkflowDefinitionV1 {
  return {
    version: 1,
    inputs: [],
    defaults: retainedConversationDefaults(),
    blocks: [
      {
        kind: 'parallel',
        id: 'fan',
        failurePolicy,
        branches: [
          { id: 'healthy', blocks: [step('good')] },
          { id: 'broken', blocks: [step('bad'), step('must-not-run')] },
        ],
      },
      step('summary', {
        input: [{ kind: 'result', producer: { blockId: 'fan', scope: { kind: 'current' } }, path: [] }],
      }),
    ],
    finalOutput: { kind: 'result', producer: { blockId: 'summary', scope: { kind: 'current' } }, path: [] },
  };
}

export async function deliverMuseToSshGuest(download: 'missing' | 'wrong-location' | 'installed') {
  const directory = await projectDirectory();
  const home = join(directory, 'guest');
  const tools = join(directory, 'bin');
  const launcher = join(directory, 'host-muse');
  await mkdir(join(home, '.local', 'bin'), { recursive: true });
  await mkdir(tools);
  await writeFile(launcher, '#!/bin/sh\n');
  for (const tool of ['bash', 'mkdir']) await symlink(`/bin/${tool}`, join(tools, tool));
  if (download !== 'missing') {
    // Curl is the vendor download boundary. Use the declared recipe with a fixture installer.
    const destination = download === 'installed' ? '.local/bin/muse' : 'muse';
    await writeFile(join(tools, 'curl'), `#!/bin/sh
/bin/cat <<'INSTALLER'
printf '#!/bin/sh\\n' > "$HOME/${destination}"
/bin/chmod +x "$HOME/${destination}"
INSTALLER
`, { mode: 0o755 });
  }
  const runtimeSpec = getAgentCliRuntimeSpec('muse');
  if (!runtimeSpec) throw new Error('Missing bundled Muse CLI declaration');
  const catalog = {
    contributes: { agentDefinitionsById: new Map([['muse', { runtimeSpec }]]) },
    acquireAgentCatalogEntry: async () => null,
  } as unknown as SessionTargetAgentCatalog;
  const cleanup: Array<() => Promise<void>> = [];
  const exec = (command: string) => new Promise<{ status: number; stdout: string; stderr: string }>((resolve, reject) => {
    // Match the managed target carrier: its command bytes run on stdin under sh -s.
    const child = spawn('/bin/sh', ['-s'], { env: { NODE_ENV: 'test', PATH: tools }, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
    child.once('error', reject).once('close', status => resolve({ status: status ?? 1, stdout, stderr }));
    child.stdin.on('error', reject).end(`${command}\n`);
  });
  try {
    const launch = await deliverSessionTargetLaunch({
      target: { id: 'managed:ssh-guest', home, platform: { os: 'linux', arch: 'x64', home },
        holderPath: join(home, 'holder'), helperPath: join(home, 'helper'), exec,
        putFile: async () => { throw new Error('The fixture has no credential files'); },
        openChannel: () => { throw new Error('The fixture has no launch environment overrides'); } },
      sessionKey: 'muse-launch', workspace: { hostRoot: join(directory, 'checkout'), targetRoot: home }, agentCommand: launcher,
      runnerEnvironment: {}, materializedRoot: null, requestAuthMaterializedRoot: null, agent: { id: 'muse', catalog },
      onSessionEnd: step => { cleanup.push(step); },
    });
    return launch.executables[launcher];
  } finally {
    for (const step of cleanup.reverse()) await step();
  }
}

export async function installPoolPublisherFixture() {
  const signer = vi.spyOn(await import('@/plugins/installations/publisherProof'),
    'createDefaultPluginInstallationPublisherHeader').mockResolvedValue('fixture-proof');
  onTestFinished(() => { signer.mockRestore(); });
}

export async function startWorkflowWithSelectedFreshSession(input: Readonly<{
  mode: 'plain' | 'e2ee';
  lead: string;
  leadOwner: string;
  placement: 'participant' | 'pool';
  principal?: 'agent' | 'api';
  offline?: true;
}>) {
  await installPoolPublisherFixture();
  const requester = 'workflow-requester';
  const receiver = 'requesters-worker';
  const poolId = 'c7979cce-b129-49a7-878c-3a4b0765c230';
  const runId = randomUUID();
  const startedSessionId = `session-${runId}`;
  const directory = await projectDirectory();
  const { encryption, prepare: prepareRunKey, accountSecret } = await createDirectRunKeyFixture(input.mode, 1, requester);
  const { runCrypto, keyCensus } = await prepareRunKey(runId, 3);
  const credentials: StoredCredentials = { token: `header.${Buffer.from(JSON.stringify({ sub: requester })).toString('base64url')}.signature`,
    encryption: input.mode === 'e2ee' ? { type: 'legacy', secret: accountSecret } : null };
  const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: { agentTarget, connectedServices: null }, blocks: [step('launch')] };
  const launch = projectDiscussionModelParticipantLaunchV1({ agentTarget,
    executionTarget: { serverId: 'stable-home', machineId: receiver }, directory: { kind: 'path', path: directory } });
  const acceptedAuthorization: WorkflowAcceptedAuthorizationV1 = input.principal === 'agent'
    ? { ...authorization, principal: { kind: 'session', sessionId },
      machineDriveReach: { kind: 'machines', machineIds: [input.lead, 'agent-approved-alternate'] },
      machineDriveReachCallerMachineId: input.lead }
    : input.principal === 'api'
      ? { ...authorization, principal: { kind: 'api', accountId: requester, principalId: requester, credentialId: 'api-token' },
        externalActionExecutionAuthorization: ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'accepted-api-root', binding: {
          serverIdentityId: 'stable-home', accountId: requester, principalId: requester, credentialId: 'api-token',
          grant: API_TOKEN_FULL_GRANT_V1, custodianAccountId: input.leadOwner, machineId: input.lead,
          installationId: `${input.lead}-installation`, actionId: WORKFLOW_RUN_START_ACTION_ID_V1,
          requestId: 'accepted-api-start', requestEnvelopeDigest: 'a'.repeat(43), target: { kind: 'machine', machineId: input.lead },
        } }) }
      : authorization;
  const acceptedEnvelope = await sealDirectAccepted({ runId, directory, machineId: input.lead, accountId: requester, runCrypto,
    authorization: acceptedAuthorization,
    ...(input.placement === 'pool' ? { definition, newSessionPlacement: { kind: 'pool', homeId: 'stable-home', poolId } }
      : { definition: { ...definition,
        inputs: [{ name: 'chosen', valueType: 'json', required: true, inputType: { hostType: 'agentParticipant' } }],
        blocks: [step('launch', { execution: { participant: { kind: 'input', name: 'chosen' } } })],
      }, inputs: { chosen: { kind: 'model', launch } } }),
  });
  const kit = createWorkflowRunStorageTestkit({ runId, machineId: input.lead, accountId: requester,
    origin: { kind: 'direct' }, acceptedEnvelope, keyCensus });
  const destinationReads: string[] = [];
  const poolRequests: unknown[] = [];
  vi.mocked(axios.get).mockImplementation(async (url, options) => {
    const target = new URL(String(url)).pathname.match(/^\/v1\/machines\/([^/]+)$/)?.[1];
    if (!target) return await readSessionReadiness(String(url));
    destinationReads.push(target);
    expect(options?.headers?.Authorization).toBe(`Bearer ${credentials.token}`);
    const custodian = target === input.lead ? input.leadOwner : requester;
    return { status: 200, data: { machine: { id: target, kind: 'persistent', active: true, managedMachineRef: null,
      revokedAt: null, replacedByMachineId: null, access: { role: custodian === requester ? 'manage' : 'use',
        accessState: 'ready', resourceMode: 'plain', custodian: { accountId: custodian, displayName: 'Machine owner' } },
    } } };
  });
  vi.mocked(axios.post).mockImplementation(async (url, body, options) => {
    const automatic = String(url).endsWith('/v1/machines/pools/workflow-placement');
    if (!automatic && !String(url).endsWith('/v1/machines/pools/resolve')) return await writeSessionReadiness(String(url), body);
    poolRequests.push(body);
    expect(options?.headers?.Authorization).toBe(`Bearer ${credentials.token}`);
    // The worker has higher priority than the lead. Home intersects the
    // admitted Machines with this Pool's candidates before choosing.
    const placementInput = (automatic ? MachinePoolWorkflowPlacementInputV1Schema : MachinePoolResolveInputV1Schema).parse(body);
    const allowed = 'allowedMachineIds' in placementInput ? placementInput.allowedMachineIds : undefined;
    const selected = Array.isArray(allowed) ? [receiver, input.lead].find(id => allowed.includes(id)) : receiver;
    const result = selected
      ? { kind: 'resolved', poolId, machineId: selected, priorityTier: selected === receiver ? 0 : 1 }
      : { kind: 'unavailable', poolId, reason: 'no_available_machine' };
    return { status: 200, data: automatic ? { kind: 'selected', results: [result] } : result };
  });
  const prepareTarget = vi.fn(async () => ({ ok: true as const, preparedTarget: { ok: true as const, directory,
    directoryKind: 'path' as const, directoryCreationRequired: false, checkout: null } }));
  const openStartedSession = (machineId: string) => {
    const metadata = { machineId, path: directory, claudeSessionId: 'native-session',
      runtimeDescriptorV1: { v: 1, agentId: 'claude', agent: {} } };
    freshSessionRecords.set(startedSessionId, createSessionRecordFixture({ id: startedSessionId, active: true, machineId,
      encryptionMode: input.mode, metadata: input.mode === 'e2ee' ? encodeBase64(encryptLegacy(metadata, accountSecret)) : JSON.stringify(metadata),
      origin: { kind: 'run_step', runId }, workDepth: 1 }));
    return startedSessionId;
  };
  const remote = vi.fn<NonNullable<Parameters<typeof workflowDaemonProcess>[0]['remoteSessionStartup']>>(async request => {
    const progress = openRowProgress(kit, rowFor(kit, 'launch', runCrypto)!, runCrypto);
    expect(progress.workspace).toMatchObject({ descriptor: { machineId: receiver, directory }, sessionCreationKey: request.input.creationKey });
    if (input.offline) return await createWorkflowRemoteSessionStartup({
      cancel: async () => { throw new Error('startup cancellation was unexpected'); },
      accountId: requester,
      dispatch: async () => ({ ok: false, errorCode: 'machine_offline', error: 'Machine is offline', effectAttempted: false }),
      observe: async () => { throw new Error('unexpected_start_observation'); },
      discover: async () => { throw new Error('unexpected_start_discovery'); },
    })(request);
    return openStartedSession(request.input.executionTarget.machineId);
  });
  const local = vi.fn<WorkflowSessionStartup>(async () => ({ sessionId: openStartedSession(input.lead) }));
  const sessionInput = sessionInputBoundary({}, { sessionId: startedSessionId });
  const coordinate = workflowDaemonProcess({ storage: kit, directory, machineId: input.lead, accountId: requester, credentials, encryption,
    sessionInput, sessionStartup: local, remoteSessionStartup: remote, prepareFreshSessionTarget: prepareTarget });
  const outcome = await coordinate(toWorkflowClaimForCoordination({ protocol: 'v3', automation: null, accountCurrentness: encryption.witness,
    run: { id: runId, automationId: null, attempt: 0, leaseExpiresAt: Date.now() + 120_000, revision: kit.run().revision,
      origin: { kind: 'direct' }, triggerId: null, workflowAcceptedSnapshotEnvelope: acceptedEnvelope,
      machineAdmission: SocketRpcMachineAdmissionContextV1Schema.parse({ actorAccountId: requester, custodianAccountId: input.leadOwner,
        machineId: input.lead, installationId: `${input.lead}-installation`, role: input.leadOwner === requester ? 'manage' : 'use',
        encryptionMode: 'plain' }),
    } }));
  return { outcome, runId, receiver, poolId, destinationReads, poolRequests, prepareTarget, remote, local,
    startedSessionId, sessionInput, progress: openRowProgress(kit, rowFor(kit, 'launch', runCrypto)!, runCrypto) };
}

export function expectFreshSessionPlacementRefusal(refused: Awaited<ReturnType<typeof startWorkflowWithSelectedFreshSession>>, code: string) {
  expect(refused.progress.reason).toMatchObject({ code });
  expect(refused.outcome.state).toMatch(/^(failed|interrupted)$/);
  expect(refused.progress.workspace).toBeUndefined();
  expect(refused.progress.execution).toBeUndefined();
  expect(refused.destinationReads).not.toContain(refused.receiver);
  expect(refused.poolRequests).toEqual([]);
  expect(refused.prepareTarget).not.toHaveBeenCalled();
  expect(refused.local).not.toHaveBeenCalled();
  expect(refused.remote).not.toHaveBeenCalled();
  expect(refused.sessionInput.enqueue).not.toHaveBeenCalled();
}

export const omissionDefinition = (blocks: WorkflowDefinitionV1['blocks']): WorkflowDefinitionV1 => ({
  version: 1, inputs: [], defaults: retainedConversationDefaults(), blocks,
});

type OmissionRepairRun = Readonly<{
  runId: string;
  storage: WorkflowRunStorageTestkit;
  coordinate: (attempt: number, signal?: AbortSignal) => ReturnType<ReturnType<typeof workflowDaemonProcess>>;
  owner: ReturnType<typeof createWorkflowRunActionOwner>;
  context: ActionExecutorContext;
  executor: ReturnType<typeof createActionExecutor>;
  edit: (expectedRevision: number, next: WorkflowDefinitionV1) => Promise<ActionExecuteResult>;
  read: () => Promise<ActionExecuteResult>;
}>;

export async function startRunForOmissionRepair(
  definition: WorkflowDefinitionV1,
  options: Pick<Parameters<typeof workflowDaemonProcess>[0], 'sessionInput' | 'action' | 'readLaunchProfile' | 'sessionStartup'>,
  readWorkflowDefinition?: Parameters<typeof sealDirectAccepted>[0]['readWorkflowDefinition'],
  afterStore?: (operation: Parameters<WorkflowRunStorageTestkit['execute']>[0]) => void | Promise<void>,
  observeRecovery?: Parameters<typeof createWorkflowRunActionOwner>[0]['observeRecovery'],
  accounts?: Readonly<{ starter: string; editor: string; approvedStart?: Parameters<typeof sealDirectAccepted>[0]['approvedOperation']; originSession?: true }>,
  hasCleanup?: true,
): Promise<OmissionRepairRun> {
  const runId = randomUUID();
  const directory = await projectDirectory();
  const starter = accounts?.starter ?? accountId;
  const editor = accounts?.editor ?? accountId;
  const acceptedEnvelope = await sealDirectAccepted({ runId, directory, definition, readWorkflowDefinition, accountId: starter,
    ...(accounts?.approvedStart ? { originPolicy: { startApprovedBy: { accountId: starter } },
      actionRequestAttributionV1: { requestRef: 'initial-workflow-start', origin: null,
        persona: { serverId: 'server-1', sessionId }, requester: { serverId: 'server-1', accountId: starter } },
      approvedOperation: accounts.approvedStart,
      authorization: { ...authorization, principal: { kind: 'session' as const, sessionId } } }
      : accounts ? { ...(accounts.originSession ? { originPolicy: { actionPolicy: { surface: 'ui', authority: 'account_automation' } } } : {}),
        authenticatedStarterV1: { requestRef: 'initial-workflow-start', requester: { serverId: 'server-1', accountId: starter } } } : {}),
    ...(accounts?.originSession ? { deliverResult: true } : {}),
  });
  const storage = createWorkflowRunStorageTestkit({ runId, machineId, accountId: starter, origin: { kind: 'direct' }, acceptedEnvelope, hasCleanup });
  let submitRevision: ((input: WorkflowRunRevisionAdmittedSubmissionV1) => Promise<WorkflowRunUpdateResultV1>) | undefined;
  const host = { ...storage, execute: async (...args: Parameters<typeof storage.execute>) => {
    if (args[0].operation === 'run-revisions.submit') {
      const { runId: editedRunId, requestId, revisionRecord } = args[0];
      const request = WorkflowRunRevisionSubmissionV1Schema.parse({ runId: editedRunId, requestId, revisionRecord });
      if (!submitRevision) throw new Error('Coordinator has not registered for Run edits');
      return await submitRevision({ ...request, editedAtMs: 42, editorAccountId: editor });
    }
    const result = await storage.execute(...args);
    await afterStore?.(args[0]);
    return result;
  } };
  const owner = createWorkflowRunActionOwner({
    resolveAccountId: async () => accountId, storage: host, definitions: unexpectedWorkflowDefinitions(),
    resolveEncryption: async () => ({ kind: 'available', witness: currentness }), observeRecovery,
    ...(accounts?.originSession ? { resolveAgentStartContext: async () => ({
      caller: { kind: 'session' as const, sessionId, starterDepth: 0, turnDepth: 0 },
      baseline: { machineId, directory, configuration: { agentTarget, permissionMode: 'safe-yolo' as const } },
      roles: {}, callerPermissionCeiling: 'safe-yolo' as const, ledSubtreeSessionIds: [], workDepthLimit: 4,
    }) } : {}),
    doesImmediateEligibleStepTargetSession: doesWorkflowImmediateEligibleStepTargetSession,
  });
  const executor = createActionExecutor({
    ...createUnavailableActionTransportDeps(),
    workflowAction: createWorkflowActionExecutor({
      isWorkflowFeatureEnabled: async () => true, definitions: unexpectedWorkflowDefinitions(), runs: owner,
    }),
  });
  const context = { surface: 'cli', authority: 'account_automation', callerPermissionMode: 'safe-yolo',
    ...(accounts ? { runtimeAccountId: editor } : {}),
    externalActionTarget: { kind: 'machine', machineId, project: { machineId, directory } } } as const;
  const coordinate = (attempt: number, signal?: AbortSignal) =>
    workflowDaemonProcess({ directory, storage: host, accountId: starter, readWorkflowDefinition,
      ...(accounts ? { credentials: { token: 'starter-token', encryption: null } } : {}), ...options })({
      runId, attempt, expectedRevision: storage.run().revision, accountCurrentness: currentness,
      acceptedEnvelope, signal, ...(accounts ? { machineAdmission: {
        actorAccountId: starter, custodianAccountId: accountId, machineId, installationId: 'fixture-installation',
        role: 'use' as const, encryptionMode: 'plain' as const,
      } } : {}), registerRunRevisionSubmission: submit => { submitRevision = submit; },
    });
  return { runId, storage, coordinate, owner, context, executor,
    edit: (expectedRevision: number, next: WorkflowDefinitionV1) => executor.execute(ActionIdSchema.parse('workflow.run.update'),
      { runId, requestId: `omission-repair-${expectedRevision}`, expectedRevision, definition: next }, context),
    read: () => executor.execute(ActionIdSchema.parse('workflow.run.get'), { runId, includeEditableSteps: true }, context),
  };
}

export function holdOmissionTurn(id: string, failures: Parameters<typeof sessionInputBoundary>[0] = {}) {
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  return { started, release, input: sessionInputBoundary(failures, { onObserve: async localId => {
    if (localId === id) { started.resolve(); await release.promise; }
  } }) };
}

export const insertedAgentInput = {
  kind: 'result', producer: { blockId: 'source', scope: { kind: 'current' } }, path: [],
} satisfies WorkflowValueReference;

export const heldRoleCase = { engineKind: 'Role' as const, clearModel: false, donorHasModel: false, startedWithoutModel: false };
