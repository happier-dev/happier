import { readInstallationMlDsa65PublicKey } from '@/daemon/identity/readInstallationMlDsa65PublicKey';
import { installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { updateMachineRegistration } from '@/daemon/machineIdentity/machineRegistrationStore';
import { Buffer } from 'node:buffer';

import axios from 'axios';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  ACCOUNT_API_TOKENS_LIST_HTTP_PATH_V1,
  API_TOKEN_FULL_GRANT_V1,
  CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION,
  StoredApprovalRequestSchema,
  type AccountApiTokenSummaryV1,
  type ApprovalRequest,
  type WorkflowAcceptedAuthorizationV1,
} from '@happier-dev/protocol';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { WorkflowAcceptedSnapshotV1Schema } from '@happier-dev/protocol/workflows/workflowDefinitionV1';
import { createAutomaticApprovalContinuation } from '@happier-dev/protocol/actions/executor/automaticApprovalContinuation';
import { sealWorkflowAcceptedSnapshotStoredEnvelopeV1, sealWorkflowProgressStoredEnvelopeV1,
  serializeWorkflowStoredContentEnvelopeV1 } from '@happier-dev/protocol/workflows/workflowStoredContentV1';

import { configuration, reloadConfiguration } from '@/configuration';
import type { RpcHandlerContext } from '@/api/rpc/types';
import { resetServerFeaturesClientForTests } from '@/features/serverFeaturesClient';
import { bootstrapAccountSettingsContext, resetInMemoryAccountSettingsContextForTests } from '@/settings/accountSettings/bootstrapAccountSettingsContext';

// Only true system boundaries are replaced: the daemon's credential/key
// files, the Account server's HTTP routes (Axios and `fetch`), and nothing else.
// The production approval RPC composition, the credential-backed executor, the
// real CLI approval Artifact store and codecs, the daemon currentness owner and
// the daemon's own Workflow accepted-authorization owner all run for real.
const files = vi.hoisted(() => ({
  readStoredCredentials: vi.fn(),
  readInstallationIdentityIfExistsSync: vi.fn(),
}));
vi.mock('@/persistence', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/persistence')>(),
  readStoredCredentials: files.readStoredCredentials,
}));
vi.mock('@/daemon/identity/store', async importOriginal => ({
  ...await importOriginal<typeof import('@/daemon/identity/store')>(),
  readInstallationIdentityIfExistsSync: files.readInstallationIdentityIfExistsSync,
}));

import { registerApprovalRpcHandlers } from './approvals';
import { createCliActionExecutorFromCredentials } from '@/session/actions/createCliActionExecutorFromCredentials';
import { createCliApprovalsArtifactStore } from '@/session/actions/approvals/artifactStore';
import { buildWorkflowActionContext, createProductionDaemonWorkflowRuntime } from '@/daemon/workflows/daemonRuntime';
import { createPlainWorkflowRunKeyCensusFixture, createWorkflowRunStorageTestkit } from '@/daemon/workflows/workflowRunStorage.testkit';
import { WORKFLOW_RUN_STORAGE_HTTP_PATH, type WorkflowRunStorageOperation } from '@/daemon/workflows/workflowRunStorageClient';
import { createAccountEncryptionCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { artifactReadResponse } from '@/testkit/http/artifactHome';

const HOME_URL = 'https://workflow-replay-home.example.test';
const ACCOUNT_ID = 'account-workflow-replay';
const MACHINE_ID = 'machine-workflow-replay';
const WORKFLOW_CREDENTIAL_ID = '22222222-2222-4222-8222-222222222222';
const POOL_ID = '33333333-3333-4333-8333-333333333333';
const POOL_DELETE_WITNESS = 'pool-delete-review-witness';
// The approved effect carries the reviewed broker-reference witness from approval preparation.
const APPROVED_POOL_DELETE = { poolId: POOL_ID, expectedRevision: 3, expectedBrokerReferencesWitness: POOL_DELETE_WITNESS };
const RUN_ID = '44444444-4444-4444-8444-444444444444';
const INVOCATION_ID = 'pool-delete';
const ACTION_REQUEST_ID = `${RUN_ID}/${INVOCATION_ID}/0`;
const installationKey = installationKeyPairFixture(new Uint8Array(32).fill(47));
const installation = { version: 1 as const, installationId: 'workflow-installation', createdAt: 1,
  publicKey: Buffer.from(installationKey.ed25519PublicKey).toString('base64url'),
  privateKey: Buffer.from(installationKey.secretKey).toString('base64url') };
const target = { kind: 'machine' as const, machineId: MACHINE_ID };
const startEnvelope = { v: 1 as const, requestId: 'workflow-person-request', target, input: {} };
const acceptedRoot = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-issued-workflow-root', binding: {
  serverIdentityId: 'srv_workflow_replay', accountId: ACCOUNT_ID, principalId: ACCOUNT_ID,
  credentialId: WORKFLOW_CREDENTIAL_ID, grant: API_TOKEN_FULL_GRANT_V1,
  accountEncryptionMode: 'plain',
  custodianAccountId: ACCOUNT_ID, machineId: MACHINE_ID, installationId: installation.installationId,
  actionId: 'workflow.run.start', requestId: startEnvelope.requestId, target,
  requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(startEnvelope),
} });

function syntheticAccountToken(accountId: string): string {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${encode({ alg: 'none', typ: 'JWT' })}.${encode({ sub: accountId })}.signature`;
}

const credentials = {
  token: syntheticAccountToken(ACCOUNT_ID),
  encryption: null,
  credentialProvenance: 'stored_session' as const,
};

// The accepted authorization a Workflow Run was admitted with: an API caller's
// exact credential plus the immutable admitted permission ceiling.
const authorization: WorkflowAcceptedAuthorizationV1 = {
  admittedPermissionCeiling: 'safe-yolo',
  externalActionExecutionAuthorization: acceptedRoot,
  principal: {
    kind: 'api',
    accountId: ACCOUNT_ID,
    principalId: ACCOUNT_ID,
    credentialId: WORKFLOW_CREDENTIAL_ID,
  },
};

const rows = new Map<string, { id: string } & Record<string, unknown>>();
let currentTokens: unknown[] = [];
let tokenInventoryReads = 0;
const poolDeletes: unknown[] = [];
const unexpectedHttpPaths: string[] = [];
let workflowStorage: ReturnType<typeof createWorkflowRunStorageTestkit>;

function tokenSummary(tokenId: string): AccountApiTokenSummaryV1 {
  return {
    tokenId,
    label: { content: { t: 'plain', v: 'Workflow token' }, recipientEnvelope: null },
    displayPrefix: 'hap_v1_22222222',
    createdAt: '2026-09-01T00:00:00.000Z',
    lastUsedAt: null,
    expiresAt: null,
    hasEncryptionAccess: false,
    hasUnattendedTeamAccess: false,
    grant: API_TOKEN_FULL_GRANT_V1,
    parentTokenId: null,
    activeChildCount: 0,
    embedConfig: null,
  };
}

function installAccountServer(): void {
  vi.spyOn(axios, 'get').mockImplementation(async (url: string) => {
    if (url === `${HOME_URL}/v1/account/profile`) {
      return { status: 200, data: { id: ACCOUNT_ID } };
    }
    if (url === `${HOME_URL}/v2/account/settings`) {
      return { status: 200, data: { content: { t: 'plain', v: {} }, version: 1 } };
    }
    if (url === `${HOME_URL}/v1/account/encryption`) {
      return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
    }
    if (url === `${HOME_URL}/v1/account/encryption/currentness`) {
      return { status: 200, data: createAccountEncryptionCurrentnessFixture({ mode: 'plain' }) };
    }
    if (url === `${HOME_URL}/v1/machines/${MACHINE_ID}`) {
      return { status: 200, data: { machine: { id: MACHINE_ID, kind: 'persistent', active: true,
        installationId: installation.installationId, installationMlDsa65PublicKey: readInstallationMlDsa65PublicKey(installation),
        revokedAt: null, replacedByMachineId: null, storageMode: 'plain', access: {
          custodian: { accountId: ACCOUNT_ID, displayName: 'Owner' }, role: 'manage', resourceMode: 'plain', accessState: 'ready',
        } } } };
    }
    const artifactPrefix = `${HOME_URL}/v1/artifacts/`;
    if (url.startsWith(artifactPrefix)) {
      const id = decodeURIComponent(url.slice(artifactPrefix.length));
      return { status: rows.has(id) ? 200 : 404, data: rows.get(id) };
    }
    unexpectedHttpPaths.push(`GET ${new URL(url).pathname}`);
    throw Object.assign(new Error(`unexpected GET ${url}`), { code: 'ENOTFOUND' });
  });
  vi.spyOn(axios, 'post').mockImplementation(async (url: string, raw: unknown) => {
    if (url === `${HOME_URL}/v1/artifacts/read`) {
      return artifactReadResponse(raw, id => rows.get(id) ?? null);
    }
    if (url === `${HOME_URL}${WORKFLOW_RUN_STORAGE_HTTP_PATH}`) {
      return { status: 200, data: await workflowStorage.execute(raw as WorkflowRunStorageOperation) };
    }
    const body = raw as Record<string, unknown>;
    if (url === `${HOME_URL}/v1/artifacts`) {
      rows.set(String(body.id), { ...body, id: String(body.id), ownerAccountId: ACCOUNT_ID, access: 'owner', encryptionMode: 'plain',
        headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 });
      return { status: 200, data: { id: body.id, headerVersion: 1, bodyVersion: 1 } };
    }
    const artifactPrefix = `${HOME_URL}/v1/artifacts/`;
    if (!url.startsWith(artifactPrefix)) {
      unexpectedHttpPaths.push(`POST ${new URL(url).pathname}`);
      throw Object.assign(new Error(`unexpected POST ${url}`), { code: 'ENOTFOUND' });
    }
    const id = decodeURIComponent(url.slice(artifactPrefix.length));
    const existing = rows.get(id)!;
    // The Account server's versioned Artifact CAS contract.
    if (
      (body.expectedHeaderVersion !== undefined && body.expectedHeaderVersion !== existing.headerVersion)
      || (body.expectedBodyVersion !== undefined && body.expectedBodyVersion !== existing.bodyVersion)
    ) {
      return { status: 200, data: { success: false, error: 'version-mismatch' } };
    }
    const headerVersion = Number(existing.headerVersion) + (body.header === undefined ? 0 : 1);
    const bodyVersion = Number(existing.bodyVersion) + (body.body === undefined ? 0 : 1);
    rows.set(id, {
      ...existing,
      ...(body.header === undefined ? {} : { header: body.header }),
      ...(body.body === undefined ? {} : { body: body.body }),
      headerVersion,
      bodyVersion,
    });
    return { status: 200, data: { success: true, headerVersion, bodyVersion } };
  });
  vi.spyOn(axios, 'request').mockImplementation(async (config) => {
    const { url, data } = config as { url?: string; data?: unknown };
    if (url === `${HOME_URL}${ACCOUNT_API_TOKENS_LIST_HTTP_PATH_V1}`) {
      tokenInventoryReads++;
      return { status: 200, data: { tokens: currentTokens } };
    }
    if (url === `${HOME_URL}/v1/machines/pools/delete`) {
      // Approval preparation first asks Home for the delete review it binds into the approved effect.
      if ((data as { prepareDelete?: unknown } | undefined)?.prepareDelete === true) {
        return { status: 200, data: { witness: POOL_DELETE_WITNESS } };
      }
      poolDeletes.push(data);
      return { status: 200, data: { poolId: POOL_ID, deleted: true } };
    }
    unexpectedHttpPaths.push(`${config.method} ${new URL(String(url)).pathname}`);
    throw Object.assign(new Error(`unexpected request ${url}`), { code: 'ENOTFOUND' });
  });
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
    features: {},
    capabilities: {
      serverIdentity: { serverIdentityId: 'srv_workflow_replay' },
      accountStoredContentCompatibility: {
        v: 1,
        minimumProtocolVersion: 2,
        currentProtocolVersion: CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION,
        declarationTransport: 'http-header-and-socket-auth-v1',
      },
    },
  }), { status: 200, headers: { 'content-type': 'application/json' } })));
}

let originalServerUrl: string | undefined;

beforeAll(() => {
  originalServerUrl = process.env.HAPPIER_SERVER_URL;
  process.env.HAPPIER_SERVER_URL = HOME_URL;
  reloadConfiguration();
});

afterAll(() => {
  if (originalServerUrl === undefined) delete process.env.HAPPIER_SERVER_URL;
  else process.env.HAPPIER_SERVER_URL = originalServerUrl;
  reloadConfiguration();
});

beforeEach(async () => {
  rows.clear();
  poolDeletes.length = 0;
  unexpectedHttpPaths.length = 0;
  currentTokens = [tokenSummary(WORKFLOW_CREDENTIAL_ID)];
  tokenInventoryReads = 0;
  resetInMemoryAccountSettingsContextForTests();
  resetServerFeaturesClientForTests();
  files.readStoredCredentials.mockResolvedValue(credentials);
  await updateMachineRegistration(() => ({ machineId: MACHINE_ID }));
  files.readInstallationIdentityIfExistsSync.mockReturnValue({ version: 1, installationId: installation.installationId,
    createdAt: 1, publicKey: Buffer.from(installationKey.ed25519PublicKey).toString('base64url'),
    privateKey: Buffer.from(installationKey.secretKey).toString('base64url') });
  const definition = { version: 1, inputs: [], defaults: {}, blocks: [
    { kind: 'action', id: INVOCATION_ID, actionId: 'machines.pools.delete', input: {} },
  ] };
  const accepted = WorkflowAcceptedSnapshotV1Schema.parse({ startedBy: 'user', authoredDefinition: definition, definition,
    materializedLeaves: [{ sourceKey: '$root', blockId: INVOCATION_ID, kind: 'action', selection: {},
      authoredWorkspace: { kind: 'inherit' }, executionTarget: { kind: 'session' }, actionId: 'machines.pools.delete',
      actionInput: { poolId: POOL_ID, expectedRevision: 3 }, actionContract: { inputSchema: { type: 'object' }, outputSchema: {} } }],
    frozenChildren: {}, workDepth: 0, metadata: null, inputs: {}, machineId: MACHINE_ID, executionTarget: { kind: 'session' },
    workspaceTarget: { project: { machineId: MACHINE_ID, directory: '/repo', checkoutRootPath: '/repo' } },
    source: { kind: 'inline' }, origin: { kind: 'direct' }, authorization });
  workflowStorage = createWorkflowRunStorageTestkit({ runId: RUN_ID, machineId: MACHINE_ID, accountId: ACCOUNT_ID,
    state: 'running', origin: { kind: 'direct' }, keyCensus: createPlainWorkflowRunKeyCensusFixture({ runId: RUN_ID, accountId: ACCOUNT_ID }),
    acceptedEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
      binding: { v: 1, purpose: 'accepted_snapshot', accountId: ACCOUNT_ID, runId: RUN_ID }, acceptedSnapshot: accepted })) });
  installAccountServer();
  await bootstrapAccountSettingsContext({ credentials, mode: 'blocking', refresh: 'force' });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  resetInMemoryAccountSettingsContextForTests();
  resetServerFeaturesClientForTests();
});

/**
 * The daemon's Workflow accepted-authorization owner for the Workflow-side
 * executor. The Machine RPC composition also supplies this owner with its
 * installed executor when replay begins.
 */
function daemonWorkflowCurrentness() {
  return createProductionDaemonWorkflowRuntime({
    credentials,
    accountId: ACCOUNT_ID,
    serverId: configuration.activeServerId,
  }).isAcceptedAuthorizationCurrent;
}

function workflowExecutor(workflowAcceptedAuthorizationCurrentness = daemonWorkflowCurrentness()) {
  return createCliActionExecutorFromCredentials({ credentials, machineId: MACHINE_ID,
    workflowAcceptedAuthorizationCurrentness, readCredentials: files.readStoredCredentials,
    serverIdentityId: 'srv_workflow_replay', externalActionMachineInstallationId: installation.installationId,
    externalActionMachineRequestPrivateKey: installationKey.secretKey });
}

/**
 * A Workflow Run's leaf asks for a dangerous Action through the same executor
 * composition the Workflow coordinator uses; the Action policy defers it to a
 * durable approval. A present user then approves it through the one approval
 * transition owner, as the UI approval writer does.
 */
async function createApprovedWorkflowApproval(
  workflowAcceptedAuthorizationCurrentness: ReturnType<typeof daemonWorkflowCurrentness>,
): Promise<string> {
  const { artifactId, open } = await createOpenWorkflowApproval(workflowAcceptedAuthorizationCurrentness);
  const store = createCliApprovalsArtifactStore({ credentials });
  if (open.v !== 2) throw new Error('Workflow approval must retain its V2 origin');
  const decision = { kind: 'approve' as const, authority: 'present_user' as const,
    decidingAccountId: ACCOUNT_ID, decidedAtMs: open.updatedAtMs + 1 };
  const request = open.automaticChecks ? await createAutomaticApprovalContinuation({}, async () => {
    throw new Error('The fixture writes the admitted decision separately');
  }).admit(artifactId, {
    ...open, updatedAtMs: decision.decidedAtMs,
    automaticChecks: { ...open.automaticChecks, humanDecision: decision },
  }, { authority: 'present_user', runtimeAccountId: ACCOUNT_ID }) : {
    ...open, status: 'approved' as const, updatedAtMs: decision.decidedAtMs, decision,
  };
  if (!('v' in request)) throw new Error(JSON.stringify(request));
  const approved = await store.approvalsUpdate({
    artifactId,
    serverId: null,
    request: StoredApprovalRequestSchema.parse(request),
  });
  expect(approved).toEqual({ ok: true });
  expect(await store.approvalsGet({ artifactId, serverId: null })).toMatchObject({ status: 'approved' });
  return artifactId;
}

async function createOpenWorkflowApproval(
  workflowAcceptedAuthorizationCurrentness: ReturnType<typeof daemonWorkflowCurrentness>,
): Promise<Readonly<{ artifactId: string; open: ApprovalRequest }>> {
  const executor = workflowExecutor(workflowAcceptedAuthorizationCurrentness);
  const workflowContext = buildWorkflowActionContext({
    runId: RUN_ID,
    authorization,
    origin: {
      kind: 'direct',
      originSessionId: 'workflow-origin-session',
      authenticatedStarterV1: {
        requestRef: 'workflow-person-request',
        requester: { serverId: 'srv_workflow_replay', accountId: ACCOUNT_ID },
      },
    },
  });
  const admitted = await executor.execute(
    'machines.pools.delete',
    { poolId: POOL_ID, expectedRevision: 3 },
    {
      ...workflowContext,
      // Every Workflow step stamps its own exact request identity
      // (`executionRunStepExecutor.ts`), which the durable origin requires.
      actionRequestId: ACTION_REQUEST_ID,
    },
  );
  expect(admitted, JSON.stringify({ admitted, unexpectedHttpPaths })).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
  expect(poolDeletes).toHaveLength(0);
  const artifactId = String((admitted as { result: { artifactId: string } }).result.artifactId);
  // The real coordinator persists this waiting invocation before replay. Keep
  // that immutable accepted Run and exact action identity at the HTTP boundary.
  const contentEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({ mode: 'plain',
    binding: { v: 1, purpose: 'invocation_progress', accountId: ACCOUNT_ID, runId: RUN_ID, recordId: INVOCATION_ID,
      sequence: '1', parentRecordId: 'root', memberOrdinal: '0', attempt: '0' },
    progress: { kind: 'happier.workflow-progress.v1', blockKind: 'action', invocationPath: { blockId: INVOCATION_ID, scope: [] },
      attempt: '0', logicalInvocationRecordId: INVOCATION_ID,
      execution: { kind: 'action', actionId: 'machines.pools.delete', actionRequestId: ACTION_REQUEST_ID,
        localInputId: 'local', input: { poolId: POOL_ID, expectedRevision: 3 } } } }));
  await workflowStorage.execute({ operation: 'invocations.admit', runId: RUN_ID, parentAttempt: 0,
    expectedRevision: workflowStorage.run().revision, checkpointEnvelope: '{}',
    invocations: [{ id: INVOCATION_ID, sequence: '1', parentRecordId: 'root', memberOrdinal: '0', contentEnvelope }] });
  await workflowStorage.execute({ operation: 'invocations.fact', runId: RUN_ID, invocationId: INVOCATION_ID, invocationAttempt: '0',
    expectedContentRevision: '0', expectedLifecycle: 'pending', lifecycle: 'waiting_for_approval', contentEnvelope });
  await workflowStorage.execute({ operation: 'transition', runId: RUN_ID, expectedRevision: workflowStorage.run().revision,
    state: 'paused', checkpointEnvelope: '{}' });

  const store = createCliApprovalsArtifactStore({ credentials });
  const open = await store.approvalsGet({ artifactId, serverId: null }) as ApprovalRequest;
  expect(open).toMatchObject({
    v: 2,
    status: 'open',
    executionOriginV1: {
      caller: { kind: 'workflowRun', authorization },
      authority: 'account_automation',
      actionRequestAttributionV1: workflowContext.actionRequestAttributionV1,
    },
  });
  return { artifactId, open };
}

function registerProductionApprovalHandlerMap() {
  const handlers = new Map<string, (input: unknown, context?: RpcHandlerContext) => Promise<unknown>>();
  registerApprovalRpcHandlers({
    actionExecutor: workflowExecutor(),
    rpcHandlerManager: {
      registerHandler(method, handler) {
        handlers.set(method, handler);
      },
    },
  });
  return handlers;
}

function registerProductionApprovalHandlers() {
  const replay = registerProductionApprovalHandlerMap().get(RPC_METHODS.APPROVAL_REQUEST_REPLAY_APPROVED);
  if (!replay) throw new Error('approval replay handler was not registered');
  return replay;
}

describe('machine RPC replay of a deferred Workflow-origin approval', () => {
  it.each([RPC_METHODS.APPROVAL_REQUEST_REPLAY_APPROVED, RPC_METHODS.APPROVAL_REQUEST_DECIDE])(
    'refuses %s when the receiving daemon has no credentials for the authenticated original Account', async method => {
      const artifactId = await createApprovedWorkflowApproval(daemonWorkflowCurrentness());
      files.readStoredCredentials.mockResolvedValue({ ...credentials, token: syntheticAccountToken('other-account') });
      const handlers = new Map<string, (input: unknown, context?: RpcHandlerContext) => Promise<unknown>>();
      registerApprovalRpcHandlers({ rpcHandlerManager: { registerHandler: (name, handler) => { handlers.set(name, handler); } } });
      const context: RpcHandlerContext = { signal: new AbortController().signal, callerAuthority: 'present_user',
        machineAdmission: { actorAccountId: ACCOUNT_ID, custodianAccountId: ACCOUNT_ID, machineId: MACHINE_ID,
          installationId: 'installation', role: 'manage', encryptionMode: 'plain' },
        verifyMachineAdmissionCurrent: async () => true };
      const result = await handlers.get(method)!({ artifactId, decision: 'approve' }, context);
      expect(result).toMatchObject({ ok: false, errorCode: 'account_mismatch',
        error: expect.stringContaining('original Account') });
      expect(poolDeletes).toEqual([]);
    });

  it.each(['other_account', 'unavailable'] as const)('refuses approved replay without reading another Account when the stored sign-in is %s', async profile => {
    const workflowAcceptedAuthorizationCurrentness = daemonWorkflowCurrentness();
    const artifactId = await createApprovedWorkflowApproval(workflowAcceptedAuthorizationCurrentness);
    const executor = workflowExecutor(workflowAcceptedAuthorizationCurrentness);
    const handlers = new Map<string, (input: unknown) => Promise<unknown>>();
    registerApprovalRpcHandlers({ actionExecutor: executor,
      rpcHandlerManager: { registerHandler: (method, handler) => { handlers.set(method, handler); } } });
    const other = { ...credentials, token: syntheticAccountToken('other-account') };
    files.readStoredCredentials.mockResolvedValue(profile === 'unavailable' ? null : other);
    const get = vi.mocked(axios.get).getMockImplementation()!;
    const foreignApprovalReads: string[] = [];
    vi.mocked(axios.get).mockImplementation(async (url, config) => {
      if (String(url).startsWith(`${HOME_URL}/v1/artifacts/`) && config?.headers?.Authorization === `Bearer ${other.token}`) {
        foreignApprovalReads.push(String(url));
        return { status: 404, data: { error: 'not_found' } };
      }
      return get(url, config);
    });
    const request = vi.mocked(axios.request).getMockImplementation()!;
    vi.mocked(axios.request).mockImplementation(async config => {
      if (config.headers?.Authorization === `Bearer ${other.token}`) {
        foreignApprovalReads.push(String(config.url));
        return { status: 403, data: { error: 'account_mismatch' } };
      }
      return request(config);
    });
    const result = await handlers.get(RPC_METHODS.APPROVAL_REQUEST_REPLAY_APPROVED)!({ artifactId });
    expect(result, JSON.stringify(result)).toMatchObject({ ok: false, effectAttempted: false, errorCode: 'account_mismatch',
      error: expect.stringContaining('original Account') });
    expect(poolDeletes).toEqual([]);
    expect(foreignApprovalReads).toEqual([]);
  });

  it('performs the approved effect exactly once while the accepted authorization is current', async () => {
    const workflowAcceptedAuthorizationCurrentness = daemonWorkflowCurrentness();
    const artifactId = await createApprovedWorkflowApproval(workflowAcceptedAuthorizationCurrentness);
    const replay = registerProductionApprovalHandlers();

    const firstReplay = await replay({ artifactId });
    expect(firstReplay, JSON.stringify(firstReplay)).toMatchObject({
      ok: true,
      result: { status: 'executed' },
    });
    await expect(replay({ artifactId })).resolves.toMatchObject({
      ok: true,
      result: { status: 'executed' },
    });

    expect(poolDeletes).toEqual([APPROVED_POOL_DELETE]);
    const store = createCliApprovalsArtifactStore({ credentials });
    await expect(store.approvalsGet({ artifactId, serverId: null })).resolves.toMatchObject({
      status: 'executed',
      execution: { ok: true },
    });
  });

  it('keeps one effect when an executed approval is replayed after re-registration, and none under another Account', async () => {
    const artifactId = await createApprovedWorkflowApproval(daemonWorkflowCurrentness());
    await expect(registerProductionApprovalHandlers()({ artifactId })).resolves.toMatchObject({
      ok: true, result: { status: 'executed' } });

    // A fresh Workflow runtime, executor and RPC registration. Another Account is signed in first,
    // then the requester again.
    const other = { ...credentials, token: syntheticAccountToken('other-account') };
    files.readStoredCredentials.mockResolvedValue(other);
    const foreignRequests: string[] = [];
    const get = vi.mocked(axios.get).getMockImplementation()!;
    vi.mocked(axios.get).mockImplementation(async (url, config) => {
      if (config?.headers?.Authorization === `Bearer ${other.token}`) foreignRequests.push(String(url));
      return get(url, config);
    });
    const post = vi.mocked(axios.post).getMockImplementation()!;
    vi.mocked(axios.post).mockImplementation(async (url, body, config) => {
      if (config?.headers?.Authorization === `Bearer ${other.token}`) foreignRequests.push(String(url));
      return post(url, body, config);
    });
    const request = vi.mocked(axios.request).getMockImplementation()!;
    vi.mocked(axios.request).mockImplementation(async config => {
      if (config.headers?.Authorization === `Bearer ${other.token}`) foreignRequests.push(String(config.url));
      return request(config);
    });
    const restarted = new Map<string, (input: unknown) => Promise<unknown>>();
    registerApprovalRpcHandlers({
      actionExecutor: workflowExecutor(daemonWorkflowCurrentness()),
      rpcHandlerManager: { registerHandler: (method, handler) => { restarted.set(method, handler); } },
    });

    const replay = restarted.get(RPC_METHODS.APPROVAL_REQUEST_REPLAY_APPROVED)!;
    await expect(replay({ artifactId })).resolves.toMatchObject({ ok: false, effectAttempted: false, errorCode: 'account_mismatch' });
    expect(poolDeletes).toEqual([APPROVED_POOL_DELETE]);

    files.readStoredCredentials.mockResolvedValue(credentials);
    const replayed = await replay({ artifactId });
    expect(replayed, JSON.stringify({ replayed, unexpectedHttpPaths })).toMatchObject({ ok: true, result: { status: 'executed' } });
    expect(poolDeletes).toEqual([APPROVED_POOL_DELETE]);
    expect(foreignRequests).toEqual([]);
  });

  it('finishes approved admitted work after credential revocation without rereading the token inventory', async () => {
    const workflowAcceptedAuthorizationCurrentness = daemonWorkflowCurrentness();
    const artifactId = await createApprovedWorkflowApproval(workflowAcceptedAuthorizationCurrentness);
    const replay = registerProductionApprovalHandlers();

    // Revoking the Workflow's API credential leaves the daemon Account itself
    // authenticated; only the Run's accepted authorization is no longer current.
    currentTokens = [];
    tokenInventoryReads = 0;

    await expect(replay({ artifactId })).resolves.toMatchObject({
      ok: true,
      result: { status: 'executed' },
    });
    expect(poolDeletes).toEqual([APPROVED_POOL_DELETE]);
    expect(tokenInventoryReads).toBe(0);
    const store = createCliApprovalsArtifactStore({ credentials });
    await expect(store.approvalsGet({ artifactId, serverId: null })).resolves.toMatchObject({
      status: 'executed',
      execution: { ok: true },
    });
  });

  it('grants the private replay method no decision authority over an open approval', async () => {
    const { artifactId } = await createOpenWorkflowApproval(daemonWorkflowCurrentness());
    const handlers = registerProductionApprovalHandlerMap();
    const context: RpcHandlerContext = { signal: new AbortController().signal, callerAuthority: 'account_automation',
      machineAdmission: { actorAccountId: ACCOUNT_ID, custodianAccountId: ACCOUNT_ID, machineId: MACHINE_ID,
        installationId: installation.installationId, role: 'manage', encryptionMode: 'plain' },
      verifyMachineAdmissionCurrent: async () => true };

    // The machine RPC decide path is an automation surface; only a present
    // user decides an approval.
    const decisionResult = await handlers.get(RPC_METHODS.APPROVAL_REQUEST_DECIDE)?.({
      artifactId,
      decision: 'approve',
    }, context);
    expect(decisionResult, JSON.stringify({ decisionResult, unexpectedHttpPaths })).toMatchObject({ ok: false, errorCode: 'present_user_required' });
    // Replay consumes only an already-approved Artifact.
    await expect(handlers.get(RPC_METHODS.APPROVAL_REQUEST_REPLAY_APPROVED)?.({
      artifactId,
      decision: 'approve',
      authority: 'present_user',
    }, context)).resolves.not.toMatchObject({ ok: true, result: { status: 'executed' } });

    expect(poolDeletes).toHaveLength(0);
    const store = createCliApprovalsArtifactStore({ credentials });
    await expect(store.approvalsGet({ artifactId, serverId: null })).resolves.toMatchObject({
      status: 'open',
    });
  });
});
