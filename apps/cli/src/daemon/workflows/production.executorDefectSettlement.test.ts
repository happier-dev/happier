import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { AxiosError, type AxiosResponse } from 'axios';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import nacl from 'tweetnacl';
import { createAccountScopedCryptoMaterialSnapshotV1 } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { WORKFLOW_RUN_CIPHERTEXT_PREFIX } from '@happier-dev/protocol/workflows/workflowStoredContentV1';
import fastify from 'fastify';
import {
  ActionIdSchema,
  AutomationRunCauseSchema,
  WorkflowDefinitionV1Schema,
  createActionExecutor,
  createWorkflowAccountRunActionOwner,
  materializeWorkflowAcceptedSnapshotV1,
  openWorkflowProgressSnapshotV1,
  parseWorkflowStoredContentEnvelopeV1,
  sealWorkflowAcceptedSnapshotStoredEnvelopeV1,
  serializeWorkflowStoredContentEnvelopeV1,
  type JsonValue,
  type WorkflowRunStorageOperation,
} from '@happier-dev/protocol';
import { actionSpecToActionDefinitionV1, freezeWorkflowActionContractV1 } from '@happier-dev/protocol/actions/actionCatalog';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { isWorkflowActionApprovalInvocationV1 } from '@happier-dev/protocol/workflows/workflowRunStorageV1';
import { INTERNAL_TASK_CREATE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/internalTaskActionIdsV1';
import { executeInternalTaskAction, type AccountJsonKvCollectionPort } from '@happier-dev/protocol/todos/todoActionOperationsV1';
import { WorkflowActionOutputSchemasV1 } from '@happier-dev/protocol/workflows/actionsV1';
import { executeClaimedRun, type ClaimableRunPayload } from '@/daemon/automation/automationRunExecutor';
import { BROWSER_VIEW_OPEN_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIdsBrowser';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { createHostActionOperationRuntime } from '@/daemon/actionOperations/createHostActionOperationRuntime';
import { registerAccountHomeHttp } from '@/session/actions/widgetApproval.testkit';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { WORKFLOW_CANCEL_REQUESTED_ABORT_REASON, type WorkflowActionExecutor } from './coordinator';
import { createProductionDaemonWorkflowRuntime } from './daemonRuntime';
import { WORKFLOW_RUN_STORAGE_HTTP_PATH } from './workflowRunStorageClient';
import type { EnrolledRunAdmission } from './heldWorkflowAction';
import { createProductionWorkflowRunCoordinator } from './production';
import { buildWorkflowActionContext } from './workflowActionContext';
import { createPlainWorkflowRunKeyCensusFixture, createWorkflowRunStorageTestkit, type WorkflowRunStorageTestkitOperation } from './workflowRunStorage.testkit';

const accountId = 'account-fin-defect';
const machineId = 'machine-fin-defect';
const workspaceDir = tmpdir();
const encryption = {
  witness: { mode: 'plain' as const, version: 1, contentKeyFingerprint: null },
};

async function materializeWorkflow(params: Readonly<{
  runId: string;
  blocks: readonly Record<string, unknown>[];
  inputs?: readonly Record<string, unknown>[];
  inputValues?: Readonly<Record<string, JsonValue>>;
  finalOutput?: Record<string, unknown>;
}>) {
  const definition = WorkflowDefinitionV1Schema.parse({
    version: 1,
    inputs: params.inputs ?? [],
    defaults: {},
    blocks: params.blocks,
    ...(params.finalOutput ? { finalOutput: params.finalOutput } : {}),
  });
  const materialized = await materializeWorkflowAcceptedSnapshotV1({
    definition,
    context: {
      source: { kind: 'inline' },
      inputs: params.inputValues ?? {},
      machineId,
      executionTarget: { kind: 'session' },
      workspaceTarget: {
        project: { machineId, directory: workspaceDir, checkoutRootPath: workspaceDir },
      },
      origin: { kind: 'direct' },
      authorization: { principal: { kind: 'host' } },
    },
    admission: { kind: 'user' },
    effects: {
      resolveTargetAvailability: async () => true,
      readActionContract: async (id) =>
        freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(ActionIdSchema.parse(id)))),
    },
  });
  if (!materialized.ok) throw new Error(materialized.error.code);
  const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
    mode: 'plain',
    binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId: params.runId },
    acceptedSnapshot: materialized.snapshot,
  }));
  return { definition, snapshot: materialized.snapshot, acceptedEnvelope };
}

function makeActionExecution(executor: ReturnType<typeof createActionExecutor>) {
  return {
    credentials: {
      token: 'token',
      encryption: { type: 'legacy' as const, secret: new Uint8Array(32).fill(1) },
    },
    serverId: 'server-fin-defect',
    machineAdmissionTransport: vi.fn() as never,
    resolveExistingSessionConversation: async () => null,
    detachedRun: {
      actionExecutor: executor as never,
      resolveSessionConversation: async () => null,
    } as never,
    action: {
      executor,
      buildContext: async () => ({
        surface: 'cli' as const,
        authority: 'account_automation' as const,
        callerPermissionMode: 'yolo' as const,
      }),
      observeRun: async () => { throw new Error('unexpected run observation'); },
    },
  };
}

function makeCoordinator(params: Readonly<{
  storage: Pick<ReturnType<typeof createWorkflowRunStorageTestkit>, 'execute' | 'observeChanges'>;
  executor: ReturnType<typeof createActionExecutor>;
  enrolledRunAdmission?: EnrolledRunAdmission;
  action?: Partial<WorkflowActionExecutor>;
  resolveAccountEncryption?: Parameters<typeof createProductionWorkflowRunCoordinator>[0]['resolveAccountEncryption'];
}>) {
  const execution = makeActionExecution(params.executor);
  return createProductionWorkflowRunCoordinator({
    token: 'token',
    accountId,
    machineId,
    storage: params.storage,
    execution: {
      ...execution,
      ...(params.action ? { action: { ...execution.action, ...params.action } } : {}),
      ...(params.enrolledRunAdmission ? {
        enrolledRunAdmission: params.enrolledRunAdmission,
        sessionStartup: async () => { throw new Error('No Session should be started by this Code step'); },
      } : {}),
    },
    resolveControllerContext: async () => ({
      surface: 'cli',
      authority: 'account_automation',
      callerPermissionMode: 'yolo',
    }),
    resolveAccountEncryption: params.resolveAccountEncryption ?? (async () => ({ kind: 'available', witness: encryption.witness })),
    isAcceptedAuthorizationCurrent: async () => true,
    workspaceScm: {
      realizeWorktree: async () => { throw new Error('unexpected worktree'); },
      inspectLocation: async () => ({
        inspection: { rootPath: workspaceDir, isGitRepository: true, isWorktree: false, branch: 'main', committedRevision: 'abc' },
        canonicalPath: workspaceDir,
      }),
      verifyRecordedWorkspace: async () => 'available',
    },
  });
}

describe('Workflow claims with unreadable encrypted programs', () => {
  it.each([
    { fault: 'damaged', reason: 'content_unavailable', progress: 'checkpoint' },
    { fault: 'unknown shape', reason: 'history_not_readable', progress: 'root' },
    { fault: 'erased Run key', reason: 'history_not_readable', progress: 'checkpoint' },
    { fault: 'waiting for a key', reason: undefined, progress: 'checkpoint' },
    { fault: 'damaged checkpoint', reason: 'content_unavailable', progress: 'checkpoint' },
    { fault: 'Home rejected the stored envelope', reason: 'content_unavailable', progress: 'checkpoint' },
  ] as const)('reports $fault after $progress only when permanent', async ({ fault, reason, progress }) => {
    const attempt = 2;
    const runId = '00000000-0000-4000-8000-00000000f006';
    const { snapshot } = await materializeWorkflow({ runId, blocks: [{ kind: 'action', id: 'list', actionId: 'machines.list', input: {} }] });
    const runDataKey = new Uint8Array(32).fill(2);
    const secret = new Uint8Array(32).fill(7);
    const randomBytes = (size: number) => new Uint8Array(size).fill(3);
    const contentRoot = deriveAccountContentRootV2(secret);
    const material = createAccountScopedCryptoMaterialSnapshotV1({
      accountEncryptionMode: 'e2ee', material: { type: 'legacy', secret, contentRoot },
    });
    const witness = { mode: 'e2ee' as const, version: 1, contentKeyFingerprint: 'a'.repeat(64) };
    const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
      mode: 'e2ee', runDataKey, randomBytes,
      binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId }, acceptedSnapshot: snapshot,
    }));
    const nonce = randomBytes(nacl.secretbox.nonceLength);
    const unknownPayload = nacl.secretbox(new TextEncoder().encode('{"v":1}'), nonce, runDataKey);
    const envelope = fault === 'damaged' ? '{'
      : fault === 'unknown shape' ? JSON.stringify({
        t: 'encrypted', c: WORKFLOW_RUN_CIPHERTEXT_PREFIX + encodeBase64(new Uint8Array([...nonce, ...unknownPayload])),
      })
      : acceptedEnvelope;
    const wrapped = encodeBase64(sealEncryptedDataKeyEnvelopeV1({
      suite: 'self', purpose: 'workflow-run', contentRoot, dataKey: runDataKey, randomBytes,
    }));
    const keyCensus = {
      ...createPlainWorkflowRunKeyCensusFixture({ accountId, runId }),
      encryptionMode: 'e2ee' as const, ownerAccountCurrentness: witness,
      dataEncryptionKey: fault === 'erased Run key' ? null : wrapped,
      callerDataEncryptionKey: fault === 'erased Run key' || fault === 'waiting for a key' ? null : wrapped,
    };
    const cause = AutomationRunCauseSchema.parse({ kind: 'manual', invokedAt: Date.now() });
    const automationId = '00000000-0000-4000-8000-00000000f007';
    const origin = { kind: 'automation' as const, automationId, cause };
    const storage = createWorkflowRunStorageTestkit({
      accountId, runId, machineId, origin, state: 'claimed', acceptedEnvelope: envelope, keyCensus,
    });
    const machinesList = vi.fn(async () => ({ items: [] }));
    const coordinate = makeCoordinator({
      resolveAccountEncryption: async () => ({ kind: 'available', witness, material }),
      executor: createActionExecutor({ machinesList }),
      storage: {
        ...storage,
        execute: async (operation, options) => {
          if (fault === 'Home rejected the stored envelope' && operation.operation === 'get' && operation.projection === undefined) {
            throw { isAxiosError: true, response: { status: 409, data: { error: 'content_unavailable' } } };
          }
          const result = await storage.execute(operation, options);
          if (operation.operation === 'get' && operation.projection === undefined && result && typeof result === 'object') {
            return progress === 'checkpoint' ? { ...result, checkpointEnvelope: '{' } : { ...result, rootProgress: {} };
          }
          return result;
        },
      },
    });
    const failRun = vi.fn(async () => {});
    const disposition = await executeClaimedRun({
      machineId, heartbeatMs: 60_000, leaseDurationMs: 120_000,
      claimed: { protocol: 'v3', accountCurrentness: witness, automation: {
        id: automationId, name: 'Unreadable', enabled: true, workflowDefinitionId: null, scopeSessionId: null,
      }, run: {
        id: runId, automationId, triggerId: null, recipeKind: 'workflow-v2', attempt, revision: 0,
        leaseExpiresAt: Date.now() + 60_000, executionInputEnvelope: '{}', automationEvidenceEnvelope: null,
        workflowAcceptedSnapshotEnvelope: envelope, cause, resultDelivery: { kind: 'none' },
      } },
      claimClient: { heartbeatRun: async () => Date.now() + 60_000, failRun },
      coordinateWorkflowRun: coordinate,
    });
    expect(machinesList).not.toHaveBeenCalled();
    if (reason === undefined) {
      expect(failRun).not.toHaveBeenCalled();
    } else {
      expect(failRun).toHaveBeenCalledExactlyOnceWith({
        protocol: 'v3', runId, machineId, attempt, accountCurrentness: witness,
        errorCode: reason, errorDetailEnvelope: null,
      });
      expect(disposition.custodySettled).toBe(false);
    }
  });
});

describe('Workflow code/finish production execution and deterministic executor defect settlement', () => {
  it.each([
    { control: 'cancel', reply: 'dispatched', recovered: 'cancelled' },
    { control: 'cancel', reply: 'cancelled', recovered: 'cancelled' },
    { control: 'cancel', reply: 'browser_open_failed', recovered: 'failed' },
    { control: 'cancel', reply: 'browser_effect_unknown', recovered: 'outcome_uncertain' },
    { control: 'pause', reply: 'dispatched', recovered: 'completed' },
  ] as const)('handles $control during a claimed Browser Action returning $reply', async ({
    control, reply, recovered,
  }) => {
    const runId = '00000000-0000-4000-8000-00000000f005';
    const { acceptedEnvelope } = await materializeWorkflow({ runId, blocks: [
      { kind: 'action', id: 'before', actionId: 'machines.list', input: {} },
      { kind: 'action', id: 'open', actionId: BROWSER_VIEW_OPEN_ACTION_ID_V1, input: Object.fromEntries(Object.entries({
        kind: 'openView', platform: 'web', engineOverride: 'managed', commandId: 'open-command',
        browserSessionId: 'browser-stop', viewId: 'view-stop',
        target: { kind: 'externalUrl', targetId: 'local-page', url: 'https://example.test/' },
      }).map(([field, value]) => [field, { kind: 'literal', value }])) },
      { kind: 'action', id: 'after', actionId: 'machines.list', input: {} },
    ] });
    const storage = createWorkflowRunStorageTestkit({ accountId, runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope });
    const entered = Promise.withResolvers<AbortSignal | undefined>();
    const finish = Promise.withResolvers<void>();
    const stop = new AbortController();
    const operations = createHostActionOperationRuntime({
      machineId, resolveAccountId: async () => accountId, generateOperationId: () => 'native-open',
    });
    const page = vi.fn(async (signal: AbortSignal | undefined) => {
      entered.resolve(signal);
      await finish.promise;
      if (reply === 'cancelled' || reply === 'browser_open_failed') {
        return { ok: false as const, errorCode: reply, error: reply };
      }
      return { ok: true as const, result: reply === 'browser_effect_unknown'
        ? { v: 1, commandId: 'open-command', status: 'failed', adapterKind: 'chromiumSidecar',
          completion: 'unknown', error: { code: 'adapter_unavailable', message: 'Page effect unknown' } }
        : { v: 1, commandId: 'open-command', status: 'dispatched', adapterKind: 'chromiumSidecar', events: [] } };
    });
    const browser: NonNullable<Parameters<typeof createActionExecutor>[0]['runtimeActionExecute']> =
      async ({ actionId, input, context }) => {
        if (!context.actionRequestId) throw new Error('Claim did not assign a Browser Action request ID');
        const result = await operations.observeExecution({ actionId, input, actionRequestId: context.actionRequestId,
          rpcContext: context, execute: () => page(context.signal) });
        return result.ok ? result.result : result;
      };
    const list = vi.fn(async () => ({ items: [] }));
    const executor = createActionExecutor({ runtimeActionExecute: browser, machinesList: list });
    const coordinate = makeCoordinator({ storage, executor, action: { buildContext: async execution => ({
      ...buildWorkflowActionContext(execution), bypassApprovals: true,
    }) } });
    const owner = createWorkflowAccountRunActionOwner({ resolveAccountId: async () => accountId, storage,
      definitions: { get: async () => { throw new Error('unexpected definition read'); } },
      resolveEncryption: async () => ({ kind: 'available', witness: encryption.witness }),
      normalizeAbsolutePath: path => path,
      randomBytes: () => { throw new Error('plain account does not need keys'); },
    });
    const running = executeClaimedRun({
      machineId, signal: stop.signal, heartbeatMs: 60_000, leaseDurationMs: 120_000,
      claimed: { protocol: 'v3', accountCurrentness: encryption.witness, automation: null, run: {
        id: runId, automationId: null, origin: { kind: 'direct' }, triggerId: null, attempt: 0, revision: 0,
        leaseExpiresAt: Date.now() + 60_000, workflowAcceptedSnapshotEnvelope: acceptedEnvelope,
      } },
      claimClient: { heartbeatRun: async ({ leaseDurationMs }) => Date.now() + leaseDurationMs,
        failRun: async () => { throw new Error('unexpected claim failure'); } },
      coordinateWorkflowRun: claim => coordinate({ ...claim, storageSignal: new AbortController().signal }),
    });
    const actionRow = () => storage.rows().find(row => row.index.sequence === '2');
    try {
      const actionSignal = await Promise.race([entered.promise,
        running.then(() => { throw new Error('Claim ended before it called the Browser Action'); })]);
      expect(actionRow()?.index.lifecycle).toBe('admitting');
      await owner.execute({
        actionId: control === 'cancel' ? 'workflow.run.cancel' : 'workflow.run.pause',
        input: { runId, expectedRevision: storage.run().revision },
        context: { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
          runtimeAccountId: accountId, callerPermissionMode: 'yolo' },
      });
      if (control === 'cancel') {
        expect(actionRow()?.index.lifecycle).toBe('cancel_requested');
        stop.abort(WORKFLOW_CANCEL_REQUESTED_ABORT_REASON);
        expect(actionSignal?.aborted).toBe(true);
      } else {
        expect(actionSignal?.aborted).toBe(false);
      }
    } finally {
      finish.resolve();
      await running;
    }

    const recoverable = reply !== 'dispatched';
    expect(actionRow()?.index.lifecycle).toBe(recoverable ? 'cancel_requested' : recovered);
    expect(storage.run()).toMatchObject({ state: control === 'cancel' ? 'cancelled' : 'paused',
      workflowCustodyState: recoverable || control === 'pause' ? 'pending' : 'settled' });
    if (recoverable) {
      await operations.handlers.getV2({ operationId: 'native-open', waitForTerminal: true });
      const home = 'http://127.0.0.1:43188';
      const serverId = 'server-fin-defect';
      const app = fastify();
      registerAccountHomeHttp(app, { accountId, serverId });
      app.post(WORKFLOW_RUN_STORAGE_HTTP_PATH, async request => {
        const operation = request.body as WorkflowRunStorageTestkitOperation;
        return operation.operation === 'recovery.list'
          ? { candidates: storage.run().workflowCustodyState === 'pending' ? [{ run: storage.run(), parentAttempt: 0 }] : [] }
          : await storage.execute(operation);
      });
      onTestFinished(() => app.close());
      await app.ready();
      onTestFinished(installAxiosFastifyAdapter({ app, origin: home }));
      await runWithServerHttpBaseUrl(home, async () => {
        const runtime = createProductionDaemonWorkflowRuntime({ credentials: { token: 'token', encryption: null }, accountId, serverId });
        const recover = runtime.createRecoveryForMachine({
          machineId, machineAdmissionTransport: async () => { throw new Error('Recovery must not admit new work'); },
          machineActionDirectTargetTransport: { machineId, invoke: async (method, request) => {
            if (method === 'actionOperation.list.v2') return await operations.handlers.listV2(request);
            if (method === 'actionOperation.get.v2') return await operations.handlers.getV2(request);
            throw new Error('Unexpected native Action RPC: ' + method);
          } },
        });
        await recover('control');
      });
      expect(actionRow()?.index.lifecycle).toBe(recovered);
      expect(storage.run()).toMatchObject({ state: 'cancelled', workflowCustodyState: 'settled' });
    }
    expect(storage.rows().find(row => row.index.sequence === '1')?.index.lifecycle).toBe('completed');
    expect(page).toHaveBeenCalledTimes(1);
    expect(list).toHaveBeenCalledTimes(1);
  });

  it('omits a scoped terminal report when the kept Session read fails', async () => {
    const sessionId = 'asking-session';
    const runId = '00000000-0000-4000-8000-00000000f014';
    const { snapshot } = await materializeWorkflow({
      runId, blocks: [{ kind: 'code', id: 'value', code: 'return 1;', timeoutMs: 10_000, input: [] }],
    });
    if (snapshot.origin?.kind !== 'direct') throw new Error('Expected a direct-origin Workflow fixture');
    const homeDir = await mkdtemp(join(tmpdir(), 'workflow-scoped-report-'));
    vi.stubEnv('HAPPIER_HOME_DIR', homeDir);
    vi.resetModules();
    try {
      const { configuration } = await import('@/configuration');
      const { resolveReleaseRingScopedBasename } = await import('@/cli/runtime/publicReleaseChannel');
      const { sealScopedWorkflowOriginReport } = await import('./sealScopedWorkflowOriginReport');
      await mkdir(join(homeDir, 'tmp'), { recursive: true });
      // A file where the kept Session directory belongs makes the real read reject.
      await writeFile(join(homeDir, 'tmp', resolveReleaseRingScopedBasename('daemon-scoped-sessions',
        configuration.publicReleaseRing)), '');
      const input = {
        home: { token: 'fixture', serverId: 'home', serverHttpBaseUrl: 'http://home.test', installationId: 'installation' },
        accountId, accepted: { ...snapshot, origin: { ...snapshot.origin, originSessionId: sessionId } },
        run: { id: runId, state: 'succeeded', attentionRequired: false }, revision: 1,
      } as const;
      await expect(sealScopedWorkflowOriginReport(input)).resolves.toBeUndefined();
      const controller = new AbortController();
      const cancel = new Error('Run cancelled');
      controller.abort(cancel);
      await expect(sealScopedWorkflowOriginReport({ ...input, signal: controller.signal })).rejects.toBe(cancel);
    } finally {
      vi.unstubAllEnvs();
      vi.resetModules();
      await rm(homeDir, { recursive: true, force: true });
    }
  });

  it('offers Retry after a Task plan write commits but loses its reply, and saves only one plan', async () => {
    const runId = '00000000-0000-4000-8000-00000000f013';
    const actionId = INTERNAL_TASK_CREATE_ACTION_ID_V1;
    const { acceptedEnvelope } = await materializeWorkflow({ runId, blocks: [{ kind: 'action', id: 'save-plan',
      actionId, input: { plan: { kind: 'literal', value: { kind: 'workflow', title: 'Release checklist',
        tasks: [{ id: 'check', title: 'Check the logs' }] } } } }] });
    const rows = new Map<string, { key: string; version: number; value: unknown }>();
    let commits = 0;
    const port: AccountJsonKvCollectionPort = {
      read: async key => rows.get(key) ?? { version: -1, value: null },
      list: async prefix => [...rows.values()].filter(row => row.key.startsWith(prefix)),
      mutate: async mutations => {
        const saved = mutations.map(row => ({ ...row, version: row.version + 1 }));
        for (const row of saved) rows.set(row.key, row);
        commits += 1;
        if (commits === 1) throw new Error('transport disconnected after commit');
        return { success: true, results: saved };
      },
    };
    const executor = createActionExecutor({
      internalTaskAction: async ({ input, context }) => {
        const admitted = context.workflowPlanSave;
        if (!admitted) throw new Error('Missing admitted plan origin');
        return await executeInternalTaskAction({ actionId, input, scope: { serverId: 'server-fin-defect',
          accountId: admitted.requesterAccountId }, workflowPlanOrigin: admitted.origin, port,
          requireCurrent() {}, createId: () => { throw new Error('Expected stable Task IDs'); } });
      },
    });
    const storage = createWorkflowRunStorageTestkit({ accountId, runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope });
    const coordinate = makeCoordinator({ storage, executor, action: { buildContext: async () => ({
      surface: 'cli', authority: 'account_automation', callerPermissionMode: 'yolo',
      actionsSettings: ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: { [actionId]: ['agent'] } }),
    }) } });
    const claim = (attempt: number) => coordinate({ runId, attempt, expectedRevision: storage.run().revision,
      acceptedEnvelope, accountCurrentness: encryption.witness });
    expect(await claim(0)).toMatchObject({ state: 'interrupted', reason: 'task_storage_unavailable' });
    const failed = storage.rows().find(row => row.index.lifecycle === 'failed' && row.index.parentRecordId !== null);
    if (!failed) throw new Error('Missing failed Task plan invocation');
    const owner = createWorkflowAccountRunActionOwner({
      storage, resolveAccountId: async () => accountId,
      resolveEncryption: async () => ({ kind: 'available', witness: encryption.witness }),
      definitions: { get: async () => { throw new Error('Expected an admitted Workflow'); } },
      normalizeAbsolutePath: path => path,
      randomBytes: () => { throw new Error('Plain account does not need keys'); },
    });
    const context = { surface: 'ui', authority: 'present_user', callerPermissionMode: 'yolo' } as const;
    const detail = WorkflowActionOutputSchemasV1['workflow.run.invocations.get'].parse(await owner.execute({
      actionId: 'workflow.run.invocations.get', input: { runId, invocationId: failed.index.id }, context,
    })).invocation;
    const retry = detail.recoveryAvailability?.retry;
    if (retry?.kind !== 'available') throw new Error(`Retry unavailable: ${retry?.reason ?? 'missing'}`);
    await expect(owner.execute({ actionId: 'workflow.run.invocations.retry', context,
      input: { runId, expectedRevision: storage.run().revision, invocation: { recordId: failed.index.id },
        causalInvocationIds: retry.causalInvocationIds, conversation: 'fresh_agent', input: { kind: 'original' } },
    })).resolves.toMatchObject({ disposition: 'accepted' });
    await storage.execute({ operation: 'transition', runId, parentAttempt: 1, state: 'claimed',
      expectedRevision: storage.run().revision, checkpointEnvelope: storage.checkpointEnvelope()! });
    expect(await claim(1)).toMatchObject({ state: 'succeeded' });
    expect(commits).toBe(1);
    expect([...rows.keys()].filter(key => key.startsWith('todo.') && key !== 'todo.index')).toHaveLength(2);
  });

  it('runs a plain Code step on a Full computer carrying a guest Run', async () => {
    const runId = '00000000-0000-4000-8000-00000000f009';
    const { acceptedEnvelope } = await materializeWorkflow({
      runId,
      blocks: [{ kind: 'code', id: 'value', code: 'return { value: 1 };', timeoutMs: 10_000, input: [] }],
      finalOutput: { kind: 'result', producer: { blockId: 'value', scope: { kind: 'current' } }, path: [] },
    });
    const storage = createWorkflowRunStorageTestkit({ accountId, runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope });
    const executor = createActionExecutor({
      readActionsSettings: () => ActionsSettingsV1Schema.parse({
        v: 1, approvalWaivedSurfaces: { 'machines.command.run': ['cli'] },
      }),
    });
    const coordinate = makeCoordinator({
      storage, executor, enrolledRunAdmission: {
        pressed: { runId, accountCurrentness: encryption.witness },
        machineAdmission: { actorAccountId: accountId, custodianAccountId: 'computer-owner', machineId,
          installationId: 'full-installation', role: 'use', encryptionMode: 'plain' },
        verifyMachineAdmissionCurrent: async () => true,
      },
    });

    await expect(coordinate({ runId, attempt: 0, expectedRevision: 0, acceptedEnvelope,
      accountCurrentness: encryption.witness })).resolves.toMatchObject({ state: 'succeeded', finalOutput: { value: 1 } });
  });

  it.each(['allow', 'deny'] as const)('uses the guest Run’s recorded answer (%s) before launching Code', async decision => {
    const runId = '00000000-0000-4000-8000-00000000f012';
    const { acceptedEnvelope } = await materializeWorkflow({
      runId,
      blocks: [{ kind: 'code', id: 'value', code: 'return { value: 1 };', timeoutMs: 10_000, input: [] }],
      finalOutput: { kind: 'result', producer: { blockId: 'value', scope: { kind: 'current' } }, path: [] },
    });
    const storage = createWorkflowRunStorageTestkit({ accountId, runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope });
    const coordinate = makeCoordinator({
      storage, executor: createActionExecutor({}),
      enrolledRunAdmission: {
        pressed: { runId, accountCurrentness: encryption.witness },
        machineAdmission: { actorAccountId: accountId, custodianAccountId: 'computer-owner', machineId,
          installationId: 'full-installation', role: 'use', encryptionMode: 'plain' },
        verifyMachineAdmissionCurrent: async () => true,
      },
    });
    const run = () => coordinate({ runId, attempt: 0, expectedRevision: storage.run().revision,
      acceptedEnvelope, accountCurrentness: encryption.witness });

    await expect(run()).resolves.toMatchObject({ state: 'waiting_for_review' });
    const hold = storage.rows().find(row => isWorkflowActionApprovalInvocationV1(row.index));
    expect(hold?.index.lifecycle).toBe('waiting_for_review');
    if (!hold) throw new Error('Missing Code approval');
    expect(storage.rowById(hold.index.parentRecordId!)?.index.lifecycle).toBe('pending');

    const owner = createWorkflowAccountRunActionOwner({ resolveAccountId: async () => accountId, storage,
      definitions: { get: async () => { throw new Error('unexpected definition read'); } },
      resolveEncryption: async () => ({ kind: 'available', witness: encryption.witness }),
      normalizeAbsolutePath: path => path,
      randomBytes: () => { throw new Error('plain account does not need keys'); },
    });
    await owner.execute({
      actionId: 'workflow.run.invocations.complete_review',
      input: { runId, invocation: { recordId: hold.index.id }, expectedContentRevision: hold.index.contentRevision,
        mode: 'use_result', value: decision },
      context: { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
        runtimeAccountId: accountId, callerPermissionMode: 'yolo' },
    });
    await expect(run()).resolves.toMatchObject(decision === 'allow'
      ? { state: 'succeeded', finalOutput: { value: 1 } }
      : { state: 'failed', reason: 'approval_rejected' });
    expect(storage.rows().filter(row => isWorkflowActionApprovalInvocationV1(row.index))).toHaveLength(1);
  });

  it.each([
    ['search', `tools.search({ source: 'fixture' })`],
    ['describe', `tools.describe({ source: 'fixture', tool: 'owner_tool' })`],
    ['call', `tools.call({ source: 'fixture', tool: 'owner_tool', args: {} })`],
  ])('reports MCP unavailability for %s in a pressed Code step', async (_operation, expression) => {
    const runId = '00000000-0000-4000-8000-00000000f010';
    const ownerOnlyTool = { source: 'fixture', name: 'owner_tool', description: 'Owner tool' };
    const openOwnerBroker = vi.fn(async () => ({
      bridge: {
        list: async () => ({ tools: [ownerOnlyTool], warnings: [] }),
        call: async () => { throw new Error('No MCP tool should be called'); },
      },
    }));
    const { acceptedEnvelope } = await materializeWorkflow({
      runId,
      blocks: [{ kind: 'code', id: 'list-tools', code: `return await ${expression};`,
        timeoutMs: 10_000, input: [] }],
      finalOutput: { kind: 'result', producer: { blockId: 'list-tools', scope: { kind: 'current' } }, path: [] },
    });
    const storage = createWorkflowRunStorageTestkit({ accountId, runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope });
    const coordinate = makeCoordinator({
      storage, executor: createActionExecutor({
        readActionsSettings: () => ActionsSettingsV1Schema.parse({
          v: 1, approvalWaivedSurfaces: { 'machines.command.run': ['cli'] },
        }),
      }),
      action: { openCodeModeMcpBroker: openOwnerBroker },
      enrolledRunAdmission: {
        pressed: { runId, accountCurrentness: encryption.witness },
        machineAdmission: { actorAccountId: accountId, custodianAccountId: 'computer-owner', machineId,
          installationId: 'full-installation', role: 'use', encryptionMode: 'plain' },
        verifyMachineAdmissionCurrent: async () => true,
      },
    });

    const result = await coordinate({ runId, attempt: 0, expectedRevision: 0, acceptedEnvelope,
      accountCurrentness: encryption.witness });
    expect(result, JSON.stringify(result)).toMatchObject({ state: 'failed', reason: 'mcp_broker_unavailable' });
    expect(openOwnerBroker).not.toHaveBeenCalled();
  });

  it('ends a pressed Full computer Run with the reason of an interrupted step', async () => {
    const runId = '00000000-0000-4000-8000-00000000f011';
    const { acceptedEnvelope } = await materializeWorkflow({
      runId, blocks: [{ kind: 'code', id: 'value', code: 'return 1;', timeoutMs: 10_000, input: [] }],
    });
    const storage = createWorkflowRunStorageTestkit({ accountId, runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope });
    const coordinate = makeCoordinator({
      storage, executor: createActionExecutor({}),
      action: { buildContext: async () => { throw createActionExecuteFailureError({
        ok: false, errorCode: 'credential_scope_denied', error: 'Credential scope denied', effectAttempted: false,
      }); } },
      enrolledRunAdmission: {
        pressed: { runId, accountCurrentness: encryption.witness },
        machineAdmission: { actorAccountId: accountId, custodianAccountId: 'computer-owner', machineId,
          installationId: 'full-installation', role: 'use', encryptionMode: 'plain' },
        verifyMachineAdmissionCurrent: async () => true,
      },
    });

    await expect(coordinate({ runId, attempt: 0, expectedRevision: 0, acceptedEnvelope,
      accountCurrentness: encryption.witness })).resolves.toMatchObject({ state: 'failed', reason: 'credential_scope_denied' });
    expect(storage.run()).toMatchObject({ state: 'failed', workflowCustodyState: 'settled' });
  });

  it('reads helpers under each selected lead for an originless scheduled Run', async () => {
    const sessionList = vi.fn<NonNullable<Parameters<typeof createActionExecutor>[0]['sessionList']>>(async () => ({
      view: 'awareness', projectionVersion: 1, sessions: [], nextCursor: null,
      hasNext: false, attentionNextCursor: null, attentionHasNext: false,
    }));
    const executor = createActionExecutor({ sessionList });
    const automationCause = AutomationRunCauseSchema.parse({
      kind: 'trigger', triggerId: 'schedule', triggerRevision: 1, triggerKind: 'schedule',
      occurrenceKey: 'A'.repeat(43), occurredAt: 400, evidence: { scheduledFor: 400 },
    });
    const context = buildWorkflowActionContext({
      runId: 'daily-brief', automationId: 'morning', automationCause, visibleTeamId: null,
      authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'read-only' },
    });
    expect(context.sessionListAccess).toBeUndefined();
    for (const underSessionId of ['project-one-lead', 'project-two-lead']) {
      const result = await executor.execute('session.list', { underSessionId, view: 'awareness' }, context);
      expect(result.ok, JSON.stringify({ result, reads: sessionList.mock.calls.length })).toBe(true);
    }
    await expect(executor.execute('session.list', { view: 'awareness' }, context))
      .resolves.toMatchObject({ ok: false, errorCode: 'unsupported_action' });
    await expect(executor.execute('session.list', { underSessionId: 'other-lead', view: 'awareness' },
      { ...context, defaultSessionId: 'scheduling-session' }))
      .resolves.toMatchObject({ ok: false, errorCode: 'unsupported_action' });
    const teamContext = buildWorkflowActionContext({
      runId: 'team-brief', automationId: 'morning', automationCause, visibleTeamId: 'team',
      authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'read-only' },
    });
    await expect(executor.execute('session.list', { underSessionId: 'other-lead', view: 'awareness' }, teamContext))
      .resolves.toMatchObject({ ok: false, errorCode: 'unsupported_action' });
    expect(sessionList.mock.calls.map(([request]) => request.query?.underSessionId))
      .toEqual(['project-one-lead', 'project-two-lead']);
  });

  it('refuses an unsigned Code step Session list on a Full computer carrying a guest Run', async () => {
    const runId = '00000000-0000-4000-8000-00000000f008';
    const ownerAccountId = 'computer-owner';
    const sessions = new Map([
      [ownerAccountId, 'owners-private-session'],
      [accountId, 'guest-session'],
    ]);
    const readOwnerSessions = vi.fn(async () => ({
      sessions: [{ id: sessions.get(ownerAccountId)!, active: false, presence: 'offline' as const, updatedAt: 1 }],
      nextCursor: null,
    }));
    const executor = createActionExecutor({
      readActionsSettings: () => ActionsSettingsV1Schema.parse({
        v: 1, approvalWaivedSurfaces: { 'machines.command.run': ['cli'] },
      }),
      sessionList: readOwnerSessions,
    });
    const { acceptedEnvelope } = await materializeWorkflow({ runId, blocks: [{
      kind: 'code', id: 'read-sessions', code: 'return await happier.session.list({});', timeoutMs: 10_000, input: [],
    }] });
    const storage = createWorkflowRunStorageTestkit({ accountId, runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope });
    const coordinate = makeCoordinator({
      storage, executor, enrolledRunAdmission: {
        pressed: { runId, accountCurrentness: encryption.witness },
        machineAdmission: { actorAccountId: accountId, custodianAccountId: ownerAccountId, machineId,
          installationId: 'full-installation', role: 'use', encryptionMode: 'plain' },
        verifyMachineAdmissionCurrent: async () => true,
      },
    });

    const outcome = await coordinate({ runId, attempt: 0, expectedRevision: 0, acceptedEnvelope,
      accountCurrentness: encryption.witness });
    expect(storage.calls).toContainEqual(expect.objectContaining({ operation: 'invocations.fact', lifecycle: 'running' }));
    expect(readOwnerSessions).not.toHaveBeenCalled();
    expect(outcome).toMatchObject({ state: 'failed', reason: 'credential_scope_denied' });
  });

  it('settles a direct Workflow Run to terminal failed (workflow_execution_failed) instead of hanging in running on a deterministic TypeError', async () => {
    const runId = '00000000-0000-4000-8000-00000000f001';
    const { acceptedEnvelope } = await materializeWorkflow({
      runId,
      blocks: [
        { kind: 'action', id: 'boom', actionId: 'machines.list', input: {} },
      ],
    });
    const boundary = createWorkflowRunStorageTestkit({
      accountId,
      runId,
      machineId,
      origin: { kind: 'direct' },
      acceptedEnvelope,
    });
    const throwingStorage = {
      observeChanges: boundary.observeChanges,
      execute: async (op: WorkflowRunStorageOperation, options?: Parameters<typeof boundary.execute>[1]) => {
        if (op.operation === 'invocations.admit') {
          throw new TypeError('context.deps.store.admit is not a function');
        }
        return await boundary.execute(op, options);
      },
    };
    const coordinate = makeCoordinator({
      storage: throwingStorage,
      executor: createActionExecutor({ machinesList: async () => ({ items: [] }) }),
    });
    const claimed: ClaimableRunPayload = {
      protocol: 'v3',
      accountCurrentness: encryption.witness,
      automation: null,
      run: {
        id: runId,
        automationId: null,
        origin: { kind: 'direct' },
        triggerId: null,
        attempt: 0,
        revision: 0,
        leaseExpiresAt: Date.now() + 60_000,
        workflowAcceptedSnapshotEnvelope: acceptedEnvelope,
      },
    };

    const result = await executeClaimedRun({
      machineId,
      claimed,
      heartbeatMs: 60_000,
      leaseDurationMs: 120_000,
      claimClient: {
        heartbeatRun: async ({ leaseDurationMs }) => Date.now() + leaseDurationMs,
        failRun: vi.fn(async () => {}),
      },
      coordinateWorkflowRun: coordinate,
    });

    expect(result).toEqual({ custodySettled: true });
    expect(boundary.calls).toContainEqual(expect.objectContaining({
      operation: 'transition',
      runId,
      state: 'failed',
      errorCode: 'workflow_execution_failed',
      settleCustodyWhenClear: true,
    }));
    const snapshot = await boundary.execute({ operation: 'get', runId });
    expect(snapshot).toMatchObject({
      run: {
        id: runId,
        state: 'failed',
        workflowCustodyState: 'settled',
      },
    });
    const rootRow = boundary.rows().find(row => row.index.parentRecordId === null)!;
    const openedRoot = openWorkflowProgressSnapshotV1({
      mode: 'plain',
      envelope: parseWorkflowStoredContentEnvelopeV1(rootRow.contentEnvelope),
      binding: {
        v: 1, purpose: 'invocation_progress', accountId, runId,
        recordId: rootRow.index.id, sequence: rootRow.index.sequence,
        parentRecordId: null, memberOrdinal: '0', attempt: rootRow.index.attempt,
      },
      destinationEnvelopes: rootRow.destinationEnvelopes,
    });
    expect(openedRoot).toMatchObject({
      kind: 'available',
      content: {
        reason: {
          code: 'workflow_execution_failed',
          message: expect.stringContaining('TypeError: context.deps.store.admit is not a function'),
        },
      },
    });
  });

  it('still rethrows non-deterministic runtime errors so lease-reclaim recovery remains intact', async () => {
    const runId = '00000000-0000-4000-8000-00000000f002';
    const { acceptedEnvelope } = await materializeWorkflow({
      runId,
      blocks: [
        { kind: 'action', id: 'transient', actionId: 'machines.list', input: {} },
      ],
    });
    const boundary = createWorkflowRunStorageTestkit({
      accountId,
      runId,
      machineId,
      origin: { kind: 'direct' },
      acceptedEnvelope,
    });
    const crashingStorage = {
      observeChanges: boundary.observeChanges,
      execute: async (op: WorkflowRunStorageOperation, options?: Parameters<typeof boundary.execute>[1]) => {
        if (op.operation === 'invocations.admit') {
          throw new Error('simulated_transient_worker_crash');
        }
        return await boundary.execute(op, options);
      },
    };
    const coordinate = makeCoordinator({
      storage: crashingStorage,
      executor: createActionExecutor({ machinesList: async () => ({ items: [] }) }),
    });

    await expect(coordinate({
      runId,
      attempt: 0,
      expectedRevision: 0,
      acceptedEnvelope,
      accountCurrentness: encryption.witness,
    })).rejects.toThrow('simulated_transient_worker_crash');
  });

  it('fails a begun Run whose only computer the Home refuses, without the request\'s own words', async () => {
    const runId = '00000000-0000-4000-8000-00000000f003';
    const { acceptedEnvelope } = await materializeWorkflow({ runId, blocks: [{ kind: 'action', id: 'refused', actionId: 'machines.list', input: {} }] });
    const boundary = createWorkflowRunStorageTestkit({ accountId, runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope });
    const refused = new AxiosError('Request failed with status code 403', 'ERR_BAD_REQUEST', undefined, undefined,
      { status: 403, data: { error: 'run_access_denied' } } as AxiosResponse);
    const coordinate = makeCoordinator({
      storage: {
        observeChanges: boundary.observeChanges,
        execute: async (op: WorkflowRunStorageOperation, options?: Parameters<typeof boundary.execute>[1]) => {
          if (op.operation === 'invocations.admit') throw refused;
          return await boundary.execute(op, options);
        },
      },
      executor: createActionExecutor({ machinesList: async () => ({ items: [] }) }),
    });
    await expect(coordinate({ runId, attempt: 0, expectedRevision: 0, acceptedEnvelope, accountCurrentness: encryption.witness,
      endsRun: error => error === refused })).resolves.toMatchObject({ state: 'failed' });
    expect(boundary.run()).toMatchObject({ state: 'failed', workflowCustodyState: 'settled' });
    const root = boundary.rows().find(row => row.index.parentRecordId === null)!;
    expect(root.contentEnvelope).toContain('workflow_execution_failed');
    expect(root.contentEnvelope).not.toMatch(/AxiosError|status code/);
  });

  it('settles a pre-start Automation Run via failRun when executeClaimedRun catches a deterministic TypeError', async () => {
    const failRun = vi.fn(async () => {});
    const claimed: ClaimableRunPayload = {
      protocol: 'v3',
      accountCurrentness: encryption.witness,
      automation: {
        id: 'automation-fin-1',
        name: 'FIN Test Automation',
        enabled: true,
        workflowDefinitionId: null,
        scopeSessionId: null,
      },
      run: {
        id: '00000000-0000-4000-8000-00000000f003',
        automationId: 'automation-fin-1',
        triggerId: null,
        recipeKind: 'workflow-v2',
        attempt: 1,
        revision: 0,
        leaseExpiresAt: Date.now() + 60_000,
        executionInputEnvelope: '{}',
        workflowAcceptedSnapshotEnvelope: undefined,
        automationEvidenceEnvelope: null,
        cause: AutomationRunCauseSchema.parse({ kind: 'manual', invokedAt: Date.now() }),
        resultDelivery: { kind: 'none' },
      },
    };

    const result = await executeClaimedRun({
      machineId,
      claimed,
      heartbeatMs: 60_000,
      leaseDurationMs: 120_000,
      claimClient: {
        heartbeatRun: async ({ leaseDurationMs }) => Date.now() + leaseDurationMs,
        failRun,
      },
      coordinateWorkflowRun: async () => {
        throw new TypeError('pre_init_defect');
      },
    });

    expect(result).toEqual({ custodySettled: true });
    expect(failRun).toHaveBeenCalledTimes(1);
    expect(failRun).toHaveBeenCalledWith(expect.objectContaining({
      protocol: 'v3',
      runId: '00000000-0000-4000-8000-00000000f003',
      machineId,
      attempt: 1,
      errorCode: 'workflow_execution_failed',
    }));
  });

  it.each([
    { name: 'refuses Workflow code when the executor cannot request approval', waiveCommandApproval: false },
    { name: 'executes Workflow code and finish blocks cleanly through the production durable store', waiveCommandApproval: true },
  ])('$name', async ({ waiveCommandApproval }) => {
    const settings = ActionsSettingsV1Schema.parse({
      v: 1,
      approvalWaivedSurfaces: { 'machines.command.run': ['cli'] },
    });
    const executor = createActionExecutor(waiveCommandApproval ? { readActionsSettings: () => settings } : {});
    const codeRunId = '00000000-0000-4000-8000-00000000f004';
    const { acceptedEnvelope: codeEnvelope } = await materializeWorkflow({
      runId: codeRunId,
      inputs: [{ name: 'target', valueType: 'string', required: true }],
      inputValues: { target: 'machine-2' },
      blocks: [
        {
          kind: 'code',
          id: 'pick-target',
          name: 'Pick target',
          code: 'return { outcome: "continue", selected: String(input) };',
          timeoutMs: 10_000,
          input: [{ kind: 'input', name: 'target' }],
          output: {
            kind: 'json',
            schema: {
              type: 'object',
              required: ['outcome', 'selected'],
              additionalProperties: false,
              properties: {
                outcome: { type: 'string' },
                selected: { type: 'string' },
              },
            },
          },
        },
      ],
      finalOutput: { kind: 'result', producer: { blockId: 'pick-target', scope: { kind: 'current' } }, path: [] },
    });
    const codeBoundary = createWorkflowRunStorageTestkit({
      accountId,
      runId: codeRunId,
      machineId,
      origin: { kind: 'direct' },
      acceptedEnvelope: codeEnvelope,
    });
    const codeCoordinate = makeCoordinator({
      storage: codeBoundary,
      executor,
    });

    const codeOutcome = await codeCoordinate({
      runId: codeRunId,
      attempt: 0,
      expectedRevision: 0,
      acceptedEnvelope: codeEnvelope,
      accountCurrentness: encryption.witness,
    });
    if (!waiveCommandApproval) {
      expect(codeOutcome).toMatchObject({ state: 'failed', reason: 'approvals_not_supported' });
      return;
    }
    expect(codeOutcome).toMatchObject({
      state: 'succeeded',
      finalOutput: { outcome: 'continue', selected: 'machine-2' },
    });

    const finishRunId = '00000000-0000-4000-8000-00000000f005';
    const { acceptedEnvelope: finishEnvelope } = await materializeWorkflow({
      runId: finishRunId,
      blocks: [
        {
          kind: 'code',
          id: 'check-work',
          name: 'Check work',
          code: 'return { outcome: "no_work", summary: "Nothing to do" };',
          timeoutMs: 10_000,
          input: [],
        },
        {
          kind: 'finish',
          id: 'done-no-work',
          outcome: 'no_work',
          summary: { kind: 'result', producer: { blockId: 'check-work', scope: { kind: 'current' } }, path: ['summary'] },
        },
      ],
    });
    const finishBoundary = createWorkflowRunStorageTestkit({
      accountId,
      runId: finishRunId,
      machineId,
      origin: { kind: 'direct' },
      acceptedEnvelope: finishEnvelope,
    });
    const finishCoordinate = makeCoordinator({
      storage: finishBoundary,
      executor,
    });

    const finishOutcome = await finishCoordinate({
      runId: finishRunId,
      attempt: 0,
      expectedRevision: 0,
      acceptedEnvelope: finishEnvelope,
      accountCurrentness: encryption.witness,
    });
    expect(finishOutcome).toMatchObject({
      state: 'skipped',
      skippedReason: 'no_work',
      skippedSummary: 'Nothing to do',
    });
  });
});
