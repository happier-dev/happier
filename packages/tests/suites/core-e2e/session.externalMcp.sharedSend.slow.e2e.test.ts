import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { expect, it } from 'vitest';
import { ACTION_EXECUTE_TOOL_NAME } from '@happier-dev/protocol/actions/actionInvokeInput';
import { APPROVAL_REQUEST_DECIDE_ACTION_ID_V1, SESSION_MESSAGE_SEND_ACTION_ID_V1, type ActionId } from '@happier-dev/protocol/actions/actionIds';
import type { SessionMessageAccountActorV1 } from '@happier-dev/protocol/sessions/messages/sessionMessageAccountActorV1';
import { API_TOKEN_FULL_GRANT_V1, type ApiTokenGrantV1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { createRemoteAssistantConsentProofV2 } from '@happier-dev/protocol/crypto/remoteAssistantConsentProof';
import { resolveCliAccountScopedCryptoMaterial } from '../../../../apps/cli/src/auth/accountScopedCryptoMaterial';
import { connectRemoteMcpClient, createRemoteMcpOutputRedaction } from '../../../../apps/cli/src/mcp/bridges/connectRemoteMcpClient';
import { startProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { parseToolJson } from '../../src/testkit/externalMcp';
import { createIsolatedFakeClaudeControlShim } from '../../src/testkit/fakeClaude';
import { fetchJson } from '../../src/testkit/http';
import { listPendingQueueV2 } from '../../src/testkit/pendingQueueV2';
import { createRunDirs } from '../../src/testkit/runDir';
import { addFriend, fetchAccountId, setUsername } from '../../src/testkit/socialFriends';
import { waitFor } from '../../src/testkit/timing';

const clientId = 'https://guestsend-fixture.example.test/client.json';
const callback = 'http://127.0.0.1:9/mcp/callback';
type Home = Awaited<ReturnType<typeof startProjectDaemonFixture>>;
type Person = Awaited<ReturnType<Home['createAccount']>>;

async function connect(home: Home, person: Person, accountId: string, grant: ApiTokenGrantV1 = API_TOKEN_FULL_GRANT_V1) {
    const resource = new URL('/mcp', home.server.baseUrl);
    const accountContentRoot = resolveCliAccountScopedCryptoMaterial(person.credentials)?.contentRoot;
    const tokenId = randomUUID();
    const verifier = randomBytes(32).toString('base64url');
    const approved = await fetch(new URL('/oauth/mcp/authorize', resource), {
        method: 'POST',
        headers: { authorization: `Bearer ${person.auth.token}`, 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ response_type: 'code', client_id: clientId, redirect_uri: callback, resource: resource.href,
            scope: 'mcp:tools', code_challenge_method: 'S256', code_challenge: createHash('sha256').update(verifier).digest('base64url'),
            decision: 'approve', grant,
            ...(accountContentRoot ? { encrypted_content: 'via_home', token_id: tokenId,
                encrypted_content_proof: createRemoteAssistantConsentProofV2({ accountContentRoot, serverIdentityId: home.serverId, accountId, tokenId,
                    grant: { ...grant, oauth: { resource: resource.href, scope: 'mcp:tools', encryptedContent: 'via_home' } } }) } : {}),
        }),
    });
    expect(approved.status, 'authorize disposable connection').toBe(200);
    const { code } = await approved.json() as { code: string };
    async function exchange(parameters: Record<string, string>) {
        const response = await fetch(new URL('/oauth/mcp/token', resource), {
            method: 'POST',
            body: new URLSearchParams({ client_id: clientId, resource: resource.href, ...parameters }),
        });
        expect(response.status, 'exchange disposable connection').toBe(200);
        return await response.json() as { access_token: string; refresh_token: string; token_id: string };
    }
    const issued = await exchange({ grant_type: 'authorization_code', redirect_uri: callback, code, code_verifier: verifier });

    async function open(bearer: string) {
        const config = { transport: 'http' as const, url: resource.href,
            headers: { authorization: `Bearer ${bearer}` }, redactionValues: [bearer] };
        const redaction = createRemoteMcpOutputRedaction(config);
        try {
            const client = await connectRemoteMcpClient(config, redaction);
            async function call(actionId: ActionId, input: unknown, machineId?: string) {
                const reply = await client.callTool({ name: ACTION_EXECUTE_TOOL_NAME,
                    arguments: { actionId, ...(machineId ? { machineId } : {}), input } });
                return { isError: reply.isError === true, result: parseToolJson<unknown>(reply) };
            }
            return {
                call,
                async send(sessionId: string, localId: string, machineId?: string, explicitNoReply = true) {
                    const { result } = await call(SESSION_MESSAGE_SEND_ACTION_ID_V1,
                        { sessionId, localId, message: localId, ...(explicitNoReply ? { reply: 'none' } : {}) }, machineId);
                    return result;
                },
                async close() { try { await client.close(); } finally { redaction.close(); } },
            };
        } catch (error) {
            redaction.close();
            throw error;
        }
    }

    return {
        ...await open(issued.access_token),
        async refresh() {
            const refreshed = await exchange({ grant_type: 'refresh_token', refresh_token: issued.refresh_token });
            expect(refreshed.token_id).toBe(issued.token_id);
            return await open(refreshed.access_token);
        },
    };
}

it.each(['e2ee', 'plain'] as const)('sends shared text on a disposable %s Home using real Home and daemon processes', async mode => {
    const testDir = createRunDirs({ runLabel: 'guestsend' }).testDir(mode);
    const home = await startProjectDaemonFixture({
        testDir, dbProvider: 'sqlite', personActionSurface: 'coreAction',
        ...(mode === 'plain' ? { daemonAuthentication: 'existing-terminal' as const } : {}),
        serverPreloadModules: [new URL('../../src/testkit/oauth/mcpConnectClientDocument.preload.mjs', import.meta.url).href],
        serverEnv: {
            HAPPIER_TEST_MCP_CLIENT_DOCUMENT: JSON.stringify({ client_id: clientId, client_name: 'Guest send fixture assistant', redirect_uris: [callback] }),
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: mode === 'plain' ? 'plaintext_only' : 'optional',
            HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: mode,
            HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: '1',
            HAPPIER_FEATURE_SHARING_SESSION__ENABLED: '1',
            HAPPIER_FEATURE_SOCIAL_FRIENDS__ENABLED: '1', HAPPIER_FEATURE_SOCIAL_FRIENDS__ALLOW_USERNAME: '1',
        },
    });
    const connections: Array<{ close(): Promise<void> }> = [];
    try {
        const options = mode === 'plain' ? { encryptionMode: 'plain' as const } : {};
        const owner = await home.createAccount('owner', options);
        const guest = await home.createAccount('guest', options);
        const baseUrl = home.server.baseUrl;
        const ownerId = await fetchAccountId(baseUrl, owner.auth.token);
        const guestId = await fetchAccountId(baseUrl, guest.auth.token);
        await setUsername(baseUrl, owner.auth.token, 'guestsend_owner');
        await setUsername(baseUrl, guest.auth.token, 'guestsend_guest');
        await addFriend(baseUrl, owner.auth.token, guestId);
        await addFriend(baseUrl, guest.auth.token, ownerId);
        const vendor = await createIsolatedFakeClaudeControlShim({
            testDir, scenario: 'session-mcp-tool', captureEnvironmentKeys: [], logFullStdin: false,
        });
        const ownerMachine = await home.enrollDaemon(owner, { env: { HAPPIER_CLAUDE_PATH: vendor.executablePath } });
        const encryptedGuestMachine = mode === 'e2ee' ? await home.enrollDaemon(guest) : undefined;
        const { sessionId } = await home.assertKnownGoodSessionControl(owner, ownerMachine, { permissionMode: 'default' });
        const subject = { kind: 'account', accountId: guestId };
        const setShare = (accessLevel: 'edit' | 'view' | 'admin') => owner.executeAsPerson('session.access.grant.set', {
            sessionId, subject, accessLevel, canApprovePermissions: false,
        });
        expect(await setShare('edit')).toMatchObject({ ok: true });
        const ownerAssistant = await connect(home, owner, ownerId);
        connections.push(ownerAssistant);
        const guestAssistant = await connect(home, guest, guestId, { ...API_TOKEN_FULL_GRANT_V1, approve: mode === 'e2ee' });
        connections.push(guestAssistant);
        const prefix = 'gs-' + randomUUID();
        if (mode === 'plain') {
            expect.soft(await guestAssistant.send(sessionId, `${prefix}-offline`), 'guest has no online Machine')
                .toMatchObject({ errorCode: 'target_unavailable' });
        }
        const guestMachine = encryptedGuestMachine ?? await home.enrollDaemon(guest);
        console.info(`GUESTSEND ${mode} real Home and two signed daemons ready`);
        const localIds = ['guest-auto', 'guest-machine', 'owner-auto', 'owner-machine'].map(name => `${prefix}-${name}`);
        const accepted = { status: 'accepted' };
        expect.soft(await guestAssistant.send(sessionId, localIds[0]!), 'Edit automatic').toMatchObject(accepted);
        expect.soft(await guestAssistant.send(sessionId, localIds[1]!, guestMachine.target.machineId), 'Edit explicit guest Machine').toMatchObject(accepted);
        expect.soft(await ownerAssistant.send(sessionId, localIds[2]!), 'Owner automatic').toMatchObject(accepted);
        expect.soft(await ownerAssistant.send(sessionId, localIds[3]!, ownerMachine.target.machineId), 'Owner explicit own Machine').toMatchObject(accepted);
        const repeated = await guestAssistant.send(sessionId, localIds[0]!);
        expect.soft(repeated).toMatchObject({ status: expect.stringMatching(/^(accepted|alreadyAccepted)$/) });
        const limited = await connect(home, guest, guestId, { ...API_TOKEN_FULL_GRANT_V1, targets: { sessions: [randomUUID()], machines: [guestMachine.target.machineId] } });
        connections.push(limited);
        const scopeRefusal = await limited.send(sessionId, `${prefix}-scope`);
        expect.soft(scopeRefusal).toMatchObject({ errorCode: 'action_forbidden' });
        expect(await setShare('view')).toMatchObject({ ok: true });
        for (const [label, machine] of [['auto', undefined], ['machine', guestMachine.target.machineId]] as const) {
            const result = await guestAssistant.send(sessionId, `${prefix}-view-${label}`, machine);
            expect.soft(result, `View ${label}`).toMatchObject({ code: 'session_access_forbidden', message: expect.stringContaining('Ask the session owner for Can steer.') });
        }
        expect(await setShare('admin')).toMatchObject({ ok: true });
        const adminId = `${prefix}-admin`;
        expect.soft(await guestAssistant.send(sessionId, adminId), 'Admin automatic').toMatchObject(accepted);
        if (mode === 'e2ee') await guestMachine.restart(async () => {
            await waitFor(async () => {
                const response = await fetchJson<{ id: string; active: boolean }[]>(
                    `${baseUrl}/v1/machines`, { headers: { Authorization: `Bearer ${guest.auth.token}` } });
                return response.status === 200 && response.data.some(machine =>
                    machine.id === guestMachine.target.machineId && machine.active === false);
            }, { context: 'Home observes the guest Machine go offline' });
            const offline = await guestAssistant.send(sessionId, `${prefix}-offline`);
            expect.soft(offline, 'guest has no online Machine').toMatchObject({
                errorCode: 'e2ee_machine_required',
                message: expect.stringContaining('Only one of your own Machines can open it, and it must be online.'),
            });
        });
        expect(await owner.executeAsPerson('session.access.grant.remove', { sessionId, subject }))
            .toMatchObject({ ok: true });
        const revoked = await guestAssistant.send(sessionId, `${prefix}-revoked`, guestMachine.target.machineId);
        expect.soft(revoked, 'guest send after the share is revoked').toHaveProperty('errorCode');
        const readOwnersTranscript = async () => {
            const response = await fetchJson<{ messages: { localId: string | null; accountActor?: SessionMessageAccountActorV1 | null }[] }>(
                `${baseUrl}/v1/sessions/${sessionId}/messages?limit=100`, { headers: { Authorization: `Bearer ${owner.auth.token}` } });
            expect(response.status).toBe(200);
            return response.data.messages.filter(row => row.localId?.startsWith(prefix));
        };
        const expectedLocalIds = [...localIds, adminId];
        await waitFor(async () => (await readOwnersTranscript()).length >= expectedLocalIds.length,
            { context: 'the owner sees the input messages committed to the transcript' });
        const transcript = await readOwnersTranscript();
        expect(transcript.map(row => row.localId).sort()).toEqual(expectedLocalIds.sort());
        for (const localId of [localIds[0], localIds[1], adminId]) {
            expect(transcript.find(row => row.localId === localId)?.accountActor).toMatchObject({
                accountId: guestId, profile: { username: 'guestsend_guest' },
            });
        }
        console.info(`GUESTSEND ${mode} Edit 2/2, View 2/2 refused, owner 2/2, Admin accepted, offline and revoked refused, scoped token refused, retry deduplicated and owner sees guest rows as guestsend_guest`);
        if (mode === 'e2ee') {
            expect(await setShare('edit')).toMatchObject({ ok: true });
            expect(await guest.executeAsPerson('actions.policy.set', {
                actionId: SESSION_MESSAGE_SEND_ACTION_ID_V1, audience: 'mcp', mode: 'ask_first',
            })).toMatchObject({ ok: true });
            await guestMachine.restart();
            await ownerMachine.daemon.stop();

            for (const [label, explicitNoReply] of [['reply-none', true], ['reply-omitted', false]] as const) {
                const askLocalId = `${prefix}-ask-${label}`;
                const pendingRows = async () => {
                    const pending = await listPendingQueueV2({ baseUrl, token: owner.auth.token, sessionId });
                    expect(pending.status).toBe(200);
                    return pending.data.pending?.filter(row => row.localId === askLocalId);
                };
                const asked = await guestAssistant.send(sessionId, askLocalId, guestMachine.target.machineId, explicitNoReply);
                expect(asked).toMatchObject({ errorCode: 'approval_required', details: { artifactId: expect.any(String) } });
                const { artifactId } = (asked as { details: { artifactId: string } }).details;
                expect(await pendingRows()).toEqual([]);
                if (!explicitNoReply) {
                    const refreshed = await guestAssistant.refresh();
                    connections.push(refreshed);
                    const selfApproval = await refreshed.call(APPROVAL_REQUEST_DECIDE_ACTION_ID_V1,
                        { artifactId, decision: 'approve' }, guestMachine.target.machineId);
                    expect.soft(selfApproval).toMatchObject({ isError: true, result: { errorCode: 'approval_self_approval_forbidden' } });
                    expect.soft(await guest.execute('approval.request.get', { artifactId })).toMatchObject({
                        ok: true, result: { request: { status: 'open' } },
                    });
                    expect.soft(await pendingRows()).toEqual([]);
                }
                const decided = await guest.executeAsPerson(APPROVAL_REQUEST_DECIDE_ACTION_ID_V1, { artifactId, decision: 'approve' });
                expect(decided, JSON.stringify(decided)).toMatchObject({ ok: true, result: { status: 'executed' } });
                const approval = await guest.execute('approval.request.get', { artifactId });
                expect(approval, JSON.stringify(approval)).toMatchObject({
                    ok: true, result: { request: { status: 'executed', execution: { ok: true } } },
                });
                expect(await pendingRows()).toEqual([expect.objectContaining({ localId: askLocalId, authorAccountId: guestId })]);
                console.info(`GUESTSEND encrypted explicit Machine with ${label}: approved once, one Pending row authored by guest`);
            }
        }
    } finally {
        try {
            for (const connection of connections.reverse()) await connection.close();
        } finally {
            await home.stop();
            await rm(home.server.dataDir, { recursive: true, force: true });
        }
    }
});
