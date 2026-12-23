import { createServer } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { SessionEffectiveAccessV1Schema, projectSessionAccessCapabilitiesV1, type ActionExecutorContext } from '@happier-dev/protocol';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { ActionRequestAttributionV1Schema } from '@happier-dev/protocol/actions/actionRequestAttributionV1';
import { createCliActionExecutorFromCredentials } from './createCliActionExecutorFromCredentials';

const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
const sessionId = 'c123456789012345678901234';
let close: (() => Promise<void>) | undefined;
afterEach(async () => { await close?.(); close = undefined; });

/** The Home as an HTTP boundary: it keeps every write it receives. Policy, admission and the savers stay real. */
async function createHome() {
  const writes: Readonly<{ path: string; body: unknown }>[] = [];
  const server = createServer(async (request, response) => {
    let bytes = ''; for await (const chunk of request) bytes += chunk;
    const path = new URL(request.url ?? '/', 'http://home').pathname;
    const send = (value: unknown, status = 200) => { response.writeHead(status, { 'content-type': 'application/json' }); response.end(JSON.stringify(value)); };
    if (request.method !== 'GET' && request.method !== 'HEAD') writes.push({ path, body: JSON.parse(bytes || '{}') });
    if (path === '/v1/account/encryption') return send({ mode: 'plain', updatedAt: 1 });
    if (path === '/v1/account/encryption/currentness') return send({ mode: 'plain', version: 1, settingsVersion: 1,
      signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 });
    if (path.startsWith('/v1/features')) return send({ features: { teams: { enabled: true } }, capabilities: { serverIdentity: { serverIdentityId: 'home' } } });
    if (path === '/v2/account/settings') return send({ content: { t: 'plain', v: {} }, version: 1 });
    if (path === `/v2/sessions/${sessionId}`) return send({ session: {
      id: sessionId, seq: 0, createdAt: 1, updatedAt: 1, active: false, activeAt: 1, encryptionMode: 'plain', metadataLayoutVersion: 0, metadataVersion: 1,
      metadata: JSON.stringify({ path: '/repo', host: 'host' }), agentState: null, agentStateVersion: 1, dataEncryptionKey: null,
      effectiveAccess: SessionEffectiveAccessV1Schema.parse({ v: 1, level: 'owner', sources: [{ kind: 'owner' }],
        capabilities: projectSessionAccessCapabilitiesV1({ owner: true, grants: [] }) }) } });
    return send({ error: 'missing_fixture_endpoint' }, 404);
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  close = async () => { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); };
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Expected a loopback listener');
  const executor = createCliActionExecutorFromCredentials({ serverId: 'home', serverIdentityId: 'home',
    serverApiUrl: `http://127.0.0.1:${address.port}`, credentials: { encryption: null, credentialProvenance: 'stored_session',
      token: `${encode({ alg: 'none' })}.${encode({ sub: 'owner', session: 'fixture', tokenEpoch: 1,
        provenance: { v: 1, kind: 'account', authority: 'present_user' } })}.signature` } });
  return { writes, executor };
}

const agentCaller = { kind: 'session' as const, sessionId, starterDepth: 0, turnDepth: 0 };
const turnOf = (accountId: string, approver?: string, actionId?: ActionId): ActionExecutorContext => ({
  surface: 'agent', authority: 'account_automation', serverId: 'home', serverIdentityId: 'home', runtimeAccountId: 'owner', defaultSessionId: sessionId,
  actionRequestId: 'request', approvalProfileId: null, callerPermissionMode: 'safe-yolo', actionCaller: agentCaller,
  actionRequestAttributionV1: ActionRequestAttributionV1Schema.parse({ requestRef: 'turn', requester: { serverId: 'home', accountId },
    persona: { serverId: 'home', sessionId }, origin: null }),
  ...(approver && actionId ? { bypassApprovals: true, approvedActionReplay: { artifactId: 'ask', origin: { surface: 'agent', caller: agentCaller } },
    presentUserApproval: { artifactId: 'ask', actionId, requestId: 'request', inputDigest: 'digest', requestSurface: 'agent', decidingAccountId: approver } } : {}),
});

describe('what belongs to the Session owner\'s Account, saved through the real owners', () => {
  it.each([
    ['secrets.create', { name: 'Token', value: 'private-value' }, '/v1/account/saved-secrets/resources'],
    ['session.access.grant.set', { sessionId, subject: { kind: 'account', accountId: 'guest' }, accessLevel: 'admin', canApprovePermissions: true }, '/v2/sessions/access-grants/set'],
    ['teams.members.add', { v: 1, teamId: 'team', accountId: 'guest', role: 'admin', historyAccess: 'all_existing' }, '/v1/teams/members/add'],
  ] as const)('%s reaches the Home for the owner\'s approval, never for another person\'s turn', async (actionId, input, path) => {
    const { writes, executor } = await createHome();
    for (const context of [turnOf('guest'), turnOf('guest', 'guest', actionId)]) {
      expect(await executor.execute(actionId, input, context)).toMatchObject({ ok: false, errorCode: 'permission_denied' });
    }
    expect(writes).toEqual([]);
    for (const requester of ['owner', 'guest']) {
      const saved = await executor.execute(actionId, input, turnOf(requester, 'owner', actionId));
      expect(writes.map(write => write.path), JSON.stringify(saved)).toEqual([path]);
      writes.length = 0;
    }
  });
});
