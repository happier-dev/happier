import { once } from 'node:events';
import { createServer } from 'node:http';
import { Server, type Socket } from 'socket.io';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { FeaturesResponseSchema } from '@happier-dev/protocol';
import { EXTERNAL_ACTION_EFFECT_ACTION_HEADER, EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER,
  EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER, EXTERNAL_ACTION_RESOLVED_TARGET_HEADER } from '@happier-dev/protocol/actions/externalActionApi';
import { projectSessionAccessCapabilitiesV1 } from '@happier-dev/protocol/sessions/access/sessionEffectiveAccessV1';
import { REQUESTER_ADMITTED_FACTS_UNAVAILABLE } from '@/agent/runtime/session/process/agentRuntimeDaemonServiceProtocol';
import { WITHHELD_SESSION_CREDENTIALS } from '@/agent/runtime/lifecycle/withheldSessionAccount';
import { bindRestrictedSessionRuntime } from '@/agent/runtime/sessionAttachPayload';
import { ApiClient } from '@/api/api';
import axios from '@/api/client/credentialAxios';
import { readHttpStatus } from '@/api/client/httpStatusError';
import { resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { holdSessionSignIn, sessionSignInToken } from '@/api/client/sessionSignInToken';
import type { ApiSessionClient } from '@/api/session/sessionClient';
import { configuration, reloadConfiguration } from '@/configuration';
import { fetchServerFeaturesSnapshot } from '@/features/serverFeaturesClient';
import { createSessionDaemonAuthorityFixture } from '@/mcp/runtime/sessionDaemonAuthority.testkit';
import { bindRequesterSessionCredentialScope, type StoredCredentials } from '@/persistence';
import { createCurrentSessionProjectionRecordFixture, createPlainSessionFixture } from '@/testkit/backends/sessionFixtures';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { createTempDir, removeTempDir } from '@/testkit/fs/tempDir';

const DAY_MS = 24 * 60 * 60 * 1_000;
const SESSION_ID = 'c1'.padEnd(25, '0');
const MACHINE_ID = 'shared-machine';
const START = 'the-guest-start';
const DETAIL_PROOF = 'the-guest-detail-proof';
const features = FeaturesResponseSchema.parse({ features: {}, capabilities: { session: {
  pendingInput: { protocolVersion: 1 }, runtimeActivity: { protocolVersion: 2 }, publisherAuthority: { protocolVersion: 1 },
} } });

/** A Home-shaped bearer; only the stand-in Home below decides whether it is accepted. */
const issue = (signIn: Readonly<{ account: string; signInId: string }>, issued: number, lifeMs = DAY_MS) =>
  `e30.${Buffer.from(JSON.stringify({ sub: signIn.account, sid: signIn.signInId, session: 'paired-terminal', issued,
    exp: Math.floor((Date.now() + lifeMs) / 1_000) })).toString('base64url')}.signature`;
const computer = { account: 'computer-owner', signInId: 'computer-sign-in' };

/** The Home: it accepts a bearer until it ends, and a guest's Session only with the proof of its start. */
async function openHome() {
  const reads: Array<{ token: string | null; signed: boolean; status: number }> = [];
  const connections: Array<{ token: string; accepted: boolean }> = [];
  const valid = (token: string | null | undefined) => {
    if (!token) return false;
    const claims = JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString() || '{}') as { exp?: number };
    return typeof claims.exp === 'number' && claims.exp * 1_000 > Date.now();
  };
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    const path = request.url?.split('?')[0] ?? '';
    const token = request.headers.authorization?.replace(/^Bearer /u, '') ?? null;
    const reply = (status: number, value: unknown) => {
      response.writeHead(status, { 'content-type': 'application/json' });
      response.end(JSON.stringify(value));
    };
    if (path === '/v1/features') return reply(200, features);
    // A signed read carries its proofs in the request body.
    const signed = Buffer.concat(chunks).toString().includes(START);
    const status = !valid(token) ? 401 : path.startsWith('/v2/sessions/') && !signed ? 403 : 200;
    if (path === `/v2/sessions/${SESSION_ID}/pending`) reads.push({ token, signed, status });
    if (status !== 200) return reply(status, { error: status === 401 ? 'invalid_token' : 'credential_scope_denied' });
    if (path === `/v2/sessions/${SESSION_ID}/pending`) return reply(200, { pending: [{ localId: 'queued-1' }] });
    if (path === `/v2/sessions/${SESSION_ID}`) {
      return reply(200, { session: createCurrentSessionProjectionRecordFixture({ id: SESSION_ID, encryptionMode: 'plain',
        effectiveAccess: { v: 1, level: 'edit', sources: [], capabilities: projectSessionAccessCapabilitiesV1({ owner: false, grants: [{ accessLevel: 'edit', canApprovePermissions: false }] }) },
        metadataLayoutVersion: 1, metadata: JSON.stringify({ v: 1 }), metadataVersion: 1 }) });
    }
    reply(200, {});
  });
  const io = new Server(server, { path: '/v1/updates/' });
  const live = new Set<Socket>();
  io.use((socket, next) => {
    const { token, restrictedSessionExecution } = socket.handshake.auth as { token: string; restrictedSessionExecution?: Record<string, string> };
    const accepted = valid(token) && restrictedSessionExecution?.[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER] === START;
    connections.push({ token, accepted });
    next(accepted ? undefined : Object.assign(new Error('invalid-token'), { data: { statusCode: 401, error: 'invalid-token' } }));
  });
  io.on('connection', socket => { live.add(socket); socket.on('disconnect', () => live.delete(socket)); });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing Home endpoint');
  return { url: `http://127.0.0.1:${address.port}`, reads, connections, live,
    /** What a client sees of a Home that restarts: its connection is cut. */
    restart() { for (const socket of live) socket.conn.close(); },
    async close() { await io.close(); server.closeAllConnections(); } };
}

const env = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_SERVER_URL', 'HAPPIER_PUBLIC_SERVER_URL', 'HAPPIER_LOCAL_SERVER_URL']);
const closing: Array<() => Promise<unknown>> = [];
let home: Awaited<ReturnType<typeof openHome>>;

beforeEach(async () => {
  home = await openHome();
  const directory = await createTempDir('happier-guest-sign-in-');
  env.patch({ HAPPIER_HOME_DIR: directory, HAPPIER_SERVER_URL: home.url, HAPPIER_PUBLIC_SERVER_URL: home.url, HAPPIER_LOCAL_SERVER_URL: undefined });
  reloadConfiguration();
  vi.useFakeTimers({ toFake: ['Date'] });
  closing.push(async () => { vi.useRealTimers(); env.restore(); reloadConfiguration(); await removeTempDir(directory); });
});
afterEach(async () => {
  for (const close of closing.splice(0).reverse()) await close();
  await home.close();
});

/** A guest's Session on a shared computer. The daemon behind it is the real channel; what it answers is given. */
async function startGuestSession(ownSignIn = false) {
  const launch = issue(computer, 0);
  let daemonToken: string | null = launch;
  const asked: string[] = [];
  const daemon = await createSessionDaemonAuthorityFixture({ sessionId: SESSION_ID,
    execute: async () => { throw new Error('No Action expected'); },
    dispatchService: async ({ operation }) => {
      if (operation.kind !== 'admitted_facts.read' || operation.demand.kind !== 'machine_sign_in' || !daemonToken) {
        return { ok: false, error: { code: REQUESTER_ADMITTED_FACTS_UNAVAILABLE, message: 'Unavailable' } };
      }
      asked.push(daemonToken);
      return { ok: true, result: { kind: 'admitted_facts', facts: { kind: 'machine_sign_in', token: daemonToken } } };
    } });
  closing.push(() => daemon.close());
  const guestToken = issue({ account: 'guest', signInId: 'guest-sign-in' }, 0, 30 * DAY_MS);
  const credentials: StoredCredentials = ownSignIn ? bindRequesterSessionCredentialScope({ token: guestToken, encryption: null }, {
    serverId: configuration.activeServerId, serverHttpBaseUrl: home.url, requesterSession: { sessionId: SESSION_ID,
      attribution: { serverId: configuration.activeServerId, accountId: 'guest', machineId: MACHINE_ID, installationId: 'installation' } } })
    : WITHHELD_SESSION_CREDENTIALS;
  const api = await ApiClient.create(credentials);
  api.setLocalMachineId(MACHINE_ID);
  const snapshot = await fetchServerFeaturesSnapshot({ serverUrl: home.url, token: launch });
  api.setServerFeaturesSnapshotProvider(() => snapshot);
  const proof = { [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: START, [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: 'session.spawn_new',
    [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: 'proof', [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: 'target' } as const;
  const session = bindRestrictedSessionRuntime(createPlainSessionFixture({ id: SESSION_ID, metadataLayoutVersion: 1 }), {
    accountId: 'guest', sessionId: SESSION_ID, machineId: MACHINE_ID, serverId: configuration.activeServerId,
    serverIdentityId: 'srv_legacy_route', serverUrl: resolveServerHttpBaseUrl(), machineBearer: launch,
    proof, detailProof: { ...proof, [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: DETAIL_PROOF } });
  const client: ApiSessionClient = await api.sessionSyncClient(session);
  closing.push(() => client.close());
  const phases: string[] = [];
  client.subscribeToSessionConnectionState(state => { phases.push(state.phase); });
  await vi.waitFor(() => expect(home.live.size).toBe(1), { timeout: 20_000 });
  return { client, launch, guestToken, phases, asked,
    daemonHolds(token: string | null) { daemonToken = token; },
    /** The Home's status for one read of this Session's queue. */
    read: async (token = launch) => await axios.get(`${home.url}/v2/sessions/${SESSION_ID}/pending`,
      { headers: { Authorization: `Bearer ${token}` } }).then(response => response.status, (error: unknown) => readHttpStatus(error)) };
}
const endLaunchSignIn = () => vi.setSystemTime(Date.now() + DAY_MS + 60_000);

it.each([['no sign-in of their own here', false], ['Full access and their own sign-in', true]] as const)(
  "a guest's chat with %s goes on after the computer's sign-in it started with ran out", async (_name, ownSignIn) => {
    const { launch, guestToken, phases, daemonHolds, read, asked } = await startGuestSession(ownSignIn);
    expect(await read()).toBe(200);
    expect(asked).toEqual([]);

    // The daemon renewed its sign-in in between; the chat's process still holds the one it started with.
    endLaunchSignIn();
    const renewed = issue(computer, 1);
    daemonHolds(renewed);

    // Without any restart its signed reads go on, with the proof of its own start.
    expect(await read()).toBe(200);
    expect(home.reads.at(-1)).toEqual({ token: renewed, signed: true, status: 200 });

    // And after the Home restarted, so does its connection.
    phases.length = 0;
    home.restart();
    await vi.waitFor(() => expect(home.connections.at(-1)).toEqual({ token: renewed, accepted: true }), { timeout: 20_000 });
    await vi.waitFor(() => expect(phases.at(-1)).toBe('online'), { timeout: 20_000 });
    expect(phases).not.toContain('auth_failed');
    expect(home.connections.some(({ token }) => token === guestToken)).toBe(false);
    // The daemon is asked once, not for every request.
    expect(asked).toEqual([renewed]);
    expect(launch).not.toBe(renewed);
  }, 60_000);

it.each([
  ['another Account', { account: 'another-owner', signInId: 'their-sign-in' }],
  ['a later sign-in of the same Account', { ...computer, signInId: 'later-sign-in' }],
] as const)("never sends the token of %s in a guest's chat", async (_name, other) => {
  const { launch, daemonHolds, read } = await startGuestSession();
  endLaunchSignIn();
  const token = issue(other, 0);
  daemonHolds(token);
  expect(await read()).toBe(401);
  expect(home.reads.every(sent => sent.token === launch)).toBe(true);
  // Nor does the proof of this start go out with a bearer that isn't this computer's sign-in.
  await read(token);
  expect(home.reads.at(-1)).toEqual({ token, signed: false, status: 403 });
}, 60_000);

it("asks again once the daemon is back when it couldn't answer", async () => {
  const { daemonHolds, read } = await startGuestSession();
  endLaunchSignIn();
  daemonHolds(null);
  expect(await read()).toBe(401);
  const renewed = issue(computer, 1);
  daemonHolds(renewed);
  expect(await read()).toBe(200);
  expect(home.reads.at(-1)?.token).toBe(renewed);
}, 60_000);

it('asks a Session that is still open when several in one process started with the same sign-in', async () => {
  const launch = issue(computer, 0);
  const renewed = issue(computer, 1, 2 * DAY_MS);
  const readServerUrl = () => home.url;
  // Each Session's own channel to the daemon ends with that Session.
  let firstOpen = true;
  const releaseFirst = holdSessionSignIn({ token: launch, readServerUrl, resolveToken: async () => firstOpen ? renewed : launch });
  const releaseSecond = holdSessionSignIn({ token: launch, readServerUrl, resolveToken: async () => renewed });
  releaseFirst();
  firstOpen = false;
  endLaunchSignIn();
  expect(await sessionSignInToken(launch, readServerUrl)).toBe(renewed);
  releaseSecond();
  expect(sessionSignInToken(launch, readServerUrl)).toBe(launch);
});
