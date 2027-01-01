import { installationKeysAnswerFixture, installationRecipientAnswerFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { updateMachineRegistration } from '@/daemon/machineIdentity/machineRegistrationStore';
import { absentAccountPluginAvailabilityHttpResponse } from '@/testkit/http/accountPluginAvailability';
import { captureConsoleJsonOutput } from '@/testkit/logger/captureOutput';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import axios from 'axios';
import { createCliActionExecutorFromCredentials } from './createCliActionExecutorFromCredentials';
import fastify from 'fastify';
import { Buffer } from 'node:buffer';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { API_TOKEN_FULL_GRANT_V1, ACCOUNT_API_TOKENS_CREATE_HTTP_PATH_V1, ACCOUNT_API_TOKENS_LIST_HTTP_PATH_V1, FeaturesResponseSchema, accountSettingsParse, normalizeActionsSettingsV1, projectSessionAccessCapabilitiesV1 } from '@happier-dev/protocol';
import { projectSessionSummaryV1, SessionStatusActionResultV1Schema } from '@happier-dev/protocol/sessions/control/contract';

import { configuration, reloadConfiguration } from '@/configuration';
import { writeStoredCredentialsForServerId } from '@/persistence';
import { DAEMON_CONTROL_TOKEN_HEADER } from '@/daemon/controlHttp';
import { registerDaemonExternalActionRoute } from '@/daemon/externalActions/registerDaemonExternalActionRoute';
import { installDaemonMachineAdmissionTransport } from '@/daemon/machineAdmissionTransport';
import { SIGNED_ROOT_ACTION_EXECUTE_PATH } from '@/daemon/externalActions/signedRootActionControl';
import { createAccountEncryptionCurrentnessFixture, createCurrentSessionProjectionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { encodeBase64, encryptLegacy } from '@/api/encryption';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import {
  bindExternalActionExecutionAuthorizationHttpPathV1,
  ExternalActionExecutionAuthorizationRequestV1Schema,
  ExternalActionExecutionAuthorizationV1Schema,
  ExternalActionRequestEnvelopeV1Schema,
} from '@happier-dev/protocol/actions/externalActionApi';
import { createInMemoryReviewRecordPortV1 } from '../../../../../packages/protocol/src/reviews/reviewArtifactV1.testkit';
import { ReviewHumanActionStateV1Schema, ReviewReviewersSetInputV1Schema } from '@happier-dev/protocol/reviews/reviewHumanV1';
import { ScmComparisonCaptureInputSchema, ScmComparisonCaptureOutputSchema } from '@happier-dev/protocol/scm/diffSummary';
import { EXTERNAL_SESSION_MATERIALIZE_START_ACTION_ID, REVIEW_HUMAN_ACTION_IDS_V1, REVIEW_NEW_ROUND_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { ReviewCommentV1Schema } from '@happier-dev/protocol/reviews/comments/v1';
import { SessionSpawnNewInputV2Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import { DiscussionSecondOpinionPreviewV1Schema } from '@happier-dev/protocol/discussions/secondOpinion';
import { DiscussionInviteInputV1Schema } from '@happier-dev/protocol/discussions/actions';
import type { ActionExecuteResult, ActionExecutorDeps } from '@happier-dev/protocol';
import { createActionOperationRunner } from '@/daemon/actionOperations/actionOperationRunner';
import { createActionOperationStore } from '@/daemon/actionOperations/actionOperationStore';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { ACCOUNT_API_TOKEN_SELF_HTTP_PATH_V1 } from '@happier-dev/protocol/auth/accountApiTokens';
import { PRIVATE_LABEL_RECIPIENT_CENSUS_PATH } from '@happier-dev/protocol/crypto/privateLabelRecipientCensusV1';
import { createMachineInstallationIdentityFixture } from '../../../../../packages/tests/src/testkit/machineIdentity';
import * as installationStore from '@/daemon/identity/store';
import { readMachineSecretGrantTestSeedForIdentity } from '@/deployments/secrets/machineSecretGrant.testkit';
import { testAccountActionCustody } from '@/rpc/handlers/externalAction.testkit';

beforeEach(() => { vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity); });

const {
  createCliActionExecutor,
  ensureCliActionPolicySettings,
  fetchSessionById,
  fetchSessionsPage,
  importHistoricalSessionTranscript,
  lookupSessionsByTags,
  readSettings,
  daemonPost,
  resolveCurrentAccountMachineTarget,
  resolveLiveDaemonControlTargetForServer,
} = vi.hoisted(() => ({
  createCliActionExecutor: vi.fn(),
  ensureCliActionPolicySettings: vi.fn(),
  fetchSessionById: vi.fn(),
  fetchSessionsPage: vi.fn(),
  importHistoricalSessionTranscript: vi.fn(),
  lookupSessionsByTags: vi.fn(),
  readSettings: vi.fn(),
  daemonPost: vi.fn(),
  resolveCurrentAccountMachineTarget: vi.fn(),
  resolveLiveDaemonControlTargetForServer: vi.fn(),
}));

vi.mock('./createCliActionExecutor', () => ({
  createCliActionExecutor,
}));

vi.mock('./ensureCliActionPolicySettings', () => ({
  ensureCliActionPolicySettings,
}));

vi.mock('@/session/transport/http/sessionsHttp', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/session/transport/http/sessionsHttp')>(),
  fetchSessionById,
  fetchSessionsPage,
  importHistoricalSessionTranscript,
  lookupSessionsByTags,
}));

vi.mock('@/persistence', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/persistence')>(),
  readSettings,
  readSettingsWithServerProfileObservations: readSettings,
}));

vi.mock('@/api/machine/resolveCurrentAccountMachineTarget', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/api/machine/resolveCurrentAccountMachineTarget')>(),
  resolveCurrentAccountMachineTarget,
}));

// Keep daemon control parsing and publication inspection real beneath the HTTP boundary.
vi.mock('@/daemon/controlHttp', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/daemon/controlHttp')>(),
  daemonPost,
}));

vi.mock('@/daemon/multiDaemon', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/daemon/multiDaemon')>(),
  resolveLiveDaemonControlTargetForServer,
}));

const SYNTHETIC_API_TOKEN = 'hap_v1_11111111-1111-4111-8111-111111111111_' + 'A'.repeat(43);
const exactSessionId = 'c123456789012345678901234';
const testDaemonControlToken = 'captured-account-control';

function syntheticAccountToken(accountId: string): string {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${encode({ alg: 'none', typ: 'JWT' })}.${encode({ sub: accountId,
    provenance: { v: 1, kind: 'account', authority: 'present_user' } })}.signature`;
}

async function withPublishedAccountDaemon(run: (fixture: Readonly<{
  credentials: Readonly<{ token: string; encryption: null; credentialProvenance: 'stored_session' }>;
  serverId: string;
  serverApiUrl: string;
  daemonTarget: Readonly<{ pid: number; httpPort: number; startedWithCliVersion: string; controlToken: string; machineId: string; accountId: string }>;
  withdrawPublication(): Promise<void>;
}>) => Promise<void>): Promise<void> {
  if (!patActionEndpoint) throw new Error('Expected the existing Home HTTP fixture');
  const taskDir = await mkdtemp(join(tmpdir(), 'happier-captured-account-daemon-'));
  const originalHomeDir = process.env.HAPPIER_HOME_DIR;
  const serverId = 'cloud';
  const daemonTarget = { pid: process.pid, httpPort: Number(new URL(patActionEndpoint).port), startedWithCliVersion: 'test',
    controlToken: testDaemonControlToken, machineId: 'machine-local', accountId: 'account-1' };
  const statePath = join(taskDir, 'servers', serverId, 'daemon.state.json');
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const credentials = { token: `${encode({ alg: 'none', typ: 'JWT' })}.${encode({ sub: daemonTarget.accountId,
    session: 'captured-account-session', tokenEpoch: 7,
    provenance: { v: 1, kind: 'account', authority: 'present_user' } })}.signature`,
    encryption: null, credentialProvenance: 'stored_session' } as const;
  try {
    await mkdir(join(taskDir, 'servers', serverId), { recursive: true });
    // OS publication is the mocked boundary; the actual reader consumes the
    // captured Account/Machine pair rather than a synthesized reader result.
    await writeFile(statePath, JSON.stringify({ ...daemonTarget, startedAt: Date.now() }), 'utf8');
    process.env.HAPPIER_HOME_DIR = taskDir;
    reloadConfiguration();
    await updateMachineRegistration(() => ({ machineId: daemonTarget.machineId,
      accountId: daemonTarget.accountId }), serverId);
    const actual = await vi.importActual<typeof import('@/daemon/multiDaemon')>('@/daemon/multiDaemon');
    resolveLiveDaemonControlTargetForServer.mockImplementation(actual.resolveLiveDaemonControlTargetForServer);
    expect(await actual.resolveLiveDaemonControlTargetForServer(serverId)).toEqual(daemonTarget);
    await run({ credentials, serverId, serverApiUrl: patActionEndpoint, daemonTarget,
      withdrawPublication: async () => { await rm(statePath); } });
  } finally {
    if (originalHomeDir === undefined) delete process.env.HAPPIER_HOME_DIR;
    else process.env.HAPPIER_HOME_DIR = originalHomeDir;
    reloadConfiguration();
    await rm(taskDir, { recursive: true, force: true });
  }
}
type MockActionResponse = Readonly<{
  statusCode: number;
  body: Readonly<Record<string, unknown>>;
}>;
type FetchLike = (input: URL, init?: RequestInit) => MockActionResponse | Promise<MockActionResponse>;

let patActionServer: Server | null = null;
let patActionEndpoint: string | null = null;
let patActionFetch: FetchLike | null = null;
let originalServerUrl: string | undefined;
let originalWebappUrl: string | undefined;

function installPatActionTransportMock(fetch: FetchLike): void {
  patActionFetch = fetch;
}

// Home HTTP supplies one installed publication and returns a proof bound to
// the exact envelope it received. The CLI still validates the binding.
function installSignedMachineHomeFixture(params: Readonly<{
  actionId: string;
  serverIdentityId: string;
  target: Readonly<{ machineId: string; accountId: string }>;
  execute(envelope: ReturnType<typeof ExternalActionRequestEnvelopeV1Schema.parse>): Promise<ActionExecuteResult>;
}>) {
  const { actionId, serverIdentityId, target } = params;
  const installation = createMachineInstallationIdentityFixture();
  const publication = { id: target.machineId, kind: 'persistent', active: true, installationId: installation.installationId,
    revokedAt: null, replacedByMachineId: null, dataEncryptionKey: null, runnerContentKeyBinding: null,
    ...installationKeysAnswerFixture({ publicKey: installation.publicKeyBase64, privateKey: installation.privateKeyBase64 }, installation.installationId),
    installationPublicKey: Buffer.from(installation.privateKeyBase64, 'base64url').subarray(32).toString('base64'),
    access: { custodian: { accountId: target.accountId, displayName: 'Owner' },
      role: 'manage', resourceMode: 'plain', accessState: 'ready' } };
  const authorizations = new Map<string, ReturnType<typeof ExternalActionExecutionAuthorizationV1Schema.parse>>();
  const mintPath = bindExternalActionExecutionAuthorizationHttpPathV1(actionId);
  installPatActionTransportMock(async (url, init) => {
    if (url.pathname === '/v1/account/encryption') return { statusCode: 200, body: { mode: 'plain', updatedAt: 1 } };
    if (url.pathname === `/v1/machines/${target.machineId}`) return { statusCode: 200, body: { machine: publication } };
    if (url.pathname === '/v1/features/authenticated') return { statusCode: 200,
      body: FeaturesResponseSchema.parse({ features: {}, capabilities: {} }) };
    if (url.pathname !== mintPath && url.pathname !== `/v1/actions/${actionId}`) {
      return { statusCode: 404, body: { error: 'fixture_route_not_found' } };
    }
    const request = ExternalActionExecutionAuthorizationRequestV1Schema.parse(JSON.parse(String(init?.body)));
    const envelope = ExternalActionRequestEnvelopeV1Schema.parse(request.envelope);
    if (!envelope.requestId) throw new Error('Expected the admitted request id');
    expect(request.machineId).toBe(target.machineId);
    expect(envelope.target).toEqual({ kind: 'machine', machineId: target.machineId });
    if (url.pathname === mintPath) {
      const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'fixture-home-proof',
        installationRecipient: installationRecipientAnswerFixture({ publicKey: installation.publicKeyBase64, privateKey: installation.privateKeyBase64 }, installation.installationId), binding: {
        accountId: target.accountId, authentication: { kind: 'account', tokenEpoch: 7 },
        serverIdentityId, machineId: target.machineId, custodianAccountId: target.accountId,
        installationId: installation.installationId, actionId, requestId: envelope.requestId, target: envelope.target,
        requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope), accountEncryptionMode: 'plain',
      } });
      authorizations.set(envelope.requestId, authorization);
      return { statusCode: 200, body: authorization };
    }
    const authorization = authorizations.get(envelope.requestId);
    expect(authorization).toBeDefined();
    // The named keys stay with the sender; the request carries the signed authorization alone.
    const { installationRecipient: _named, ...signed } = authorization!;
    expect(request.executionAuthorization).toMatchObject(signed);
    expect(request.executionAuthorization).not.toHaveProperty('installationRecipient');
    return { statusCode: 200, body: { v: 1, actionId, requestId: envelope.requestId, execution: await params.execute(envelope) } };
  });
}

async function readRequestBody(request: IncomingMessage): Promise<string> {
  let body = '';
  for await (const chunk of request) body += String(chunk);
  return body;
}

function requestHeaders(request: IncomingMessage): Record<string, string> {
  return Object.fromEntries(Object.entries(request.headers).flatMap(([name, value]) => {
    if (value === undefined) return [];
    return [[name, Array.isArray(value) ? value.join(', ') : value]];
  }));
}

async function handlePatActionRequest(request: IncomingMessage, response: import('node:http').ServerResponse): Promise<void> {
  if (request.method === 'POST' && request.url === '/ping'
      && request.headers['x-happier-daemon-token'] === testDaemonControlToken) {
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ status: 'ok' }));
    return;
  }
  const fetch = patActionFetch;
  const endpoint = patActionEndpoint;
  if (fetch === null || endpoint === null) {
    response.writeHead(503, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ error: 'test_action_transport_unavailable' }));
    return;
  }
  try {
    const requestBody = await readRequestBody(request);
    const result = await fetch(new URL(request.url ?? '/', endpoint), {
      method: request.method,
      headers: requestHeaders(request),
      body: requestBody,
    });
    response.writeHead(result.statusCode, { 'content-type': 'application/json' });
    // The real external Action route echoes the request identity, including
    // SDK-generated identities on mutating Actions.
    const envelope: unknown = requestBody ? JSON.parse(requestBody) : null;
    const requestId = envelope && typeof envelope === 'object' && 'requestId' in envelope
      ? envelope.requestId : undefined;
    response.end(JSON.stringify({ ...result.body,
      ...(result.body.v === 1 && typeof requestId === 'string' ? { requestId } : {}),
    }));
  } catch (error) {
    request.socket.destroy(error instanceof Error ? error : new Error(String(error)));
  }
}

function sessionListItem(id: string, tag?: string) {
  return {
    id,
    createdAt: 1,
    updatedAt: 2,
    active: true,
    activeAt: 2,
    share: null,
    encryption: null,
    ...(tag ? { tag } : {}),
  };
}

function sessionStatusResult(active = true) {
  return SessionStatusActionResultV1Schema.parse({
    session: projectSessionSummaryV1({
      row: { ...sessionListItem(exactSessionId), active },
      metadata: null,
      encryption: null,
    }),
  });
}

// The PAT route executes through the SDK, which settles every success through
// the Action's own declared output schema. A stub standing in for a successful
// execution has to be a real result of that Action; `PARSED_*` is what the
// schema returns to the caller, defaults included.
const HANDOFF_RESULT = {
  handoffId: 'handoff-1',
  status: { handoffId: 'handoff-1', status: 'completed', phase: 'finalizing' },
  workspace: { kind: 'none' },
} as const;
const PARSED_HANDOFF_RESULT = {
  ...HANDOFF_RESULT,
  status: { ...HANDOFF_RESULT.status, recoveryActions: [] },
} as const;

function apiSuccess(actionId: string, result: unknown): MockActionResponse {
  return {
    statusCode: 200,
    body: { v: 1, actionId, execution: { ok: true, result } },
  };
}

function isTokenSelfRead(input: Parameters<FetchLike>[0]): boolean {
  return new URL(String(input)).pathname === ACCOUNT_API_TOKEN_SELF_HTTP_PATH_V1;
}

/** What Home says about an ordinary token that names no Session or Machine. */
function unlimitedTokenSelf(): MockActionResponse {
  return { statusCode: 200, body: {
    accountId: 'account-1', accountEncryptionMode: 'plain', credentialId: '11111111-1111-4111-8111-111111111111',
    parentTokenId: null, expiresAt: null, grant: API_TOKEN_FULL_GRANT_V1, embedConfig: null,
  } };
}

function apiFailure(actionId: string, errorCode: string, details?: unknown): MockActionResponse {
  return {
    statusCode: 200,
    body: {
      v: 1,
      actionId,
      execution: {
        ok: false,
        errorCode,
        error: errorCode,
        ...(details === undefined ? {} : { details }),
      },
    },
  };
}

describe('createCliActionExecutorFromCredentials API Token transport', () => {
  it('keeps caller-bound update routing outside its strict semantic publication input', async () => {
    const requests: unknown[] = [];
    installPatActionTransportMock((_url, init) => {
      requests.push(JSON.parse(String(init?.body)));
      return apiSuccess('session.update.post', { sessionId: exactSessionId, persisted: true, localId: 'update-1' });
    });
    const executor = createCliActionExecutorFromCredentials({ credentials: {
      token: SYNTHETIC_API_TOKEN, encryption: null, credentialProvenance: 'api_token',
    } });
    expect(await executor.execute('session.update.post', { summary: 'Progress' }, {
      surface: 'cli', authority: 'account_automation', defaultSessionId: exactSessionId,
    })).toEqual({ ok: true, result: { sessionId: exactSessionId, persisted: true, localId: 'update-1' } });
    expect(requests).toEqual([{
      v: 1,
      requestId: expect.stringMatching(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i),
      target: { kind: 'session', sessionId: exactSessionId },
      input: { summary: 'Progress' },
    }]);
  });
  it.each([
    { source: 'source-home', destination: 'missing-destination-home', missing: 'missing-destination-home', homeRequests: null },
    { source: 'missing-source-home', destination: 'destination-home', missing: 'missing-source-home', homeRequests: null },
    { source: 'missing-source-home', destination: 'missing-destination-home', missing: 'missing-destination-home', homeRequests: null },
    { source: 'source-home', destination: 'destination-home', missing: null, homeRequests: 2 },
    { source: 'destination-home', destination: 'destination-home', missing: null, homeRequests: 1 },
  ])('settles qualified copy from $source to $destination', async ({
    source, destination, missing, homeRequests,
  }) => {
    await withPublishedAccountDaemon(async ({ credentials, serverApiUrl }) => {
      const profiles = Object.fromEntries(['source-home', 'destination-home'].map(id =>
        [id, { id, name: id, serverUrl: serverApiUrl, webappUrl: serverApiUrl }]));
      const settings = { servers: profiles };
      readSettings.mockResolvedValue(settings);
      if (destination === 'missing-destination-home') {
        // Complete the destination profile read before the equivalence read
        // returns. Vitest also fails the run on any unhandled rejection.
        readSettings.mockResolvedValueOnce(settings).mockImplementationOnce(async () => {
          await new Promise<void>(resolve => setImmediate(resolve));
          return settings;
        });
      }
      await writeStoredCredentialsForServerId('source-home', { ...credentials, token: 'fixture-source-bearer' });
      const requests: string[] = [];
      installPatActionTransportMock(url => {
        requests.push(url.pathname);
        return { statusCode: 200, body: FeaturesResponseSchema.parse({ features: {}, capabilities: {} }) };
      });
      // A mismatched fixed URL provides an observable stop after both Home
      // lookups succeeded, before the Action can perform any remote effects.
      const executor = createCliActionExecutorFromCredentials(missing === null
        ? { credentials, serverId: destination, serverApiUrl: 'https://other-home.example.test' }
        : { credentials });
      const result = await executor.execute('daemon.filesystem.copy', { kind: 'target_copy',
        source: { serverId: source, machineId: 'source', rootPath: '/source', path: 'file.dat' },
        destination: { serverId: destination, machineId: 'destination', rootPath: '/destination', path: 'copy.dat' },
        overwrite: false, recursive: false }, { surface: 'mcp' });
      expect(result, result.ok ? undefined : result.error).toEqual(missing
        ? { ok: false, errorCode: 'target_unavailable', error: `Server profile not found: ${missing}` }
        : { ok: false, errorCode: 'not_authenticated', error: 'not_authenticated' });
      if (homeRequests !== null) {
        expect(requests).toEqual(Array.from({ length: homeRequests }, () => '/v1/features/authenticated'));
      }
    });
  });
  it.each(['same-Account refresh', 'different Account', 'logout'] as const)(
    'selects qualified-copy credentials after %s', async selection => {
      await withPublishedAccountDaemon(async ({ credentials, serverApiUrl }) => {
        const homeId = 'copy-home';
        readSettings.mockResolvedValue({ servers: {
          [homeId]: { id: homeId, name: homeId, serverUrl: serverApiUrl, webappUrl: serverApiUrl },
        } });
        const [header, payload, signature] = credentials.token.split('.');
        const refreshedPayload = { ...JSON.parse(Buffer.from(payload, 'base64url').toString()),
          ...(selection === 'different Account' ? { sub: 'other-account' } : {}), iat: 2 };
        const refreshed = { ...credentials,
          token: `${header}.${Buffer.from(JSON.stringify(refreshedPayload)).toString('base64url')}.${signature}` };
        const readCredentials = vi.fn(async () => selection === 'logout' ? null : refreshed);
        const homeRequests: string[] = [];
        installPatActionTransportMock((url, init) => {
          homeRequests.push(url.pathname);
          expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${refreshed.token}`);
          return { statusCode: 200, body: FeaturesResponseSchema.parse({ features: {}, capabilities: {} }) };
        });
        const executor = createCliActionExecutorFromCredentials({ credentials, readCredentials,
          serverId: homeId, serverApiUrl: 'https://other-home.example.test' });
        // The fixed URL mismatch stops admitted refreshes before a byte effect;
        // logout or an Account replacement must stop before any Home request.
        await expect(executor.execute('daemon.filesystem.copy', { kind: 'target_copy',
          source: { serverId: homeId, machineId: 'source', rootPath: '/source', path: 'file.dat' },
          destination: { serverId: homeId, machineId: 'destination', rootPath: '/destination', path: 'copy.dat' },
          overwrite: false, recursive: false }, { surface: 'mcp' }))
          .resolves.toEqual({ ok: false, errorCode: 'not_authenticated', error: 'not_authenticated' });
        expect(homeRequests).toEqual(selection === 'same-Account refresh' ? ['/v1/features/authenticated'] : []);
        expect(readCredentials).toHaveBeenCalledOnce();
      });
    },
  );
  it('refuses generic MCP byte transfers before the PAT transport can prepare one', async () => {
    installPatActionTransportMock(() => { throw new Error('A generic MCP caller opened a prepared transfer'); });
    const executor = createCliActionExecutorFromCredentials({ credentials: { token: SYNTHETIC_API_TOKEN, encryption: null } });
    const input = { rootPath: '/repo', path: 'file.dat', source: { sourceId: 'unowned-source', sizeBytes: 4 }, overwrite: false };
    const result = await executor.execute('daemon.filesystem.upload', input, { surface: 'mcp' });
    expect(result).toMatchObject({ ok: false, errorCode: 'filesystem_transfer_custody_required' });
    const prepared = await executor.prepare('daemon.filesystem.upload', input, { surface: 'mcp' });
    expect(prepared).toMatchObject({ kind: 'settled', result });
  });
  it('uses the daemon-owned Machine admission transport for credential-backed Actions without per-caller wiring', async () => {
    const actual = await vi.importActual<typeof import('./createCliActionExecutor')>('./createCliActionExecutor');
    createCliActionExecutor.mockImplementation(actual.createCliActionExecutor);
    const sessionsHttp = await vi.importActual<typeof import('@/session/transport/http/sessionsHttp')>('@/session/transport/http/sessionsHttp');
    fetchSessionById.mockImplementation(sessionsHttp.fetchSessionById);
    const secret = new Uint8Array(32).fill(3);
    const session = createCurrentSessionProjectionRecordFixture({ id: exactSessionId, encryptionMode: 'e2ee', active: true,
      metadata: encodeBase64(encryptLegacy({ v: 1, machineId: 'machine-1' }, secret)),
      effectiveAccess: { v: 1, level: 'owner', sources: [{ kind: 'owner' }], capabilities: projectSessionAccessCapabilitiesV1({ owner: true, grants: [] }) } });
    const get = vi.spyOn(axios, 'get').mockImplementation(async (url) => {
      if (String(url).endsWith('/v1/account/encryption/currentness')) return { status: 200, data: createAccountEncryptionCurrentnessFixture({ mode: 'e2ee' }) };
      if (String(url).includes(`/v2/sessions/${exactSessionId}`)) return { status: 200, data: { session } };
      if (String(url).endsWith('/v1/machines/machine-1')) return { status: 200, data: { machine: {
        id: 'machine-1', active: true, kind: 'persistent', revokedAt: null, replacedByMachineId: null, managedMachineRef: null,
      } } };
      throw new Error(`Unexpected fixture HTTP path: ${new URL(String(url)).pathname}`);
    });
    onTestFinished(() => get.mockRestore());
    const machineAdmissionTransport = vi.fn(async () => ({ status: 'accepted' as const, localId: 'input-1' }));
    const release = installDaemonMachineAdmissionTransport({
      serverId: configuration.activeServerId,
      transport: machineAdmissionTransport,
    });
    try {
      const executor = createCliActionExecutorFromCredentials({
        credentials: { token: syntheticAccountToken('account-1'), encryption: { type: 'legacy', secret }, credentialProvenance: 'stored_session' },
        machineId: 'machine-1', serverIdentityId: 'srv_test',
        actionsSettingsProvider: { getActionsSettings: () => normalizeActionsSettingsV1({ v: 1, actions: {} }) },
        resolveServerFeaturesSnapshot: async () => ({ status: 'ready', provenance: 'authenticated', features: FeaturesResponseSchema.parse({ features: {}, capabilities: {} }) }),
      });
      await expect(executor.execute('session.message.send', { sessionId: exactSessionId, message: 'Admit this input', localId: 'input-1', reply: 'none' },
        { surface: 'cli', authority: 'account_automation' })).resolves.toMatchObject({ ok: true, result: { status: 'accepted', localId: 'input-1' } });
      expect(machineAdmissionTransport).toHaveBeenCalledWith(expect.objectContaining({ sessionId: exactSessionId, targetMachineId: 'machine-1', localId: 'input-1' }), expect.anything());
    } finally {
      release();
    }
  }, 120_000);
  beforeAll(async () => {
    patActionServer = createServer((request, response) => {
      void handlePatActionRequest(request, response);
    });
    await new Promise<void>((resolve) => patActionServer?.listen(0, '127.0.0.1', () => resolve()));
    const address = patActionServer.address();
    if (address === null || typeof address === 'string') throw new Error('Expected PAT Action test endpoint.');
    patActionEndpoint = `http://127.0.0.1:${address.port}`;
    originalServerUrl = process.env.HAPPIER_SERVER_URL;
    originalWebappUrl = process.env.HAPPIER_WEBAPP_URL;
    process.env.HAPPIER_SERVER_URL = patActionEndpoint;
    process.env.HAPPIER_WEBAPP_URL = patActionEndpoint;
    reloadConfiguration();
  });

  afterAll(async () => {
    patActionFetch = null;
    const server = patActionServer;
    patActionServer = null;
    patActionEndpoint = null;
    await new Promise<void>((resolve) => server?.close(() => resolve()) ?? resolve());
    if (originalServerUrl === undefined) delete process.env.HAPPIER_SERVER_URL;
    else process.env.HAPPIER_SERVER_URL = originalServerUrl;
    if (originalWebappUrl === undefined) delete process.env.HAPPIER_WEBAPP_URL;
    else process.env.HAPPIER_WEBAPP_URL = originalWebappUrl;
    reloadConfiguration();
  });

  beforeEach(async () => {
    createCliActionExecutor.mockReset();
    createCliActionExecutor.mockReturnValue({
      prepare: vi.fn(),
      execute: vi.fn(async () => ({ ok: false, errorCode: 'local_executor_used', error: 'local_executor_used' })),
    });
    ensureCliActionPolicySettings.mockReset();
    fetchSessionById.mockReset();
    fetchSessionsPage.mockReset();
    importHistoricalSessionTranscript.mockReset();
    lookupSessionsByTags.mockReset();
    readSettings.mockReset();
    daemonPost.mockReset();
    resolveLiveDaemonControlTargetForServer.mockReset();
    resolveCurrentAccountMachineTarget.mockReset();
    await updateMachineRegistration(() => ({ machineId: 'machine-selected' }));
    const legacySessionRouteUsed = () => Promise.reject(new Error('legacy_session_route_used'));
    fetchSessionById.mockImplementation(legacySessionRouteUsed);
    fetchSessionsPage.mockImplementation(legacySessionRouteUsed);
    lookupSessionsByTags.mockImplementation(legacySessionRouteUsed);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    patActionFetch = null;
    if (patActionEndpoint) {
      process.env.HAPPIER_SERVER_URL = patActionEndpoint;
      reloadConfiguration();
    }
  });

  it('composes Account-server-owned Actions into the executor used by the daemon ingress', async () => {
    const actual = await vi.importActual<typeof import('./createCliActionExecutor')>('./createCliActionExecutor');
    createCliActionExecutor.mockImplementation(actual.createCliActionExecutor);
    const selectedServerApiUrl = 'https://selected-home.example.test';
    const token = syntheticAccountToken('account-1');
    // The canonical Account-server adapter issues `axios.request`, so the
    // interception must sit there. Only the selected Home with the executor's
    // own bearer answers; every other endpoint or credential is unreachable,
    // which is what makes the resolved value evidence that the fixed Home
    // survived the post-construction `HAPPIER_SERVER_URL` change.
    const request = vi.spyOn(axios, 'request').mockImplementation(async (config) => {
      const url = String((config as { url?: unknown } | undefined)?.url ?? '');
      const headers = (config as { headers?: Record<string, unknown> } | undefined)?.headers ?? {};
      if (
        url !== `${selectedServerApiUrl}${ACCOUNT_API_TOKENS_LIST_HTTP_PATH_V1}`
        || headers.Authorization !== `Bearer ${token}`
      ) {
        throw Object.assign(new Error('getaddrinfo ENOTFOUND'), { code: 'ENOTFOUND' });
      }
      return { status: 200, data: { tokens: [] } };
    });
    onTestFinished(() => request.mockRestore());

    const executor = createCliActionExecutorFromCredentials({
      credentials: {
        token,
        encryption: null,
        credentialProvenance: 'stored_session',
      },
      serverId: 'selected-home',
      serverApiUrl: selectedServerApiUrl,
      serverIdentityId: 'srv_selected',
      actionsSettingsProvider: { getActionsSettings: () => normalizeActionsSettingsV1({ v: 1, actions: {} }) },
    });

    process.env.HAPPIER_SERVER_URL = 'https://post-construction-attacker.example.test';
    reloadConfiguration();

    await expect(executor.execute('account.apiTokens.list', {}, { surface: 'cli', authority: 'present_user' }))
      .resolves.toEqual({ ok: true, result: { tokens: [] } });
  });

  it.each([
    { name: 'completed local confirmation', external: false, explicitAsk: false, confirmed: true, authority: 'present_user', nativeRequests: 1 },
    { name: 'explicit Ask policy', external: false, explicitAsk: true, confirmed: true, authority: 'present_user', nativeRequests: 0 },
    { name: 'a different Action confirmation', external: false, explicitAsk: false, confirmed: false, authority: 'present_user', nativeRequests: 0 },
    { name: 'automation authority', external: false, explicitAsk: false, confirmed: true, authority: 'account_automation', nativeRequests: 0 },
    { name: 'explicit external requester custody', external: true, explicitAsk: false, confirmed: true, authority: 'present_user', nativeRequests: 0 },
  ] as const)('uses current approval policy for show-once requester placement: $name', async ({ external, explicitAsk, confirmed, authority, nativeRequests }) => {
    const actual = await vi.importActual<typeof import('./createCliActionExecutor')>('./createCliActionExecutor');
    createCliActionExecutor.mockImplementation(actual.createCliActionExecutor);
    const daemon = await vi.importActual<typeof import('@/daemon/multiDaemon')>('@/daemon/multiDaemon');
    resolveLiveDaemonControlTargetForServer.mockImplementation(daemon.resolveLiveDaemonControlTargetForServer);
    // Native Home HTTP is the boundary. Reaching its refusal proves that the
    // confirmed local caller retained execution; no fixture ever mints a secret.
    let minted = 0;
    const request = vi.spyOn(axios, 'request').mockImplementation(async config => {
      const { pathname } = new URL(String(config.url));
      // A person at the CLI first asks Home whether this sign-in owns a Full computer; this one doesn't.
      if (pathname === '/v1/account/sign-ins/list') return { status: 200, data: { signIns: [], legacySignIns: 'none' } };
      expect(pathname).toBe(ACCOUNT_API_TOKENS_CREATE_HTTP_PATH_V1);
      minted++;
      return { status: 403, data: { error: 'present_user_required' } };
    });
    installPatActionTransportMock(url => {
      if (url.pathname === '/v1/account/encryption/currentness') return { statusCode: 200,
        body: createAccountEncryptionCurrentnessFixture({ mode: 'plain' }) };
      if (url.pathname === PRIVATE_LABEL_RECIPIENT_CENSUS_PATH) return { statusCode: 200,
        body: { contentEncryptionMode: 'plain', recipients: [] } };
      return { statusCode: 404, body: { error: 'fixture_route_not_found' } };
    });
    const admission = vi.spyOn(axios, 'post').mockImplementation(async url =>
      new URL(String(url)).pathname === PRIVATE_LABEL_RECIPIENT_CENSUS_PATH
        ? { status: 200, data: { contentEncryptionMode: 'plain', recipients: [] } }
        : { status: 503, data: { error: 'admission_unavailable' } });
    onTestFinished(() => { request.mockRestore(); admission.mockRestore(); });
    const executor = createCliActionExecutorFromCredentials({
      credentials: { token: syntheticAccountToken('account-1'), encryption: null, credentialProvenance: 'stored_session' },
      machineId: 'machine-local', serverId: 'selected-home', serverApiUrl: patActionEndpoint!, serverIdentityId: 'srv_selected',
      ...(external ? { externalActionClient: true } : {}),
      actionsSettingsProvider: { getActionsSettings: () => normalizeActionsSettingsV1({ v: 1,
        actions: explicitAsk ? { 'account.apiTokens.create': { approvalRequiredSurfaces: ['cli'] } } : {} }) },
    });
    await expect(executor.execute('account.apiTokens.create', { tokenId: '11111111-1111-4111-8111-111111111111', label: 'Local custody' },
      { surface: 'cli', authority, presentUserConfirmation: { actionId: confirmed ? 'account.apiTokens.create' : 'account.apiTokens.revoke' } }))
      .resolves.toMatchObject({ ok: false, ...(nativeRequests ? { errorCode: 'present_user_required' } : {}) });
    expect(minted).toBe(nativeRequests);
  });

  it('resumes its own deferred root approval and returns the decision-held live result', async () => {
    const actual = await vi.importActual<typeof import('./createCliActionExecutor')>('./createCliActionExecutor');
    createCliActionExecutor.mockImplementation(actual.createCliActionExecutor);
    const pending = { ok: true, result: { kind: 'approval_request_created',
      actionId: 'connectedServices.authentication.beginConnect', artifactId: 'root-connect-approval' } };
    daemonPost.mockResolvedValue(pending);
    const raw = { status: 'awaitingManual', attemptId: 'attempt-connect' };
    // This callback is the terminal's human/--yes boundary. The daemon HTTP
    // boundary supplies the receipt; real CLI placement consumes its decision.
    const onApprovalRequested = vi.fn(async (artifactId: string) => {
      expect(artifactId).toBe('root-connect-approval');
      return { ok: true as const,
        result: { ok: true, status: 'executed', liveExecution: { ok: true, result: raw } } };
    });
    await withPublishedAccountDaemon(async ({ credentials, serverId, serverApiUrl, daemonTarget }) => {
      const executor = createCliActionExecutorFromCredentials({ credentials, serverId, serverApiUrl,
        serverIdentityId: 'srv_home', externalActionClient: true, onApprovalRequested });
      const input = { service: { pluginId: 'example.accounts', localId: 'service' }, modeId: 'manual' };
      await expect(executor.execute('connectedServices.authentication.beginConnect', input,
        { surface: 'cli', authority: 'present_user' })).resolves.toEqual({ ok: true, result: raw });
      expect(daemonPost).toHaveBeenCalledWith(SIGNED_ROOT_ACTION_EXECUTE_PATH,
        { actionId: 'connectedServices.authentication.beginConnect', input, actionRequestId: expect.any(String) },
        expect.objectContaining({ target: daemonTarget, mutation: true }));
      expect(onApprovalRequested).toHaveBeenCalledOnce();
    });
  });

  it('routes only ordinary attested stored-session CLI root clients through their captured Account daemon', async () => {
    daemonPost.mockResolvedValue({
      ok: true,
      result: { machines: [] },
    });
    await withPublishedAccountDaemon(async ({ credentials, serverId, serverApiUrl, daemonTarget }) => {
      const executor = createCliActionExecutorFromCredentials({ credentials, serverId, serverApiUrl,
        machineId: daemonTarget.machineId, externalActionClient: true });
      await expect(executor.execute('machines.list', { limit: 10 },
        { surface: 'cli', authority: 'present_user', actionRequestId: 'request-signed' }))
        .resolves.toEqual({ ok: true, result: { machines: [] } });
      expect(daemonPost).toHaveBeenCalledWith(SIGNED_ROOT_ACTION_EXECUTE_PATH, {
        actionId: 'machines.list', input: { limit: 10 }, target: { kind: 'machine', machineId: 'machine-local' },
        actionRequestId: 'request-signed',
      }, expect.objectContaining({ target: daemonTarget, mutation: false }));
      daemonPost.mockClear();
      await expect(executor.execute('machines.list', { limit: 10 },
        { surface: 'api', authority: 'account_automation', actionRequestId: 'request-api' }))
        .resolves.toMatchObject({ ok: false, errorCode: 'local_executor_used' });
      expect(daemonPost).not.toHaveBeenCalled();
    });
  });

  it.each(['daemon_control', 'current_process'] as const)('routes an Account composite Machine child through scoped Home admission (%s plugin owner)', async pluginActionExecutionOwner => {
    const actual = await vi.importActual<typeof import('./createCliActionExecutor')>('./createCliActionExecutor');
    createCliActionExecutor.mockImplementation(actual.createCliActionExecutor);
    await withPublishedAccountDaemon(async ({ credentials, serverId, serverApiUrl, daemonTarget }) => {
      const serverIdentityId = 'srv_home';
      const mintPath = bindExternalActionExecutionAuthorizationHttpPathV1('action.operations.get');
      const mint = vi.fn<FetchLike>((url, init) => {
        if (url.pathname === '/v1/account/encryption') return { statusCode: 200, body: { mode: 'plain', updatedAt: 1 } };
        expect(url.pathname).toBe(mintPath);
        const request = ExternalActionExecutionAuthorizationRequestV1Schema.parse(JSON.parse(String(init?.body)));
        expect(request.machineId).toBe(daemonTarget.machineId);
        expect(request.envelope).toMatchObject({ v: 2, requesterOperationRead: true,
          target: { kind: 'machine', machineId: daemonTarget.machineId } });
        return { statusCode: 409, body: { error: 'invalid_request', code: 'target_unavailable' } };
      });
      installPatActionTransportMock(mint);
      const executor = createCliActionExecutorFromCredentials({ credentials, serverId, serverApiUrl, serverIdentityId,
        pluginActionExecutionOwner, actionsSettingsProvider: {
          getActionsSettings: () => normalizeActionsSettingsV1({}), getAccountSettings: () => accountSettingsParse({}),
        } });
      const result = await executor.execute('wait', {
        target: { kind: 'action_operation', serverId: serverIdentityId, machineId: daemonTarget.machineId, operationId: 'operation-1' },
        condition: { kind: 'terminal' },
      }, { surface: 'cli', authority: 'present_user' });
      expect(result).toMatchObject({ ok: true, result: { disposition: 'target_unavailable' } });
      expect(mint.mock.calls.map(([url]) => url.pathname)).toEqual(['/v1/account/encryption', mintPath]);
      expect(daemonPost).not.toHaveBeenCalled();
    });
  });

  it('routes sibling Machine starts through Protocol and CLI transport without conflicting on rejoin', async () => {
    const actual = await vi.importActual<typeof import('./createCliActionExecutor')>('./createCliActionExecutor');
    createCliActionExecutor.mockImplementation(actual.createCliActionExecutor);
    await withPublishedAccountDaemon(async ({ credentials, serverId, serverApiUrl, daemonTarget }) => {
      const serverIdentityId = 'srv_home';
      const actionsSettings = normalizeActionsSettingsV1({ v: 1, approvalWaivedSurfaces: {
        'discussion.second_opinion.start': ['cli'], 'discussion.create': ['cli'], 'discussion.invite': ['cli'],
        'discussion.post': ['cli'], 'session.spawn_new': ['cli'],
      } });
      const transport = createCliActionExecutorFromCredentials({ credentials, serverId, serverApiUrl, serverIdentityId,
        machineId: daemonTarget.machineId, externalActionClient: true,
        actionsSettingsProvider: { getActionsSettings: () => actionsSettings,
          getAccountSettings: () => accountSettingsParse({ actionsSettingsV1: actionsSettings }) } });
      const nativeStarts: string[] = [], requestIds: Array<string | undefined> = [];
      const runner = createActionOperationRunner({ store: createActionOperationStore(), resolveAction: actionId => ({
        actionId, title: getActionSpec('session.spawn_new').title, operation: getActionSpec('session.spawn_new').operation,
      }) });
      installSignedMachineHomeFixture({ actionId: 'session.spawn_new', serverIdentityId, target: daemonTarget,
        execute: async envelope => {
          requestIds.push(envelope.requestId);
          const input = SessionSpawnNewInputV2Schema.parse(envelope.input);
          expect(input.executionTarget.machineId).toBe(daemonTarget.machineId);
          return runner.observe({ actionId: 'session.spawn_new', input, requestId: envelope.requestId,
            scope: { accountId: daemonTarget.accountId, machineId: daemonTarget.machineId }, execute: async () => {
              nativeStarts.push(input.creationKey!);
              return { ok: true, result: { type: 'success', disposition: 'created', sessionId: `session-${input.creationKey}`,
                executionTarget: input.executionTarget, organizationPlacement: { sectionId: null, tagIds: [] }, initialInput: { status: 'notRequested' } } };
            } });
        } });
      const reviewers = ['reviewer-a', 'reviewer-b'].map(participantSlotId => ({ participantSlotId,
        selection: { kind: 'model' as const, launch: { executionTarget: { serverId, machineId: daemonTarget.machineId },
          directory: { kind: 'path' as const, path: '/repo' },
          agentTarget: { kind: 'agent' as const, identity: { pluginId: 'happier.agent.codex', localId: 'codex' } }, permissionMode: 'read-only' as const } } }));
      const source = { kind: 'session' as const, message: { kind: 'session' as const, session: { serverId, sessionId: 'source' }, messageId: 'answer' } };
      const preview = DiscussionSecondOpinionPreviewV1Schema.parse({ source, sourceContentReady: true,
        sourceAudienceAccountIds: [daemonTarget.accountId], discussionAudienceAccountIds: [daemonTarget.accountId],
        missingDiscussionSourceAccountIds: [], discussionDisclosure: { ok: true }, canGrantSource: true,
        reviewers: reviewers.map(reviewer => ({ ...reviewer, sourceAccess: 'read', runtimeAccountId: daemonTarget.accountId,
          audienceAccountIds: [daemonTarget.accountId], missingSourceAccountIds: [], canGrantSource: true, disclosure: { ok: true } })) });
      const deps: Partial<ActionExecutorDeps> = {
        routeHostChildAction: ({ actionId, input, context }) => actionId === 'session.spawn_new'
          ? transport.execute(actionId, input, context) : Promise.resolve(null),
        sessionTranscriptGet: async () => ({ ok: true, sessionId: 'source', items: [{ id: 'answer', semanticRole: 'assistant',
          role: 'assistant', kind: 'message', createdAt: 1, text: 'Source answer' }], nextCursor: null, hasMore: false,
          diagnostics: { rawRowsScanned: 1, pagesFetched: 1, scanLimitReached: false, payloadTruncations: 0 } }),
        discussionAction: async ({ actionId, input }) => {
          if (actionId === 'discussion.second_opinion.start') return { ok: true, value: preview };
          if (actionId === 'discussion.invite') {
            const invite = DiscussionInviteInputV1Schema.parse(input);
            if (invite.participant.kind !== 'model') throw new Error('Expected model invitation');
            return { discussionId: 'opinion', ownerAccountId: daemonTarget.accountId, access: 'owner', grants: [], changed: true,
              modelParticipant: { participant: { kind: 'model', participantSlotId: invite.participant.participantSlotId },
                launch: invite.participant.launch, sessionId: null, answerPolicy: 'when_addressed', createdAt: 1 } };
          }
          if (actionId === 'discussion.post') return { ok: false, errorCode: 'fixture_after_invites', error: 'fixture_after_invites' };
          if (actionId !== 'discussion.create') throw new Error(`Unexpected Discussion HTTP operation: ${actionId}`);
          return { v: 1, serverId, firstMessage: { id: 'quote', discussionId: 'opinion', localId: 'quote-opinion', seq: 1,
            authorAccountId: null, accountActor: null, producerV1: null, createdAt: 1, mentionedAccountIds: [],
            content: { v: 1, parts: [{ t: 'text', text: 'Source answer' }] },
            messageRef: { kind: 'discussion', discussion: { serverId, discussionId: 'opinion' }, messageId: 'quote' } },
            discussion: { id: 'opinion', ownerAccountId: daemonTarget.accountId, access: 'owner', encryptionMode: 'plain',
              keyReadiness: true, dataEncryptionKey: null, anchor: null, creationLocalId: 'create-opinion', title: 'Two reviewers',
              latestMessage: { id: 'quote', localId: 'quote-opinion', seq: 1, authorAccountId: null, accountActor: null, producerV1: null, createdAt: 1 },
              messageSeq: 1, lastReadSeq: 0, unreadCount: 0, unreadMentionCount: 0, recentAuthorAccountIds: [], archivedAt: null,
              capabilities: { postMessages: true, rename: true, archive: true, restore: false, askAgent: true,
                sendToSession: true, manageAccess: true, leave: false } } };
        },
      };
      const executor = createActionExecutor(deps as ActionExecutorDeps);
      const context = { surface: 'cli' as const, authority: 'present_user' as const, serverId, serverIdentityId,
        actionRequestId: 'two-reviewer-root', actionsSettings };
      const input = { intent: 'ask', title: 'Two reviewers', question: 'Review this', source, reviewers, confirmedPreview: preview,
        retry: { creationLocalId: 'create-opinion', quoteLocalId: 'quote-opinion', questionLocalId: 'ask-opinion' },
        project: { machineId: daemonTarget.machineId, directory: '/repo' } };
      for (let retry = 0; retry < 2; retry++) {
        const result = await executor.execute('discussion.second_opinion.start', input, context);
        expect(result, JSON.stringify(result)).toMatchObject({
          ok: true, result: { status: 'pending', stage: 'ask', errorCode: 'fixture_after_invites' },
        });
      }
      expect(nativeStarts).toEqual(['reviewer-a', 'reviewer-b']);
      expect(requestIds).toHaveLength(4);
      expect(requestIds[0]).toEqual(expect.any(String));
      expect(requestIds[1]).not.toBe(requestIds[0]);
      expect(requestIds.slice(2)).toEqual(requestIds.slice(0, 2));
    });
  });

  it('keeps stored-session plugin installation on signed Machine ingress and preserves the HTTP approval refusal for a PAT', async () => {
    await withPublishedAccountDaemon(async ({ credentials, serverId, serverApiUrl, daemonTarget }) => {
      const serverIdentityId = 'srv_home';
      const installed = vi.fn(async () => ({ ok: true as const, result: { installed: true } }));
      installSignedMachineHomeFixture({ actionId: 'plugins.install', serverIdentityId, target: daemonTarget,
        execute: async envelope => {
          expect(envelope.input).toEqual({ source: '/workspace/plugin' });
          return await installed();
        } });
      const signedRoot = createCliActionExecutorFromCredentials({ credentials, serverId, serverApiUrl, serverIdentityId,
        actionsSettingsProvider: { getActionsSettings: () => normalizeActionsSettingsV1({}),
          getAccountSettings: () => accountSettingsParse({}) } });
      await expect(signedRoot.execute('plugins.install', { source: '/workspace/plugin' },
        { surface: 'cli', authority: 'present_user' })).resolves.toEqual({ ok: true, result: { installed: true } });
      expect(installed).toHaveBeenCalledOnce();
      expect(daemonPost).not.toHaveBeenCalled();
    });

    const patRequests: URL[] = [];
    installPatActionTransportMock(url => {
      if (url.pathname === '/v1/features/authenticated') return { statusCode: 200,
        body: FeaturesResponseSchema.parse({ features: {}, capabilities: {} }) };
      patRequests.push(url);
      return apiFailure('plugins.install', 'present_user_required');
    });
    const pat = createCliActionExecutorFromCredentials({
      credentials: {
        token: SYNTHETIC_API_TOKEN,
        encryption: null,
        credentialProvenance: 'api_token',
      },
      externalActionClient: true,
    });
    await expect(pat.execute(
      'plugins.install',
      { source: '/workspace/plugin' },
      { surface: 'cli', authority: 'present_user' },
    )).resolves.toMatchObject({ ok: false, errorCode: 'present_user_required' });
    expect(patRequests.map(url => url.pathname)).toEqual(['/v1/actions/plugins.install']);
  });

  it.each([undefined, { pluginId: 'happier.agent.ohmypi', localId: 'ohmypi' }])(
    'keeps untargeted CLI external materialize on signed Machine ingress for %j',
    async targetAgent => {
      const actionId = EXTERNAL_SESSION_MATERIALIZE_START_ACTION_ID;
      const result = { ok: false, error: { code: 'operation_conflict', message: 'Fixture daemon holds the admitted import' } };
      await withPublishedAccountDaemon(async ({ credentials, serverId, serverApiUrl, daemonTarget }) => {
        const serverIdentityId = 'srv_home';
        const input = { request: {
          v: 1, sessionId: exactSessionId, idempotencyKey: 'untargeted-materialize', plan: 'materialize',
          targetStorageMode: 'external-linked', targetRuntimeMode: null, ...(targetAgent ? { targetAgent } : {}),
        } };
        const receive = vi.fn(async () => ({ ok: true as const, result }));
        installSignedMachineHomeFixture({ actionId, serverIdentityId, target: daemonTarget,
          execute: async envelope => {
            expect(envelope.input).toEqual(input);
            return await receive();
          },
        });
        const executor = createCliActionExecutorFromCredentials({
          credentials, externalActionClient: true, serverId, serverApiUrl, serverIdentityId,
          actionsSettingsProvider: { getActionsSettings: () => normalizeActionsSettingsV1({}),
            getAccountSettings: () => accountSettingsParse({}) },
        });
        await expect(executor.execute(actionId, input, { surface: 'cli', authority: 'present_user' }))
          .resolves.toEqual({ ok: true, result });
        expect(receive).toHaveBeenCalledOnce();
      });
    },
  );

  it('uses the fixed-Home daemon for Machine inventory until its publication is withdrawn', async () => {
    daemonPost.mockResolvedValue({
      ok: true,
      result: { machines: [] },
    });
    await withPublishedAccountDaemon(async ({ credentials, serverId, serverApiUrl, daemonTarget, withdrawPublication }) => {
      const executor = createCliActionExecutorFromCredentials({ credentials, externalActionClient: true, serverId, serverApiUrl });
      await expect(executor.execute(
        'machines.list',
        { limit: 10 },
        { surface: 'cli' },
      )).resolves.toEqual({ ok: true, result: { machines: [] } });
      expect(resolveLiveDaemonControlTargetForServer).toHaveBeenCalledWith(serverId);
      expect(daemonPost).toHaveBeenCalledWith(SIGNED_ROOT_ACTION_EXECUTE_PATH, {
        actionId: 'machines.list',
        input: { limit: 10 },
        actionRequestId: expect.any(String),
      }, expect.objectContaining({ target: daemonTarget, mutation: false }));

      const target = { kind: 'machine', machineId: daemonTarget.machineId } as const;
      await expect(executor.execute('machines.list', { limit: 10 }, {
        surface: 'cli', externalActionTarget: target,
      })).resolves.toEqual({ ok: true, result: { machines: [] } });
      expect(daemonPost).toHaveBeenLastCalledWith(SIGNED_ROOT_ACTION_EXECUTE_PATH, {
        actionId: 'machines.list', input: { limit: 10 }, target, actionRequestId: expect.any(String),
      }, expect.objectContaining({ target: daemonTarget, mutation: false }));

      await withdrawPublication();
      await expect(executor.execute(
        'machines.list',
        { limit: 10 },
        { surface: 'cli' },
      )).resolves.toEqual({
        ok: false,
        errorCode: 'local_executor_used',
        error: 'local_executor_used',
      });
      expect(daemonPost).toHaveBeenCalledTimes(2);
      const explicit = await executor.prepare('machines.list', { limit: 10 }, {
        surface: 'cli', externalActionTarget: target,
      });
      expect(explicit).toMatchObject({ kind: 'ready' });
    });
  });

  it('keeps an API Token on public HTTP even when a caller supplies a non-CLI surface', async () => {
    const fetch = vi.fn<FetchLike>(() => apiSuccess('action.spec.search', {
      actionSpecs: [],
    }));
    installPatActionTransportMock(fetch);
    const executor = createCliActionExecutorFromCredentials({
      credentials: {
        token: SYNTHETIC_API_TOKEN,
        encryption: null,
        credentialProvenance: 'api_token',
      },
      externalActionClient: true,
    });

    await expect(executor.execute(
      'action.spec.search',
      { limit: 10 },
      { surface: 'api', authority: 'present_user' },
    )).resolves.toEqual({
      ok: true,
      result: { actionSpecs: [] },
    });

    expect(daemonPost).not.toHaveBeenCalled();
    expect(createCliActionExecutor).not.toHaveBeenCalled();
    expect(fetch).toHaveBeenCalledOnce();
  });

  it('passes an exact full Session id directly to the PAT Action route without a lookup request', async () => {
    const fetch = vi.fn<FetchLike>(() => apiSuccess('session.status.get', sessionStatusResult()));
    installPatActionTransportMock(fetch);

    const executor = createCliActionExecutorFromCredentials({
      credentials: {
        token: SYNTHETIC_API_TOKEN,
        encryption: null,
        credentialProvenance: 'api_token',
      },
    });

    await expect(executor.execute(
      'session.status.get',
      { sessionId: exactSessionId },
      { surface: 'cli', actionRequestId: 'request-1' },
    )).resolves.toEqual({
      ok: true,
      result: sessionStatusResult(),
    });

    expect(createCliActionExecutor).not.toHaveBeenCalled();
    expect(ensureCliActionPolicySettings).not.toHaveBeenCalled();
    expect(fetchSessionById).not.toHaveBeenCalled();
    expect(fetchSessionsPage).not.toHaveBeenCalled();
    expect(lookupSessionsByTags).not.toHaveBeenCalled();
    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, init] = fetch.mock.calls[0] ?? [];
    expect(String(url)).toBe(new URL('v1/actions/session.status.get', configuration.apiServerUrl).toString());
    expect(init).toMatchObject({
      method: 'POST',
      headers: expect.objectContaining({ authorization: `Bearer ${SYNTHETIC_API_TOKEN}` }),
    });
    expect(JSON.parse(String(init?.body))).toEqual({
      v: 1,
      requestId: 'request-1',
      target: { kind: 'session', sessionId: exactSessionId },
      input: { sessionId: exactSessionId },
    });
  });

  it.each([
    ['Home describes the token', unlimitedTokenSelf()],
    ['Home can\'t describe the token right now', { statusCode: 503, body: { error: 'unavailable' } }],
  ])('routes persisted transcript reads for an exact inactive Session through the selected machine when %s', async (_name, self) => {
    resolveCurrentAccountMachineTarget.mockResolvedValue({
      kind: 'selected',
      target: { machineId: 'machine-remote', machineLabel: 'machine-remote' },
    });
    const fetch = vi.fn<FetchLike>((input) => isTokenSelfRead(input) ? self : apiSuccess('session.transcript.get', {
      ok: true,
      sessionId: exactSessionId,
      items: [],
      nextCursor: null,
      hasMore: false,
      diagnostics: {
        rawRowsScanned: 0,
        pagesFetched: 1,
        scanLimitReached: false,
        payloadTruncations: 0,
      },
    }));
    installPatActionTransportMock(fetch);

    const executor = createCliActionExecutorFromCredentials({
      credentials: {
        token: SYNTHETIC_API_TOKEN,
        encryption: null,
        credentialProvenance: 'api_token',
      },
      machineId: 'machine-remote',
    });

    await expect(executor.execute(
      'session.transcript.get',
      { sessionId: exactSessionId, limit: 10 },
      { surface: 'cli', defaultSessionId: null },
    )).resolves.toEqual(expect.objectContaining({ ok: true }));

    expect(resolveCurrentAccountMachineTarget).toHaveBeenCalledWith({
      token: SYNTHETIC_API_TOKEN,
      requestedMachineId: 'machine-remote',
    });
    expect(JSON.parse(String(fetch.mock.calls.at(-1)?.[1]?.body))).toEqual({
      v: 1,
      target: { kind: 'machine', machineId: 'machine-remote' },
      input: { sessionId: exactSessionId, limit: 10 },
    });
  });

  it('keeps explicit detached review engine discovery on its Machine despite a contextual Session', async () => {
    const actual = await vi.importActual<typeof import('@/api/machine/resolveCurrentAccountMachineTarget')>(
      '@/api/machine/resolveCurrentAccountMachineTarget',
    );
    resolveCurrentAccountMachineTarget.mockImplementation(actual.resolveCurrentAccountMachineTarget);
    const fetch = vi.fn<FetchLike>(() => apiSuccess('review.engines.list', { sessionId: null, items: [] }));
    installPatActionTransportMock(fetch);
    const executor = createCliActionExecutorFromCredentials({
      credentials: { token: SYNTHETIC_API_TOKEN, encryption: null, credentialProvenance: 'api_token' },
      machineId: 'machine-review',
    });

    await expect(executor.execute('review.engines.list', {
      sessionId: null, machineId: 'machine-review', scope: 'paths',
    }, { surface: 'cli', defaultSessionId: exactSessionId })).resolves.toEqual({
      ok: true, result: { sessionId: null, items: [] },
    });
    expect(JSON.parse(String(fetch.mock.calls[0]?.[1]?.body))).toEqual({
      v: 1, target: { kind: 'machine', machineId: 'machine-review' },
      input: { sessionId: null, machineId: 'machine-review', scope: 'paths' },
    });
  });

  it.each([undefined, exactSessionId])('captures a detached person-only Review on the explicit Machine with contextual Session %s', async (defaultSessionId) => {
    const actual = await vi.importActual<typeof import('@/api/machine/resolveCurrentAccountMachineTarget')>(
      '@/api/machine/resolveCurrentAccountMachineTarget',
    );
    resolveCurrentAccountMachineTarget.mockImplementation(actual.resolveCurrentAccountMachineTarget);
    const records = createInMemoryReviewRecordPortV1();
    const captures: ReturnType<typeof ScmComparisonCaptureInputSchema.parse>[] = [];
    let requested: ReturnType<typeof ReviewReviewersSetInputV1Schema.parse> | undefined;
    const person = { kind: 'person', principal: { kind: 'account', accountId: 'requested-person' }, required: true } as const;
    const comparisonId = 'c'.repeat(64);
    // Substitute Home HTTP, SCM and Artifact storage boundaries only. Both
    // Action executors and Review admission/settlement retain their real owners.
    const receiver = createActionExecutor({
      reviewRecords: () => records,
      scmActionExecute: async ({ actionId, input }) => {
        expect(actionId).toBe('scm.diffSummary.capture');
        captures.push(ScmComparisonCaptureInputSchema.parse(input));
        return ScmComparisonCaptureOutputSchema.parse({ success: true,
          comparison: { id: comparisonId, source: { kind: 'workingTree', area: 'both' },
            repository: { rootPath: '/workspace' }, endpoints: {}, inventory: { state: 'complete', files: [{ path: 'a.ts', changeKind: 'modified', binary: false, generated: false,
              lockfile: false, evidence: { state: 'available', unifiedDiff: '' }, occurrences: [] }], reasons: [] } },
          metadata: { sourceKey: comparisonId, source: { kind: 'workingTree', area: 'both' } },
        });
      },
      homeDomainAction: async ({ actionId, input }) => {
        expect(actionId).toBe(REVIEW_HUMAN_ACTION_IDS_V1.setReviewers);
        requested = ReviewReviewersSetInputV1Schema.parse(input);
        return ReviewHumanActionStateV1Schema.parse({ reviewId: requested.reviewId, roundOrdinal: requested.roundOrdinal,
          requests: [{ id: 'request', roundOrdinal: requested.roundOrdinal, principal: person.principal,
            required: true, needsAccess: false }], verdicts: [], needsYou: {
            reviewId: requested.reviewId, roundOrdinal: requested.roundOrdinal, reason: 'review_needs_you',
            needsYou: true, requestedVerdict: true, pendingDecisions: false, canSubmitVerdict: true,
          } });
      },
      executionRunStart: async () => { throw new Error('A person-only Review must not launch an Agent'); },
      workflowAction: async () => { throw new Error('A person-only Review must not launch a Workflow'); },
    } satisfies ActionExecutorDeps);
    installPatActionTransportMock(async (url, init) => {
      expect(url.pathname).toBe('/v1/actions/review.start');
      const envelope = ExternalActionRequestEnvelopeV1Schema.parse(JSON.parse(String(init?.body)));
      expect(envelope.target).toEqual({ kind: 'machine', machineId: 'machine-review' });
      const execution = await receiver.execute('review.start', envelope.input, {
        surface: 'cli', serverId: 'home', externalActionTarget: envelope.target,
      });
      return { statusCode: 200, body: { v: 1, actionId: 'review.start', execution } };
    });
    const executor = createCliActionExecutorFromCredentials({
      credentials: { token: SYNTHETIC_API_TOKEN, encryption: null, credentialProvenance: 'api_token' },
      machineId: 'machine-review', serverId: 'home', serverApiUrl: patActionEndpoint!,
    });
    const result = await executor.execute('review.start', { target: { kind: 'detached' }, cwd: '/workspace',
      scope: 'changes', changeType: 'uncommitted', instructions: 'Please review this change.', reviewers: [person],
    }, { surface: 'cli', ...(defaultSessionId ? { defaultSessionId } : {}) });
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { sessionId: null, results: [],
      reviewRound: { reviewId: expect.any(String), roundOrdinal: 1 } } });
    expect(captures).toEqual([expect.objectContaining({ cwd: '/workspace', source: { kind: 'workingTree', area: 'both' } })]);
    expect(requested?.reviewers).toEqual([{ principal: person.principal, required: true }]);
    expect((await records.read(requested!.reviewId))?.rounds).toEqual([
      expect.objectContaining({ state: 'completed', runs: [], reviewerIds: [], comparisonId }),
    ]);
  });

  it('prepares an accepted Review prompt through the public Action transport without a Session', async () => {
    const actual = await vi.importActual<typeof import('@/api/machine/resolveCurrentAccountMachineTarget')>(
      '@/api/machine/resolveCurrentAccountMachineTarget',
    );
    resolveCurrentAccountMachineTarget.mockImplementation(actual.resolveCurrentAccountMachineTarget);
    const acceptedBody = 'Current accepted explanation';
    const comment = ReviewCommentV1Schema.parse({ v: 1, id: 'accepted', accountId: 'account', reviewId: 'review',
      workspace: { machineId: 'source-machine', path: '/repo' }, runId: 'review-run', findingId: 'finding',
      findingIdentity: 'a'.repeat(64), body: acceptedBody, bodyVersion: 1,
      edits: [], flags: {}, dispositions: {}, threadId: 'accepted', transitions: [],
      anchor: { kind: 'file', filePath: 'reader.ts' }, snapshot: { kind: 'none', capturedAt: 1 },
      author: { kind: 'workflow', runId: 'workflow' }, state: 'open', reviewTriageStatus: 'accept',
      serverRevision: 7, createdAt: 1, updatedAt: 2,
    });
    const receiver = createActionExecutor({
      reviewCommentAction: async () => ({ items: [comment], cursor: null }),
      sessionSendMessage: async () => { throw new Error('Preparing a prompt must not send'); },
    });
    installPatActionTransportMock(async (url, init) => {
      expect(url.pathname).toBe('/v1/actions/review.apply');
      const envelope = ExternalActionRequestEnvelopeV1Schema.parse(JSON.parse(String(init?.body)));
      expect(envelope.target).toEqual({ kind: 'machine', machineId: 'receiving-machine' });
      expect(envelope.input).toEqual({ reviewId: 'review', destination: 'prompt' });
      const execution = await receiver.execute('review.apply', envelope.input, {
        surface: 'cli', serverId: 'home', externalActionTarget: envelope.target,
      });
      return { statusCode: 200, body: { v: 1, actionId: 'review.apply', execution } };
    });
    const executor = createCliActionExecutorFromCredentials({
      credentials: { token: SYNTHETIC_API_TOKEN, encryption: null, credentialProvenance: 'api_token' },
      machineId: 'receiving-machine', serverId: 'home', serverApiUrl: patActionEndpoint!,
    });
    await expect(executor.execute('review.apply', { reviewId: 'review', destination: 'prompt' },
      { surface: 'cli', defaultSessionId: exactSessionId })).resolves.toMatchObject({ ok: true,
      result: { status: 'prepared', commentIds: ['accepted'], prompt: expect.stringContaining(acceptedBody) },
    });
  });

  it('reaches Home for a Workflow New round without inventing a native Session', async () => {
    const actual = await vi.importActual<typeof import('@/api/machine/resolveCurrentAccountMachineTarget')>(
      '@/api/machine/resolveCurrentAccountMachineTarget',
    );
    resolveCurrentAccountMachineTarget.mockImplementation(actual.resolveCurrentAccountMachineTarget);
    const target = { kind: 'machine', machineId: 'machine-review',
      project: { machineId: 'machine-review', directory: '/workspace' } } as const;
    // Home remains the authority for the retained Run's exact Project binding.
    let received: { path: string; envelope: unknown } | undefined;
    installPatActionTransportMock((url, init) => {
      received = { path: url.pathname,
        envelope: ExternalActionRequestEnvelopeV1Schema.parse(JSON.parse(String(init?.body))) };
      return apiFailure(REVIEW_NEW_ROUND_ACTION_ID_V1, 'target_unavailable', { reason: 'target_binding_mismatch' });
    });
    const executor = createCliActionExecutorFromCredentials({
      credentials: { token: SYNTHETIC_API_TOKEN, encryption: null, credentialProvenance: 'api_token' },
      machineId: 'machine-review', serverId: 'home', serverApiUrl: patActionEndpoint!,
    });
    const result = await executor.execute(REVIEW_NEW_ROUND_ACTION_ID_V1, { runId: 'retained-workflow-run' }, {
      surface: 'cli', externalActionTarget: target,
    });
    expect(result).toMatchObject({ ok: false, errorCode: 'target_unavailable',
      details: { reason: 'target_binding_mismatch' } });
    expect(received).toMatchObject({ path: '/v1/actions/review.new_round',
      envelope: { target, input: { runId: 'retained-workflow-run' } } });
  });

  it('repeats a person-only Review through the public Action transport using its original Machine capture', async () => {
    const actual = await vi.importActual<typeof import('@/api/machine/resolveCurrentAccountMachineTarget')>(
      '@/api/machine/resolveCurrentAccountMachineTarget',
    );
    resolveCurrentAccountMachineTarget.mockImplementation(actual.resolveCurrentAccountMachineTarget);
    const records = createInMemoryReviewRecordPortV1();
    const source = { kind: 'workingTree', area: 'pending' } as const;
    const oldComparisonId = 'a'.repeat(64);
    const comparisonId = 'b'.repeat(64);
    const { reviewRound: first } = await records.start({ reviewId: 'people-review', title: 'Person-only review',
      subjectKind: 'comparison', sourceKind: 'direct', reviewerIds: [], startedAt: 1,
      comparisonId: oldComparisonId, comparisonCapture: {
        target: { kind: 'machine', machineId: 'original-machine' },
        input: { cwd: '/original/workspace', source, comparisonId: oldComparisonId },
      } });
    await records.settle({ ...first, outcome: 'completed', finishedAt: 2, runs: [] });
    const captures: ReturnType<typeof ScmComparisonCaptureInputSchema.parse>[] = [];
    const receiver = createActionExecutor({
      reviewRecords: () => records,
      scmActionExecute: async request => {
        expect(request.context.externalActionTarget).toEqual({ kind: 'machine', machineId: 'original-machine' });
        captures.push(ScmComparisonCaptureInputSchema.parse(request.input));
        return ScmComparisonCaptureOutputSchema.parse({ success: true,
          comparison: { id: comparisonId, source, repository: { rootPath: '/original/workspace' },
            endpoints: {}, inventory: { state: 'complete', files: [{ path: 'a.ts', changeKind: 'modified', binary: false, generated: false,
              lockfile: false, evidence: { state: 'available', unifiedDiff: '' }, occurrences: [] }], reasons: [] } },
          metadata: { source, sourceKey: comparisonId },
        });
      },
      executionRunStart: async () => { throw new Error('A person-only round must not launch an Agent'); },
      workflowAction: async () => { throw new Error('A person-only round must not launch a Workflow'); },
    } satisfies ActionExecutorDeps);
    installPatActionTransportMock(async (url, init) => {
      expect(url.pathname).toBe('/v1/actions/review.new_round');
      const envelope = ExternalActionRequestEnvelopeV1Schema.parse(JSON.parse(String(init?.body)));
      expect(envelope.target).toEqual({ kind: 'machine', machineId: 'receiving-machine' });
      expect(envelope.input).toEqual({ reviewId: first.reviewId });
      const execution = await receiver.execute(REVIEW_NEW_ROUND_ACTION_ID_V1, envelope.input, {
        surface: 'cli', serverId: 'home', externalActionTarget: envelope.target,
      });
      return { statusCode: 200, body: { v: 1, actionId: REVIEW_NEW_ROUND_ACTION_ID_V1, execution } };
    });
    const executor = createCliActionExecutorFromCredentials({
      credentials: { token: SYNTHETIC_API_TOKEN, encryption: null, credentialProvenance: 'api_token' },
      machineId: 'receiving-machine', serverId: 'home', serverApiUrl: patActionEndpoint!,
    });
    const result = await executor.execute(REVIEW_NEW_ROUND_ACTION_ID_V1, { reviewId: first.reviewId }, { surface: 'cli' });
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true,
      result: { reviewRound: { reviewId: first.reviewId, roundOrdinal: 2 }, comparisonId } });
    expect(captures).toEqual([{ cwd: '/original/workspace', source, projection: { kind: 'index' } }]);
    expect((await records.read(first.reviewId))?.rounds).toEqual([
      expect.objectContaining({ ordinal: 1, state: 'completed', runs: [], comparisonId: oldComparisonId }),
      expect.objectContaining({ ordinal: 2, state: 'completed', runs: [], reviewerIds: [], comparisonId }),
    ]);
  });

  it.each([
    { actionId: 'review.walkthrough', input: { runId: 'review-run', comparisonId: 'comparison' },
      expected: { runId: 'narrator-run', state: 'collecting' } },
    { actionId: 'review.explain_findings', input: { runId: 'review-run', cwd: '/workspace', resultId: 'result',
      expectedRevision: 2, findingIds: [{ runId: 'review-run', findingId: 'finding' }] },
      expected: { success: false, errorCode: 'revision_conflict' } },
    { actionId: REVIEW_NEW_ROUND_ACTION_ID_V1, input: { runId: 'review-run', fresh: true },
      expected: { runId: 'next-review-run', reviewRound: { reviewId: 'review', roundOrdinal: 2 } } },
  ] as const)('executes detached $actionId on the explicit Machine without a Session', async ({ actionId, input, expected }) => {
    const actual = await vi.importActual<typeof import('@/api/machine/resolveCurrentAccountMachineTarget')>(
      '@/api/machine/resolveCurrentAccountMachineTarget',
    );
    resolveCurrentAccountMachineTarget.mockImplementation(actual.resolveCurrentAccountMachineTarget);
    const receiver = createActionExecutor({
      executionRunCheckProtocolV2: async () => ({ ok: true }),
      executionRunAction: async (sessionId, request, options) => {
        expect(sessionId).toBeNull();
        expect(options?.targetMachineId).toBe('machine-review');
        if (request.actionId === 'review.explain_findings') return { ok: true, result: {
          refinement: { actionId: 'scm.diffSummary.refine', input: { cwd: '/workspace', resultId: 'result',
            expectedRevision: 2, output: 'walkthrough', stopIds: ['stop'], instructions: 'Explain this finding.' } },
        } };
        return { ok: true, result: actionId === REVIEW_NEW_ROUND_ACTION_ID_V1
          ? { runId: 'next-review-run', callId: 'call', sidechainId: 'call', reviewRound: { reviewId: 'review', roundOrdinal: 2 } }
          : { runId: 'narrator-run', state: 'collecting' } };
      },
      scmActionExecute: async ({ actionId: childActionId }) => {
        expect(childActionId).toBe('scm.diffSummary.refine');
        return { success: false, errorCode: 'revision_conflict', error: 'Saved result changed', latestRevision: 3 };
      },
    } satisfies ActionExecutorDeps);
    installPatActionTransportMock(async (url, init) => {
      expect(url.pathname).toBe(`/v1/actions/${actionId}`);
      const envelope = ExternalActionRequestEnvelopeV1Schema.parse(JSON.parse(String(init?.body)));
      expect(envelope.target).toEqual({ kind: 'machine', machineId: 'machine-review' });
      const execution = await receiver.execute(actionId, envelope.input, {
        surface: 'cli', serverId: 'home', externalActionTarget: envelope.target,
      });
      return { statusCode: 200, body: { v: 1, actionId, execution } };
    });
    const executor = createCliActionExecutorFromCredentials({
      credentials: { token: SYNTHETIC_API_TOKEN, encryption: null, credentialProvenance: 'api_token' },
      machineId: 'machine-review', serverId: 'home', serverApiUrl: patActionEndpoint!,
    });
    const result = await executor.execute(actionId, { ...input, target: { kind: 'detached' } }, {
      surface: 'cli',
    });
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: expected });
  });

  it('uses the sole current account machine when a PAT has no daemon-local target', async () => {
    readSettings.mockResolvedValue({});
    await updateMachineRegistration(() => ({}));
    resolveCurrentAccountMachineTarget.mockResolvedValue({
      kind: 'selected',
      target: { machineId: 'machine-remote', machineLabel: 'machine-remote' },
    });
    const fetch = vi.fn<FetchLike>(() => apiSuccess('session.list', {
      sessions: [],
      nextCursor: null,
      hasNext: false,
    }));
    installPatActionTransportMock(fetch);

    const executor = createCliActionExecutorFromCredentials({
      credentials: {
        token: SYNTHETIC_API_TOKEN,
        encryption: null,
        credentialProvenance: 'api_token',
      },
    });

    await expect(executor.execute('session.list', { limit: 1 }, { surface: 'cli' })).resolves.toEqual({
      ok: true,
      result: { sessions: [], nextCursor: null, hasNext: false },
    });
    expect(resolveCurrentAccountMachineTarget).toHaveBeenCalledWith({ token: SYNTHETIC_API_TOKEN });
    expect(JSON.parse(String(fetch.mock.calls[0]?.[1]?.body))).toEqual({
      v: 1,
      target: { kind: 'machine', machineId: 'machine-remote' },
      input: { limit: 1 },
    });
  });

  it('never selects the ambient configured machine for a fixed-Home PAT executor', async () => {
    if (!patActionEndpoint) throw new Error('Expected PAT Action test endpoint.');
    resolveCurrentAccountMachineTarget.mockResolvedValue({
      kind: 'selected',
      target: { machineId: 'machine-fixed-home', machineLabel: 'machine-fixed-home' },
    });
    const fetch = vi.fn<FetchLike>(() => apiSuccess('session.list', {
      sessions: [],
      nextCursor: null,
      hasNext: false,
    }));
    installPatActionTransportMock(fetch);

    const executor = createCliActionExecutorFromCredentials({
      credentials: {
        token: SYNTHETIC_API_TOKEN,
        encryption: null,
        credentialProvenance: 'api_token',
      },
      serverId: 'fixed-home',
      serverApiUrl: patActionEndpoint,
    });

    await expect(executor.execute('session.list', { limit: 1 }, { surface: 'cli' })).resolves.toEqual({
      ok: true,
      result: { sessions: [], nextCursor: null, hasNext: false },
    });
    expect(readSettings).not.toHaveBeenCalled();
    expect(resolveCurrentAccountMachineTarget).toHaveBeenCalledWith({
      token: SYNTHETIC_API_TOKEN,
      serverHttpBaseUrl: patActionEndpoint,
    });
    expect(JSON.parse(String(fetch.mock.calls[0]?.[1]?.body))).toEqual({
      v: 1,
      target: { kind: 'machine', machineId: 'machine-fixed-home' },
      input: { limit: 1 },
    });
  });

  it('omits the target for a direct daemon Action endpoint without Account machine discovery', async () => {
    readSettings.mockResolvedValue({});
    await updateMachineRegistration(() => ({}));
    resolveCurrentAccountMachineTarget.mockRejectedValue(new Error('account_machine_inventory_unavailable'));
    const receivedTargets: unknown[] = [];
    const receivedBodies: unknown[] = [];
    const app = fastify();
    app.post('/ping', async (request, reply) => {
      if (request.headers[DAEMON_CONTROL_TOKEN_HEADER] !== testDaemonControlToken) {
        return reply.code(401).send();
      }
      return { status: 'ok' };
    });
    app.addHook('preHandler', async (request) => {
      if (request.routeOptions.url !== '/ping') receivedBodies.push(request.body);
    });
    registerDaemonExternalActionRoute(app, {
      receivingCustody: testAccountActionCustody,
      currentMachineId: 'machine-daemon-local',
      currentServerId: 'server-daemon-local',
      verifyPat: async () => ({
        ok: true as const,
        accountId: 'account-1',
        principalId: 'principal-1',
        credentialId: 'credential-1',
        parentTokenId: null,
        grant: API_TOKEN_FULL_GRANT_V1,
        expiresAt: null,
        authority: 'account_automation' as const,
      }),
      executor: {
        execute: async () => ({
          ok: true as const,
          result: { sessions: [], nextCursor: null, hasNext: false },
        }),
      },
      resolveTarget: async ({ target, currentMachineId }) => {
        receivedTargets.push(target);
        return target ?? { kind: 'machine', machineId: currentMachineId };
      },
    });
    const address = await app.listen({ host: '127.0.0.1', port: 0 });
    const homeDir = await mkdtemp(join(tmpdir(), 'happier-direct-action-endpoint-'));
    const originalHomeDir = process.env.HAPPIER_HOME_DIR;
    const originalServerUrl = process.env.HAPPIER_SERVER_URL;
    const originalWebappUrl = process.env.HAPPIER_WEBAPP_URL;
    try {
      const port = Number(new URL(address).port);
      await mkdir(join(homeDir, 'servers', 'cloud'), { recursive: true });
      await writeFile(join(homeDir, 'servers', 'cloud', 'daemon.state.json'), JSON.stringify({
        pid: process.pid,
        httpPort: port,
        startedAt: Date.now(),
        startedWithCliVersion: 'test',
        machineId: 'machine-daemon-local',
        controlToken: testDaemonControlToken,
      }), 'utf8');
      process.env.HAPPIER_HOME_DIR = homeDir;
      process.env.HAPPIER_SERVER_URL = address;
      process.env.HAPPIER_WEBAPP_URL = address;
      reloadConfiguration();
      vi.unstubAllGlobals();

      const executor = createCliActionExecutorFromCredentials({
        credentials: {
          token: SYNTHETIC_API_TOKEN,
          encryption: null,
          credentialProvenance: 'api_token',
        },
      });

      await expect(executor.execute('session.list', {}, { surface: 'cli' })).resolves.toEqual({
        ok: true,
        result: { sessions: [], nextCursor: null, hasNext: false },
      });
      expect(receivedBodies).toEqual([{ v: 1, input: {} }]);
      expect(resolveCurrentAccountMachineTarget).not.toHaveBeenCalled();
      expect(receivedTargets).toEqual([undefined]);
    } finally {
      await app.close();
      await rm(homeDir, { recursive: true, force: true });
      if (originalHomeDir === undefined) delete process.env.HAPPIER_HOME_DIR;
      else process.env.HAPPIER_HOME_DIR = originalHomeDir;
      if (originalServerUrl === undefined) delete process.env.HAPPIER_SERVER_URL;
      else process.env.HAPPIER_SERVER_URL = originalServerUrl;
      if (originalWebappUrl === undefined) delete process.env.HAPPIER_WEBAPP_URL;
      else process.env.HAPPIER_WEBAPP_URL = originalWebappUrl;
      reloadConfiguration();
    }
  });

  it('keeps Account machine targeting for an unclaimed loopback Action endpoint', async () => {
    readSettings.mockResolvedValue({});
    await updateMachineRegistration(() => ({}));
    resolveCurrentAccountMachineTarget.mockResolvedValue({
      kind: 'selected',
      target: { machineId: 'machine-account-server', machineLabel: 'machine-account-server' },
    });
    const homeDir = await mkdtemp(join(tmpdir(), 'happier-account-action-endpoint-'));
    const originalHomeDir = process.env.HAPPIER_HOME_DIR;
    const originalServerUrl = process.env.HAPPIER_SERVER_URL;
    const originalWebappUrl = process.env.HAPPIER_WEBAPP_URL;
    try {
      process.env.HAPPIER_HOME_DIR = homeDir;
      if (patActionEndpoint === null) throw new Error('Expected PAT Action test endpoint.');
      process.env.HAPPIER_SERVER_URL = patActionEndpoint;
      process.env.HAPPIER_WEBAPP_URL = patActionEndpoint;
      reloadConfiguration();
      const fetch = vi.fn<FetchLike>(() => apiSuccess('session.list', {
        sessions: [],
        nextCursor: null,
        hasNext: false,
      }));
      installPatActionTransportMock(fetch);

      const executor = createCliActionExecutorFromCredentials({
        credentials: {
          token: SYNTHETIC_API_TOKEN,
          encryption: null,
          credentialProvenance: 'api_token',
        },
      });

      await expect(executor.execute('session.list', { limit: 1 }, { surface: 'cli' })).resolves.toEqual({
        ok: true,
        result: { sessions: [], nextCursor: null, hasNext: false },
      });
      expect(resolveCurrentAccountMachineTarget).toHaveBeenCalledWith({ token: SYNTHETIC_API_TOKEN });
      expect(JSON.parse(String(fetch.mock.calls[0]?.[1]?.body))).toEqual({
        v: 1,
        target: { kind: 'machine', machineId: 'machine-account-server' },
        input: { limit: 1 },
      });
    } finally {
      await rm(homeDir, { recursive: true, force: true });
      if (originalHomeDir === undefined) delete process.env.HAPPIER_HOME_DIR;
      else process.env.HAPPIER_HOME_DIR = originalHomeDir;
      if (originalServerUrl === undefined) delete process.env.HAPPIER_SERVER_URL;
      else process.env.HAPPIER_SERVER_URL = originalServerUrl;
      if (originalWebappUrl === undefined) delete process.env.HAPPIER_WEBAPP_URL;
      else process.env.HAPPIER_WEBAPP_URL = originalWebappUrl;
      reloadConfiguration();
    }
  });

  it('returns selector candidates before transport when multiple PAT machines are current', async () => {
    readSettings.mockResolvedValue({});
    await updateMachineRegistration(() => ({}));
    resolveCurrentAccountMachineTarget.mockResolvedValue({
      kind: 'selection_required',
      candidates: [
        { machineId: 'machine-a', machineLabel: 'machine-a' },
        { machineId: 'machine-b', machineLabel: 'machine-b' },
      ],
    });
    const executor = createCliActionExecutorFromCredentials({
      credentials: {
        token: SYNTHETIC_API_TOKEN,
        encryption: null,
        credentialProvenance: 'api_token',
      },
    });

    await expect(executor.execute('session.list', { limit: 1 }, { surface: 'cli' })).resolves.toEqual({
      ok: false,
      errorCode: 'machine_selection_required',
      error: 'machine_selection_required',
      details: { candidates: ['machine-a', 'machine-b'] },
    });
  });

  it.each([
    ['tag', 'active-work'],
    ['prefix', exactSessionId.slice(0, 12)],
  ] as const)('resolves a unique Session %s through the PAT-authorized session.list Action before invoking the target Action', async (_kind, selector) => {
    const fetch = vi.fn<FetchLike>((input) => {
      const url = String(input);
      if (url.endsWith('/v1/actions/session.list')) {
        return apiSuccess('session.list', {
          sessions: [sessionListItem(exactSessionId, 'active-work')],
          nextCursor: null,
          hasNext: false,
        });
      }
      return apiSuccess('session.status.get', sessionStatusResult());
    });
    installPatActionTransportMock(fetch);

    const executor = createCliActionExecutorFromCredentials({
      credentials: {
        token: SYNTHETIC_API_TOKEN,
        encryption: null,
        credentialProvenance: 'api_token',
      },
    });

    await expect(executor.execute(
      'session.status.get',
      { sessionId: selector },
      { surface: 'cli' },
    )).resolves.toEqual({
      ok: true,
      result: sessionStatusResult(),
    });

    expect(fetch).toHaveBeenCalledTimes(3);
    expect(String(fetch.mock.calls[0]?.[0])).toBe(
      new URL('v1/actions/session.list', configuration.apiServerUrl).toString(),
    );
    expect(JSON.parse(String(fetch.mock.calls[0]?.[1]?.body))).toEqual({
      v: 1,
      target: { kind: 'machine', machineId: 'machine-selected' },
      input: { limit: 200, archivedOnly: false },
    });
    expect(String(fetch.mock.calls[1]?.[0])).toBe(
      new URL('v1/actions/session.list', configuration.apiServerUrl).toString(),
    );
    expect(JSON.parse(String(fetch.mock.calls[1]?.[1]?.body))).toEqual({
      v: 1,
      target: { kind: 'machine', machineId: 'machine-selected' },
      input: { limit: 200, archivedOnly: true },
    });
    expect(String(fetch.mock.calls[2]?.[0])).toBe(
      new URL('v1/actions/session.status.get', configuration.apiServerUrl).toString(),
    );
    expect(resolveCurrentAccountMachineTarget).not.toHaveBeenCalled();
    expect(fetchSessionById).not.toHaveBeenCalled();
    expect(fetchSessionsPage).not.toHaveBeenCalled();
    expect(lookupSessionsByTags).not.toHaveBeenCalled();
  });

  it.each([
    { sessionId: { selector: 'sessions', addresses: [{ serverId: 'home', sessionId: exactSessionId }] } },
  ])('preserves explicit PAT Session targets with a current Session (%j)', async ({ sessionId }) => {
    resolveCurrentAccountMachineTarget.mockResolvedValue({
      kind: 'selected', target: { kind: 'machine', machineId: 'machine-selected' },
    });
    const fetch = vi.fn<FetchLike>(() => apiSuccess('session.status.get', sessionStatusResult()));
    installPatActionTransportMock(fetch);
    const executor = createCliActionExecutorFromCredentials({
      credentials: { token: SYNTHETIC_API_TOKEN, encryption: null, credentialProvenance: 'api_token' },
      machineId: 'machine-selected',
    });
    const result = await executor.execute('session.status.get', { sessionId },
      { surface: 'cli', defaultSessionId: 'current-session' });
    expect(result).toEqual({ ok: true, result: sessionStatusResult() });
    expect(JSON.parse(String(fetch.mock.calls[0]?.[1]?.body))).toMatchObject({ input: { sessionId } });
    expect(JSON.parse(String(fetch.mock.calls[0]?.[1]?.body)).input.sessionId).toEqual(sessionId);
  });

  it('resolves a PAT Session selector and starts a delegate through public Actions without legacy bootstrap', async () => {
    resolveCurrentAccountMachineTarget.mockResolvedValue({
      kind: 'selected',
      target: { kind: 'machine', machineId: 'machine-selected' },
    });
    const fetch = vi.fn<FetchLike>((input) => {
      const pathname = new URL(String(input)).pathname;
      if (isTokenSelfRead(input)) return unlimitedTokenSelf();
      if (pathname.endsWith('/v1/actions/session.list')) {
        return apiSuccess('session.list', {
          sessions: [sessionListItem(exactSessionId, 'active-work')],
          nextCursor: null,
          hasNext: false,
        });
      }
      if (pathname.endsWith('/v1/actions/action.options.resolve')) {
        return apiSuccess('action.options.resolve', {
          actionId: 'subagents.delegate.start',
          fieldPath: 'backendTargetKeys',
          optionsSourceId: 'execution.backends.enabled',
          options: [{ value: 'agent:com.acme.agent/acme', label: 'Acme Agent' }],
        });
      }
      if (pathname.endsWith('/v1/actions/subagents.delegate.start')) {
        return apiSuccess('subagents.delegate.start', {
          results: [{ key: 'agent:com.acme.agent/acme' }],
        });
      }
      throw new Error(`Unexpected public Action path: ${pathname}`);
    });
    installPatActionTransportMock(fetch);

    const executor = createCliActionExecutorFromCredentials({
      credentials: {
        token: SYNTHETIC_API_TOKEN,
        encryption: null,
        credentialProvenance: 'api_token',
      },
      machineId: 'machine-selected',
    });

    const target = await executor.resolveSessionTarget('active-work');
    expect(target).toEqual({ ok: true, sessionId: exactSessionId });
    if (!target.ok) throw new Error('Expected an exact Session target');

    await expect(executor.execute(
      'action.options.resolve',
      {
        actionId: 'subagents.delegate.start',
        fieldPath: 'backendTargetKeys',
        optionsSourceId: 'execution.backends.enabled',
        sessionId: target.sessionId,
        includeDisabled: true,
      },
      { surface: 'cli', defaultSessionId: target.sessionId },
    )).resolves.toEqual({
      ok: true,
      result: {
        actionId: 'subagents.delegate.start',
        fieldPath: 'backendTargetKeys',
        optionsSourceId: 'execution.backends.enabled',
        options: [{ value: 'agent:com.acme.agent/acme', label: 'Acme Agent' }],
      },
    });
    await expect(executor.execute(
      'subagents.delegate.start',
      {
        backendTargetKeys: ['agent:com.acme.agent/acme'],
        instructions: 'Delegate.',
      },
      { surface: 'cli', defaultSessionId: target.sessionId },
    )).resolves.toEqual({
      ok: true,
      result: { results: [{ key: 'agent:com.acme.agent/acme' }] },
    });

    const actionCalls = fetch.mock.calls.filter(([url]) => !isTokenSelfRead(url));
    expect(actionCalls.map(([url]) => new URL(String(url)).pathname)).toEqual([
      '/v1/actions/session.list',
      '/v1/actions/session.list',
      '/v1/actions/action.options.resolve',
      '/v1/actions/subagents.delegate.start',
    ]);
    expect(JSON.parse(String(actionCalls[2]?.[1]?.body))).toEqual({
      v: 1,
      target: { kind: 'machine', machineId: 'machine-selected' },
      input: {
        actionId: 'subagents.delegate.start',
        fieldPath: 'backendTargetKeys',
        optionsSourceId: 'execution.backends.enabled',
        sessionId: exactSessionId,
        includeDisabled: true,
      },
    });
    expect(JSON.parse(String(actionCalls[3]?.[1]?.body))).toEqual({
      v: 1,
      requestId: expect.any(String),
      target: { kind: 'machine', machineId: 'machine-selected' },
      input: {
        sessionId: exactSessionId,
        backendTargetKeys: ['agent:com.acme.agent/acme'],
        instructions: 'Delegate.',
      },
    });
    expect(createCliActionExecutor).not.toHaveBeenCalled();
    expect(ensureCliActionPolicySettings).not.toHaveBeenCalled();
    expect(fetchSessionById).not.toHaveBeenCalled();
    expect(fetchSessionsPage).not.toHaveBeenCalled();
    expect(lookupSessionsByTags).not.toHaveBeenCalled();
  });

  it.each([
    'subagents.plan.start',
    'voice_agent.start',
  ] as const)('binds the selected machine and exact parent Session for PAT-backed %s', async (actionId) => {
    const fetch = vi.fn<FetchLike>((input) => isTokenSelfRead(input) ? unlimitedTokenSelf() : apiSuccess(actionId, { results: [] }));
    installPatActionTransportMock(fetch);

    const executor = createCliActionExecutorFromCredentials({
      credentials: {
        token: SYNTHETIC_API_TOKEN,
        encryption: null,
        credentialProvenance: 'api_token',
      },
      machineId: 'machine-selected',
    });

    await expect(executor.execute(
      actionId,
      {
        backendTargetKeys: ['agent:com.acme.agent/acme'],
        instructions: 'Start.',
      },
      { surface: 'cli', defaultSessionId: exactSessionId },
    )).resolves.toEqual({ ok: true, result: { results: [] } });

    expect(fetch.mock.calls.filter(([url]) => !isTokenSelfRead(url))).toHaveLength(1);
    expect(JSON.parse(String(fetch.mock.calls.at(-1)?.[1]?.body))).toEqual({
      v: 1,
      requestId: expect.any(String),
      target: { kind: 'machine', machineId: 'machine-selected' },
      input: {
        sessionId: exactSessionId,
        backendTargetKeys: ['agent:com.acme.agent/acme'],
        instructions: 'Start.',
      },
    });
    expect(resolveCurrentAccountMachineTarget).not.toHaveBeenCalled();
    expect(createCliActionExecutor).not.toHaveBeenCalled();
  });

  it('rejects a PAT session-list result that does not satisfy the canonical Session list schema', async () => {
    // `session.list` declares a union output: the released smaller UI-host page
    // is a result the Action really can return, so it survives the SDK's own
    // output parse and reaches this selector, which needs the canonical CLI
    // summary. The narrowing is the CLI's own contract, not a second copy of
    // the Action schema.
    const fetch = vi.fn<FetchLike>(() => apiSuccess('session.list', {
      ok: true,
      sessions: [{ id: exactSessionId, active: true, presence: null, updatedAt: 2 }],
      nextCursor: null,
      hasNext: false,
    }));
    installPatActionTransportMock(fetch);

    const executor = createCliActionExecutorFromCredentials({
      credentials: {
        token: SYNTHETIC_API_TOKEN,
        encryption: null,
        credentialProvenance: 'api_token',
      },
    });

    await expect(executor.execute(
      'session.status.get',
      { sessionId: 'active-work' },
      { surface: 'cli' },
    )).rejects.toThrow('invalid_session_list_result');
  });

  it.each([
    ['tag', 'active-work'],
    ['prefix', exactSessionId.slice(0, 12)],
  ] as const)('admits a PAT and resolves a unique Session %s through the real daemon Action route', async (_kind, selector) => {
    const execute = vi.fn(async (actionId: string) => actionId === 'session.list'
      ? {
          ok: true as const,
          result: {
            sessions: [sessionListItem(exactSessionId, 'active-work')],
            nextCursor: null,
            hasNext: false,
          },
        }
      : {
          ok: true as const,
          result: sessionStatusResult(),
        });
    const verifyPat = vi.fn(async () => ({
      ok: true as const,
      accountId: 'account-1',
      principalId: 'principal-1',
      credentialId: 'credential-1',
      parentTokenId: null,
      grant: API_TOKEN_FULL_GRANT_V1,
      expiresAt: null,
      authority: 'account_automation' as const,
    }));
    const app = fastify();
    registerDaemonExternalActionRoute(app, {
      receivingCustody: testAccountActionCustody,
      currentMachineId: 'machine-selected',
      currentServerId: 'server-selected',
      verifyPat,
      executor: { execute },
      resolveTarget: async ({ target }) => target ?? null,
    });
    const address = await app.listen({ host: '127.0.0.1', port: 0 });
    const homeDir = await mkdtemp(join(tmpdir(), 'happier-pat-session-selector-'));
    const originalHomeDir = process.env.HAPPIER_HOME_DIR;
    const originalServerUrl = process.env.HAPPIER_SERVER_URL;
    const originalWebappUrl = process.env.HAPPIER_WEBAPP_URL;
    try {
      process.env.HAPPIER_HOME_DIR = homeDir;
      process.env.HAPPIER_SERVER_URL = address;
      process.env.HAPPIER_WEBAPP_URL = address;
      reloadConfiguration();
      await updateMachineRegistration(() => ({ machineId: 'machine-selected' }));
      vi.unstubAllGlobals();
      const executor = createCliActionExecutorFromCredentials({
        credentials: {
          token: SYNTHETIC_API_TOKEN,
          encryption: null,
          credentialProvenance: 'api_token',
        },
      });

      await expect(executor.execute(
        'session.status.get',
        { sessionId: selector },
        { surface: 'cli' },
      )).resolves.toEqual({
        ok: true,
        result: sessionStatusResult(),
      });

      expect(verifyPat).toHaveBeenCalledTimes(3);
      expect(execute.mock.calls.map(([actionId]) => actionId)).toEqual([
        'session.list',
        'session.list',
        'session.status.get',
      ]);
      expect(fetchSessionById).not.toHaveBeenCalled();
      expect(fetchSessionsPage).not.toHaveBeenCalled();
      expect(lookupSessionsByTags).not.toHaveBeenCalled();
      expect(resolveCurrentAccountMachineTarget).not.toHaveBeenCalled();
    } finally {
      await app.close();
      await rm(homeDir, { recursive: true, force: true });
      if (originalHomeDir === undefined) delete process.env.HAPPIER_HOME_DIR;
      else process.env.HAPPIER_HOME_DIR = originalHomeDir;
      if (originalServerUrl === undefined) delete process.env.HAPPIER_SERVER_URL;
      else process.env.HAPPIER_SERVER_URL = originalServerUrl;
      if (originalWebappUrl === undefined) delete process.env.HAPPIER_WEBAPP_URL;
      else process.env.HAPPIER_WEBAPP_URL = originalWebappUrl;
      reloadConfiguration();
    }
  });

  it.each([
    ['session_id_ambiguous', [
      { id: exactSessionId, tag: 'shared' },
      { id: 'c223456789012345678901234', tag: 'shared' },
    ]],
    ['session_not_found', []],
  ] as const)('preserves the typed %s selector result without invoking the target Action', async (errorCode, sessions) => {
    const fetch = vi.fn<FetchLike>(() => apiSuccess('session.list', {
      sessions: sessions.map((session) => sessionListItem(session.id, session.tag)),
      nextCursor: null,
      hasNext: false,
    }));
    installPatActionTransportMock(fetch);

    const executor = createCliActionExecutorFromCredentials({
      credentials: {
        token: SYNTHETIC_API_TOKEN,
        encryption: null,
        credentialProvenance: 'api_token',
      },
    });

    await expect(executor.execute(
      'session.status.get',
      { sessionId: errorCode === 'session_id_ambiguous' ? 'shared' : 'missing' },
      { surface: 'cli' },
    )).resolves.toEqual({
      ok: false,
      errorCode,
      error: errorCode,
      ...(errorCode === 'session_id_ambiguous'
        ? { details: { candidates: sessions.map((session) => session.id) } }
        : {}),
    });

    expect(fetch).toHaveBeenCalledTimes(2);
    expect(fetch.mock.calls.every(([url]) => String(url).endsWith('/v1/actions/session.list'))).toBe(true);
  });

  it('defers PAT Action execution until its prepared invocation runs', async () => {
    const fetch = vi.fn<FetchLike>(() => apiSuccess('session.status.get', sessionStatusResult()));
    installPatActionTransportMock(fetch);

    const executor = createCliActionExecutorFromCredentials({
      credentials: {
        token: SYNTHETIC_API_TOKEN,
        encryption: null,
        credentialProvenance: 'api_token',
      },
    });

    const prepared = await executor.prepare(
      'session.status.get',
      { sessionId: exactSessionId },
      { surface: 'cli' },
    );

    expect(prepared.kind).toBe('ready');
    expect(fetch).not.toHaveBeenCalled();
    if (prepared.kind !== 'ready') throw new Error('Expected a runnable public Action invocation');

    const firstRun = prepared.invocation.run();
    expect(prepared.invocation.run()).toBe(firstRun);
    await expect(firstRun).resolves.toEqual({
      ok: true,
      result: sessionStatusResult(),
    });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(createCliActionExecutor).not.toHaveBeenCalled();
  });

  it('projects an API Action failure without falling back to the local executor', async () => {
    const fetch = vi.fn<FetchLike>(() => apiFailure('session.status.get', 'target_unavailable', {
      retryAfterMs: 50,
    }));
    installPatActionTransportMock(fetch);

    const executor = createCliActionExecutorFromCredentials({
      credentials: {
        token: SYNTHETIC_API_TOKEN,
        encryption: null,
        credentialProvenance: 'api_token',
      },
    });

    await expect(executor.execute(
      'session.status.get',
      { sessionId: exactSessionId },
      { surface: 'cli' },
    )).resolves.toEqual({
      ok: false,
      errorCode: 'target_unavailable',
      error: 'target_unavailable',
      details: { retryAfterMs: 50 },
    });

    expect(createCliActionExecutor).not.toHaveBeenCalled();
  });

  it('forwards session.handoff targetPath through the PAT adapter input', async () => {
    const requests: Array<Readonly<{ actionId: string; body: unknown }>> = [];
    const fetch = vi.fn<FetchLike>((input, init) => {
      const actionId = decodeURIComponent(String(input).split('/').at(-1) ?? '');
      const body = JSON.parse(String(init?.body));
      requests.push({ actionId, body });
      return actionId === 'session.list'
        ? apiSuccess('session.list', {
            sessions: [sessionListItem(exactSessionId, 'active-work')],
            nextCursor: null,
            hasNext: false,
          })
        : apiSuccess('session.handoff', HANDOFF_RESULT);
    });
    installPatActionTransportMock(fetch);

    const executor = createCliActionExecutorFromCredentials({
      credentials: {
        token: SYNTHETIC_API_TOKEN,
        encryption: null,
        credentialProvenance: 'api_token',
      },
    });

    await expect(executor.execute(
      'session.handoff',
      { sessionId: 'active-work', targetMachineId: 'machine-2', targetPath: '/target/repo' },
      { surface: 'api', actionRequestId: 'request-handoff' },
    )).resolves.toEqual({ ok: true, result: PARSED_HANDOFF_RESULT });

    expect(requests.at(-1)).toEqual({
      actionId: 'session.handoff',
      body: {
        v: 1,
        requestId: 'request-handoff',
        target: { kind: 'session', sessionId: exactSessionId },
        input: { sessionId: exactSessionId, targetMachineId: 'machine-2', targetPath: '/target/repo' },
      },
    });
  });

  it('rejects a non-public PAT Action before any local or HTTP execution', async () => {
    const fetch = vi.fn<FetchLike>();
    installPatActionTransportMock(fetch);

    const executor = createCliActionExecutorFromCredentials({
      credentials: {
        token: SYNTHETIC_API_TOKEN,
        encryption: null,
        credentialProvenance: 'api_token',
      },
    });

    await expect(executor.execute(
      'session.handoff.commit',
      {},
      { surface: 'mcp' },
    )).resolves.toEqual({
      ok: false,
      errorCode: 'unsupported',
      error: 'unsupported',
    });

    expect(fetch).not.toHaveBeenCalled();
    expect(createCliActionExecutor).not.toHaveBeenCalled();
    expect(ensureCliActionPolicySettings).not.toHaveBeenCalled();
  });

  it('routes PAT-backed MCP Session Actions through the external adapter without local E2EE access', async () => {
    const fetch = vi.fn<FetchLike>((input) => String(input).endsWith('/v1/actions/session.list')
      ? apiSuccess('session.list', {
          sessions: [sessionListItem(exactSessionId, 'active-work')],
          nextCursor: null,
          hasNext: false,
        })
      : apiSuccess('session.status.get', sessionStatusResult(false)));
    installPatActionTransportMock(fetch);

    const executor = createCliActionExecutorFromCredentials({
      credentials: {
        token: SYNTHETIC_API_TOKEN,
        encryption: null,
        credentialProvenance: 'api_token',
      },
    });

    await expect(executor.execute(
      'session.status.get',
      { sessionId: 'active-work' },
      { surface: 'mcp', defaultSessionId: 'active-work' },
    )).resolves.toEqual({
      ok: true,
      result: sessionStatusResult(false),
    });

    expect(createCliActionExecutor).not.toHaveBeenCalled();
    expect(ensureCliActionPolicySettings).not.toHaveBeenCalled();
    expect(JSON.parse(String(fetch.mock.calls.at(-1)?.[1]?.body))).toEqual({
      v: 1,
      // Home and the receiving computer apply the rules of the surface that called.
      surface: 'mcp',
      target: { kind: 'session', sessionId: exactSessionId },
      input: { sessionId: exactSessionId },
    });
  });

  it('projects PAT Session creation through the canonical public spawn binding', async () => {
    const spawnResult = {
      type: 'success',
      disposition: 'created',
      sessionId: exactSessionId,
      executionTarget: { serverId: 'daemon-profile-only', machineId: 'machine-selected' },
      organizationPlacement: { sectionId: null, tagIds: [] },
      initialInput: { status: 'accepted', localId: 'initial-input-1' },
    } as const;
    const fetch = vi.fn<FetchLike>(() => apiSuccess('session.spawn_new', spawnResult));
    installPatActionTransportMock(fetch);

    const executor = createCliActionExecutorFromCredentials({
      credentials: {
        token: SYNTHETIC_API_TOKEN,
        encryption: null,
        credentialProvenance: 'api_token',
      },
    });

    await expect(executor.execute(
      'session.spawn_new',
      {
        creationKey: 'manual:pat-spawn-1',
        executionTarget: { serverId: 'daemon-profile-only', machineId: 'machine-selected' },
        directory: { kind: 'path', path: '/workspace/pat-project' },
        organizationPlacement: { sectionId: null, tagIds: [] },
        agentTarget: {
          kind: 'agent',
          identity: { pluginId: 'happier.agent.codex', localId: 'codex' },
        },
      },
      { surface: 'cli' },
    )).resolves.toEqual({ ok: true, result: spawnResult });

    expect(createCliActionExecutor).not.toHaveBeenCalled();
    expect(ensureCliActionPolicySettings).not.toHaveBeenCalled();
    expect(JSON.parse(String(fetch.mock.calls[0]?.[1]?.body))).toEqual({
      v: 1,
      requestId: expect.any(String),
      target: { kind: 'machine', machineId: 'machine-selected' },
      input: {
        creationKey: 'manual:pat-spawn-1',
        executionTarget: { serverId: 'daemon-profile-only', machineId: 'machine-selected' },
        directory: { kind: 'path', path: '/workspace/pat-project' },
        organizationPlacement: { sectionId: null, tagIds: [] },
        agentTarget: {
          kind: 'agent',
          identity: { pluginId: 'happier.agent.codex', localId: 'codex' },
        },
      },
    });
  });

  it('returns a sign-in requirement after an API token starts a Session with an ordinary prompt and --wait', async () => {
    const { handleSessionCommand } = await import('@/cli/commands/session/handleSessionCommand');
    readSettings.mockResolvedValue({});
    const spawnRequests: unknown[] = [];
    const otherRequests: string[] = [];
    installPatActionTransportMock((url, request) => {
      const body: unknown = request?.body ? JSON.parse(String(request.body)) : undefined;
      const pluginAvailability = absentAccountPluginAvailabilityHttpResponse(url.href, body);
      if (pluginAvailability) return { statusCode: pluginAvailability.status, body: pluginAvailability.data };
      if (url.pathname === '/v1/features' || url.pathname === '/v1/features/authenticated') {
        return { statusCode: 200, body: FeaturesResponseSchema.parse({ features: {}, capabilities: {} }) };
      }
      if (url.pathname === '/v1/actions/session.spawn_new') {
        expect(request?.headers).toMatchObject({ authorization: `Bearer ${SYNTHETIC_API_TOKEN}` });
        spawnRequests.push(body);
        return apiSuccess('session.spawn_new', {
          type: 'success',
          disposition: 'created',
          sessionId: exactSessionId,
          executionTarget: { serverId: configuration.activeServerId, machineId: 'machine-selected' },
          organizationPlacement: { sectionId: null, tagIds: [] },
          initialInput: { status: 'accepted', localId: 'initial-input-1' },
        });
      }
      otherRequests.push(url.pathname);
      return { statusCode: 404, body: { error: 'not_found' } };
    });

    const previousExitCode = process.exitCode;
    const output = captureConsoleJsonOutput();
    try {
      await handleSessionCommand(
        ['create', '--machine-id', 'machine-selected', '--path', '/workspace/pat-project',
          '--prompt', 'One ordinary prompt', '--wait', '--json'],
        { readCredentialsFn: async () => ({ token: SYNTHETIC_API_TOKEN, encryption: null, credentialProvenance: 'api_token' }) },
      );

      expect(spawnRequests, JSON.stringify(output.json())).toEqual([expect.objectContaining({
        target: { kind: 'machine', machineId: 'machine-selected' },
        input: expect.objectContaining({ initialInput: { text: 'One ordinary prompt' } }),
      })]);
      expect(output.json()).toMatchObject({
        ok: false,
        kind: 'session_create',
        error: { code: 'not_authenticated', sessionId: exactSessionId, message: expect.stringContaining('API token') },
      });
      expect(otherRequests).toEqual([]);
      expect(fetchSessionById).not.toHaveBeenCalled();
    } finally {
      output.restore();
      process.exitCode = previousExitCode;
    }
  });

  it('sends ordinary Machine setup children with the verified PAT through public Actions', async () => {
    if (!patActionEndpoint) throw new Error('Expected PAT Action test endpoint.');
    resolveCurrentAccountMachineTarget.mockResolvedValue({ kind: 'selected',
      target: { machineId: 'machine-selected', machineLabel: 'Selected machine' } });
    const setup = { homeId: 'home', machineId: 'machine-selected', targets: [{ homeId: 'home',
      machineId: 'machine-selected', sources: [{ kind: 'direct' as const, setup: {} }], desiredRevision: 0, recipePlans: [] }] };
    const requests: Array<{ actionId: string; authorization: string | undefined; body: unknown }> = [];
    installPatActionTransportMock((url, init) => {
      const actionId = url.pathname.split('/').at(-1)!;
      requests.push({ actionId, authorization: new Headers(init?.headers).get('authorization') ?? undefined,
        body: JSON.parse(String(init?.body)) });
      return apiSuccess(actionId, actionId === 'machines.setup.plan'
        ? { desiredRevision: 0, sources: [{ kind: 'direct', setup: {} }], exclusions: [], support: [] }
        : { operationId: 'pat-owned-setup' });
    });
    const executor = createCliActionExecutorFromCredentials({ credentials: {
      token: SYNTHETIC_API_TOKEN, encryption: null, credentialProvenance: 'api_token',
    }, serverId: 'home', serverApiUrl: patActionEndpoint, machineId: 'machine-selected' });
    const context = { surface: 'agent' as const, authority: 'account_automation' as const,
      externalActionTarget: { kind: 'machine' as const, machineId: 'machine-selected' } };
    await expect(executor.execute('machines.setup.plan', { homeId: 'home', machineId: 'machine-selected' }, context))
      .resolves.toMatchObject({ ok: true, result: { desiredRevision: 0 } });
    await expect(executor.execute('machines.setup.apply', setup, context))
      .resolves.toEqual({ ok: true, result: { operationId: 'pat-owned-setup' } });
    expect(requests).toEqual([
      { actionId: 'machines.setup.plan', authorization: `Bearer ${SYNTHETIC_API_TOKEN}`,
        body: expect.objectContaining({ target: { kind: 'machine', machineId: 'machine-selected' },
          input: { homeId: 'home', machineId: 'machine-selected' } }) },
      { actionId: 'machines.setup.apply', authorization: `Bearer ${SYNTHETIC_API_TOKEN}`,
        body: expect.objectContaining({ target: { kind: 'machine', machineId: 'machine-selected' }, input: setup }) },
    ]);
    expect(createCliActionExecutor).not.toHaveBeenCalled();
  });

  it('surfaces transport failure instead of retrying through a local executor', async () => {
    const fetch = vi.fn<FetchLike>(() => {
      throw new Error('network unreachable');
    });
    installPatActionTransportMock(fetch);

    const executor = createCliActionExecutorFromCredentials({
      credentials: {
        token: SYNTHETIC_API_TOKEN,
        encryption: null,
        credentialProvenance: 'api_token',
      },
    });

    await expect(executor.execute(
      'session.status.get',
      { sessionId: 'active-work' },
      { surface: 'cli' },
    )).rejects.toThrow('Could not reach the Happier API.');

    expect(createCliActionExecutor).not.toHaveBeenCalled();
  });

  // W18B2 6b: the token path selects the Machine once from the admitted operand
  // (then --machine-id); Home's Machine admission decides and its refusal is shown.
  it.each([
    ['operand on the selected Machine', 'machine-own', undefined, 'machine-own'],
    ['operand naming another Machine', 'machine-foreign', undefined, 'machine-foreign'],
    ['--machine-id naming another Machine', 'machine-foreign', 'machine-foreign', 'machine-foreign'],
  ] as const)('targets the admitted Machine for a token setup plan: %s', async (_case, operand, flag, expected) => {
    if (!patActionEndpoint) throw new Error('Expected PAT Action test endpoint.');
    // As the real owner: an explicit request is selected as given, otherwise the sole current Machine.
    resolveCurrentAccountMachineTarget.mockImplementation(async ({ requestedMachineId }: { requestedMachineId?: string }) => ({
      kind: 'selected', target: { machineId: requestedMachineId ?? 'machine-own', machineLabel: requestedMachineId ?? 'Own machine' } }));
    const targets: unknown[] = [];
    installPatActionTransportMock((_url, init) => {
      const body = JSON.parse(String(init?.body)) as { target?: { machineId?: string } };
      targets.push(body.target);
      // Home admits the token's own Machine and refuses another Account's Machine.
      return body.target?.machineId === 'machine-own'
        ? apiSuccess('machines.setup.plan', { desiredRevision: 0, sources: [{ kind: 'direct', setup: {} }], exclusions: [], support: [] })
        : apiFailure('machines.setup.plan', 'target_not_local');
    });
    const executor = createCliActionExecutorFromCredentials({ credentials: {
      token: SYNTHETIC_API_TOKEN, encryption: null, credentialProvenance: 'api_token',
    }, serverId: 'home', serverApiUrl: patActionEndpoint, ...(flag ? { machineId: flag } : {}) });
    const result = await executor.execute('machines.setup.plan', { homeId: 'home', machineId: operand }, { surface: 'cli' });
    expect(targets).toEqual([{ kind: 'machine', machineId: expected }]);
    expect(result).toMatchObject(expected === 'machine-own'
      ? { ok: true, result: { desiredRevision: 0 } }
      : { ok: false, errorCode: 'target_not_local' });
    expect(createCliActionExecutor).not.toHaveBeenCalled();
  });
});
