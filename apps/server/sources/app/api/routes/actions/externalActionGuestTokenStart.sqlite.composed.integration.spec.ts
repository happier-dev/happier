import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import nacl from 'tweetnacl';
import { decodeBase64 } from 'privacy-kit';
import { MACHINE_PLAIN_DATA_KEY_MARKER, encodePlainMachineStoredContent } from '@happier-dev/protocol';
import { EXTERNAL_ACTION_EFFECT_ACTION_HEADER, EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER, EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER,
    EXTERNAL_ACTION_RESOLVED_TARGET_HEADER, encodeExternalActionResolvedTargetV1, signExternalActionMachineRequestV1 } from '@happier-dev/protocol/actions';
import { SESSION_MESSAGE_SEND_ACTION_ID_V1, SESSION_SPAWN_NEW_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { createExternalActionDaemonDispatchResponse, ExternalActionDaemonDispatchRequestSchema, prepareExternalActionResponseEnvelopeV1,
    ExternalActionExecutionAuthorizationV1Schema, type ExternalActionExecutionAuthorizationV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { OTHER_COMPUTER_SIGN_IN_METHOD_V1 } from '@happier-dev/protocol/auth/accountSignIns';
import { API_TOKEN_FULL_GRANT_V1, type ApiTokenGrantV1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { deriveRestrictedSpawnSessionCreationTagV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationAuthorizationV1';
import { auth } from '@/app/auth/auth';
import { currentAccountStoredContentCompatibilityHeaders } from '@/app/api/testkit/accountStoredContentCompatibility';
import { createExternalActionDaemonDispatcher, type ExternalActionForwardRpcCall } from '@/app/api/socket/externalActionDispatcher';
import { createSocketRoomDiscoveryHarness } from '@/app/api/testkit/socketHarness';
import { removeMachineAccessGrantInTx } from '@/app/machines/machineAccess';
import { db } from '@/storage/db';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { inTx } from '@/storage/inTx';
import { createDatabaseIntegrationHarness } from '@/testkit/databaseIntegrationHarness';
import { setEligibleMachineAccessGrantInTx } from '@/testkit/machineAccessGrant.testkit';
import { preparePlainAccountApiTokenLabel } from '@/testkit/privateLabelFixture';
import { matchesInstalledRestrictedSpawnScope } from '../../../../../../cli/src/auth/restrictedMachineCredentialScope';
import { createAuthenticatedTestApp } from '../../testkit/sqliteFastify';
import { registerSessionCreateOrLoadRoute } from '../session/registerSessionCreateOrLoadRoute';
import { registerSessionListingRoutes } from '../session/registerSessionListingRoutes';
import { registerSessionSecretGrantRoutes } from '../session/registerSessionSecretGrantRoutes';
import { registerExternalActionRoutes } from './registerExternalActionRoutes';

const actionId = SESSION_SPAWN_NEW_ACTION_ID_V1;
let harness: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>>;
beforeAll(async () => {
    harness = await createDatabaseIntegrationHarness({ tempDirPrefix: 'guest-token-start-', initAuth: true,
        env: { AUTH_REQUIRED_LOGIN_PROVIDERS: '', HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional' } });
}, 120_000);
afterAll(async () => { await harness?.close(); });

/** A person's own API key and somebody else's computer that is shared with them. The socket to that computer is the boundary. */
async function createGuestJourney(accessClass: 'full' | 'restricted', options: Readonly<{ shared?: false }> = {}) {
    const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
    const guest = await db.account.create({ data: { encryptionMode: 'plain' } });
    const keys = nacl.sign.keyPair();
    const installationId = randomUUID();
    const machineId = randomUUID();
    await db.machine.create({ data: { id: machineId, accountId: owner.id, accessClass, active: true, lastActiveAt: new Date(),
        installationId, installationPublicKey: keys.publicKey,
        metadata: encodePlainMachineStoredContent({ host: 'shared', platform: 'linux', happyCliVersion: 'test',
            homeDir: '/home/shared', happyHomeDir: '/home/shared/.happier' }),
        dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64'),
        operationProtocolCapabilitiesRevision: 1,
        operationProtocolCapabilities: { externalActionExecutionAuthorization: { protocolVersions: [1] },
            requesterExecutionIsolation: { protocolVersions: [1] } } } });
    if (options.shared !== false) {
        expect(await inTx(tx => setEligibleMachineAccessGrantInTx(tx, { actorAccountId: owner.id, machineId,
            principal: { kind: 'account', accountId: guest.id }, level: 'view' }))).toMatchObject({ kind: 'saved' });
    }
    const received: Array<ReturnType<typeof ExternalActionDaemonDispatchRequestSchema.parse>> = [];
    const forwardRpc: ExternalActionForwardRpcCall = async request => {
        const packet = ExternalActionDaemonDispatchRequestSchema.parse(request.callParams);
        received.push(packet);
        return { ok: true, result: createExternalActionDaemonDispatchResponse(prepareExternalActionResponseEnvelopeV1({ v: 1, actionId: packet.actionId,
            ...(packet.envelope.requestId ? { requestId: packet.envelope.requestId } : {}), execution: { ok: true, result: { type: 'started' } } })) };
    };
    const app = createAuthenticatedTestApp({ authentication: 'real' });
    registerExternalActionRoutes(app, { dispatch: createExternalActionDaemonDispatcher({ io: createSocketRoomDiscoveryHarness(async () => []), forwardRpc }) });
    registerSessionCreateOrLoadRoute(app);
    registerSessionListingRoutes(app);
    registerSessionSecretGrantRoutes(app);
    const createKey = async (grant: Partial<ApiTokenGrantV1> = {}, parentTokenId?: string) => auth.createApiToken({ accountId: guest.id,
        tokenId: randomUUID(), label: await preparePlainAccountApiTokenLabel(guest.id, 'Guest key'),
        grant: { ...API_TOKEN_FULL_GRANT_V1, ...grant }, ...(parentTokenId ? { parentTokenId, expiresAt: new Date(Date.now() + 60_000) } : {}) });
    const start = (bearer: string, input: Readonly<Record<string, unknown>> = {}, target = machineId) => app.inject({ method: 'POST',
        url: `/v1/actions/${actionId}`, headers: { authorization: `Bearer ${bearer}` },
        payload: { v: 1, requestId: randomUUID(), target: { kind: 'machine', machineId: target }, input: {
            directory: { kind: 'path', path: '/workspace' },
            agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } }, ...input } } });
    // A Restricted computer sends its own sign-in with every signed call.
    let installedBearer: string | undefined;
    if (accessClass === 'restricted') {
        const signIn = await db.accountSignIn.create({ data: { accountId: owner.id, kind: 'terminal', method: 'approval' } });
        await db.machine.update({ where: { id: machineId }, data: { signInId: signIn.id } });
        installedBearer = await auth.createToken(owner.id, { restrictedMachine: { v: 1, homeId: await getOrCreateServerIdentityId(), machineId, installationId } },
            { kind: 'restricted_machine', authority: 'account_automation', signIn: { existing: signIn.id } });
    }
    /** The shared computer carrying out the signed start it received. */
    const installed = (signed: ExternalActionExecutionAuthorizationV1) => (method: 'GET' | 'POST', path: string, body?: Record<string, unknown>) =>
        app.inject({ method, url: path, ...(body ? { payload: body } : {}), headers: { ...currentAccountStoredContentCompatibilityHeaders,
            ...(installedBearer ? { authorization: `Bearer ${installedBearer}` } : {}),
            [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: signed.token, [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: actionId,
            [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: encodeExternalActionResolvedTargetV1(signed.binding.target),
            [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: signExternalActionMachineRequestV1({ authorizationToken: signed.token,
                effectActionId: actionId, target: signed.binding.target, installationId, requestId: signed.binding.requestId,
                method, path, body, privateKey: keys.secretKey }) } });
    const bear = (signed: ExternalActionExecutionAuthorizationV1) => installed(signed)('POST', '/v1/sessions', {
        tag: deriveRestrictedSpawnSessionCreationTagV1(signed.binding), metadataLayoutVersion: 1,
        sharedMetadata: { ciphertext: JSON.stringify({ v: 1 }) }, ownerMetadata: { t: 'plain', v: { v: 1 } },
        dataEncryptionKey: null, encryptionMode: 'plain' });
    const signedStart = () => {
        const signed = received.at(-1)?.executionAuthorization;
        if (!signed) throw new Error('The shared computer received no signed start');
        return signed;
    };
    return { app, owner, guest, machineId, received, createKey, start, installed, bear, signedStart };
}

it.each(['full', 'restricted'] as const)("starts a person's Session on a %s computer shared with them by their own API key", async accessClass => {
    const j = await createGuestJourney(accessClass);
    try {
        const key = await j.createKey();
        const answer = await j.start(key.token);
        expect(answer.json(), answer.body).toMatchObject({ execution: { ok: true } });

        // The computer gets the person's work there, never their key, its rights or a sign-in.
        const packet = j.received[0]!;
        const signed = j.signedStart();
        expect(signed.binding).toMatchObject({ accountId: j.guest.id, custodianAccountId: j.owner.id, machineId: j.machineId,
            authentication: { kind: 'terminal' }, restrictedTarget: true });
        expect(signed.binding).not.toHaveProperty('grant');
        expect(packet.principal).toMatchObject({ accountId: j.guest.id, authority: 'account_automation', authentication: { kind: 'terminal' } });
        expect(JSON.stringify(packet)).not.toContain(key.token);
        expect(signed.requesterAccountContext).toBeUndefined();
        expect(matchesInstalledRestrictedSpawnScope(undefined, signed)).toBe(true);

        const born = await j.bear(signed);
        expect(born.statusCode, born.body).toBe(200);
        const sessionId: string = born.json().session.id;
        expect(await db.session.findUniqueOrThrow({ where: { id: sessionId }, select: { accountId: true, createdByApiTokenId: true } }))
            .toEqual({ accountId: j.guest.id, createdByApiTokenId: null });

        // Nothing here is the person: neither the key nor the computer with this start can hand out their secrets.
        const { installationId } = await db.machine.findUniqueOrThrow({ where: { id: j.machineId }, select: { installationId: true } });
        const publish = { path: `/v1/sessions/${sessionId}/machine-secret-grants`,
            body: { operation: 'set', sessionId, machineId: j.machineId, installationId, grants: [] } };
        const byKey = await j.app.inject({ method: 'POST', url: publish.path, headers: { authorization: `Bearer ${key.token}` }, payload: publish.body });
        expect(byKey.statusCode, byKey.body).toBe(403);
        const byStart = await j.installed(signed)('POST', publish.path, publish.body);
        expect(byStart.statusCode, byStart.body).toBe(403);

        // A second start uses the same row in the person's list of sign-ins.
        expect((await j.start(key.token)).json()).toMatchObject({ execution: { ok: true } });
        const signIns = await db.accountSignIn.findMany({ where: { accountId: j.guest.id }, select: { id: true, method: true } });
        expect(signIns).toEqual([{ id: expect.any(String), method: `${OTHER_COMPUTER_SIGN_IN_METHOD_V1}:${j.machineId}` }]);

        // Deleting the key ends nothing that runs and starts nothing new.
        await db.accountApiToken.delete({ where: { id: key.tokenId } });
        const running = await j.installed(signed)('GET', `/v2/sessions/${sessionId}`);
        expect(running.statusCode, running.body).toBe(200);
        expect((await j.start(key.token)).statusCode).toBe(401);
        expect(j.received).toHaveLength(2);

        // Taking the computer away does end it.
        expect(await inTx(tx => removeMachineAccessGrantInTx(tx, { actorAccountId: j.owner.id, machineId: j.machineId,
            principal: { kind: 'account', accountId: j.guest.id } }))).toMatchObject({ kind: 'removed' });
        expect((await j.installed(signed)('GET', `/v2/sessions/${sessionId}`)).statusCode).toBe(403);
    } finally { await j.app.close(); }
});

it.each(['account', 'terminal'] as const)("starts an Agent's Session on a Full computer shared with its person without that person's %s sign-in", async kind => {
    const j = await createGuestJourney('full');
    try {
        const bearer = await auth.createToken(j.guest.id, undefined, kind === 'account'
            ? { kind, authority: 'present_user', signIn: 'new' } : { kind, authority: 'account_automation', signIn: 'new' });
        // The Agent runs on the person's own computer, and Home checks which computers it may reach from there.
        const signIn = await db.accountSignIn.findFirstOrThrow({ where: { accountId: j.guest.id } });
        await db.machine.create({ data: { id: randomUUID(), accountId: j.guest.id, active: true, lastActiveAt: new Date(), signInId: signIn.id,
            installationId: randomUUID(), installationPublicKey: nacl.sign.keyPair().publicKey,
            metadata: encodePlainMachineStoredContent({ host: 'own', platform: 'linux', happyCliVersion: 'test', homeDir: '/home/own', happyHomeDir: '/home/own/.happier' }),
            dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64') } });
        const envelope = { v: 1, requestId: randomUUID(), target: { kind: 'machine', machineId: j.machineId }, input: {
            directory: { kind: 'path', path: '/workspace' }, agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } } };
        const ask = async (extra: Record<string, unknown>) => {
            const answer = await j.app.inject({ method: 'POST', url: `/v1/actions/${actionId}/execution-authorization`,
                headers: { authorization: `Bearer ${bearer}` }, payload: { v: 1, machineId: j.machineId, envelope, ...extra } });
            expect(answer.statusCode, answer.body).toBe(200);
            return ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: answer.json().token, binding: answer.json().binding });
        };
        // The person's own start on a Full computer isn't held to one Session. Their Agent's is.
        expect((await ask({})).binding).not.toHaveProperty('restrictedTarget');
        const signed = await ask({ startsWithoutSignIn: true });
        expect(signed.binding).toMatchObject({ accountId: j.guest.id, custodianAccountId: j.owner.id, restrictedTarget: true });
        expect(matchesInstalledRestrictedSpawnScope(undefined, signed)).toBe(true);
        const born = await j.bear(signed);
        expect(born.statusCode, born.body).toBe(200);
        expect(await db.session.findUniqueOrThrow({ where: { id: born.json().session.id }, select: { accountId: true } })).toEqual({ accountId: j.guest.id });
    } finally { await j.app.close(); }
});

it('ends the work when the person signs out of that computer', async () => {
    const j = await createGuestJourney('full');
    try {
        await j.start((await j.createKey()).token);
        const signed = j.signedStart();
        const sessionId: string = (await j.bear(signed)).json().session.id;
        await db.accountSignIn.deleteMany({ where: { accountId: j.guest.id } });
        expect((await j.installed(signed)('GET', `/v2/sessions/${sessionId}`)).statusCode).toBe(401);
    } finally { await j.app.close(); }
});

it('keeps the key that started the Session as its starter', async () => {
    const j = await createGuestJourney('full');
    try {
        const parent = await j.createKey();
        const create = { directory: 'managed' as const, machineId: j.machineId, agentTargetKey: 'agent:happier.agent.codex/codex', placement: { folderId: null, tagIds: [] } };
        const child = await j.createKey({ actions: { families: [], ids: [actionId] }, targets: { sessions: [], machines: [j.machineId] }, create }, parent.tokenId);
        const input = { directory: { kind: 'managed' }, organizationPlacement: { sectionId: null, tagIds: [] } };
        const answer = await j.start(child.token, input);
        expect(answer.json(), answer.body).toMatchObject({ execution: { ok: true } });
        const born = await j.bear(j.signedStart());
        expect(born.statusCode, born.body).toBe(200);
        expect(await db.session.findUniqueOrThrow({ where: { id: born.json().session.id }, select: { createdByApiTokenId: true } }))
            .toEqual({ createdByApiTokenId: child.tokenId });
        // That is what lets the key's holder ask for a key to this Session, and to no other Session of the same person.
        const other = await db.session.create({ data: { accountId: j.guest.id, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}' } });
        const principal = await auth.verifyPat(parent.token);
        if (!principal.ok) throw new Error('The parent key must verify');
        const limits = { models: [{ agentTargetKey: create.agentTargetKey, providerConnectionId: null, modelId: 'small' }], permissionModes: ['read-only' as const] };
        const keyFor = async (sessionId: string) => auth.createChildApiToken({ principal, tokenId: randomUUID(),
            label: await preparePlainAccountApiTokenLabel(j.guest.id, 'Session key'), expiresAt: new Date(Date.now() + 60_000),
            grant: { ...API_TOKEN_FULL_GRANT_V1, ...limits, actions: { families: [], ids: [SESSION_MESSAGE_SEND_ACTION_ID_V1] },
                targets: { sessions: [sessionId], machines: [] } }, requireCreatedByChildTokenId: child.tokenId });
        const sessionId: string = born.json().session.id;
        const sessionKey = await keyFor(sessionId);
        // A later message by that key is the key's own request again, with the key's limits, and only to this Session.
        // The computer records where a Session runs once it is up; the fixture does that in its place.
        const { installationId } = await db.machine.findUniqueOrThrow({ where: { id: j.machineId }, select: { installationId: true } });
        const homeId = await getOrCreateServerIdentityId();
        for (const id of [sessionId, other.id]) {
            await db.session.update({ where: { id }, data: { runtimeMachineTarget: { homeId, accountId: j.guest.id, sessionId: id,
                machineId: j.machineId, installationId } } });
            await db.accessKey.create({ data: { accountId: j.guest.id, sessionId: id, machineId: j.machineId, data: 'plain-fixture' } });
        }
        const send = (target: string) => j.app.inject({ method: 'POST', url: `/v1/actions/${SESSION_MESSAGE_SEND_ACTION_ID_V1}`,
            headers: { authorization: `Bearer ${sessionKey.token}` }, payload: { v: 1, requestId: randomUUID(),
                target: { kind: 'session', sessionId: target }, input: { sessionId: target, localId: randomUUID(), message: 'And then?', requestedAction: { v: 1, kind: 'enqueue' }, reply: 'none' } } });
        const sent = await send(sessionId);
        expect(sent.json(), sent.body).toMatchObject({ execution: { ok: true } });
        expect(j.received.at(-1)?.executionAuthorization?.binding).toMatchObject({ credentialId: sessionKey.tokenId, grant: limits });
        expect((await send(other.id)).body).toContain('credential_scope_denied');
        await expect(keyFor(other.id)).rejects.toMatchObject({ code: 'api_token_child_invalid' });
        // The key's own folder limit is read before anything reaches the computer.
        expect((await j.start(child.token, { ...input, directory: { kind: 'path', path: '/elsewhere' } })).body).toContain('credential_scope_denied');
        expect(j.received).toHaveLength(2);
    } finally { await j.app.close(); }
});

it.each([
    { name: 'a key for another computer', grant: { targets: { sessions: [], machines: [randomUUID()] } }, code: 'credential_scope_denied' },
    { name: 'a key without this Action', grant: { actions: { families: [], ids: [SESSION_MESSAGE_SEND_ACTION_ID_V1] } }, code: 'credential_scope_denied' },
    // The start is no longer the key's own request behind this Home, so a limit read on the computer would be lost.
    { name: 'a key limited to some models', grant: { models: [{ agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId: null, modelId: 'small' }] }, code: 'credential_scope_denied' },
    { name: 'a key limited to some permission modes', grant: { permissionModes: ['read-only'] }, code: 'credential_scope_denied' },
    { name: 'a key that must ask first', grant: { actionPolicy: { [actionId]: { approvalRequiredSurfaces: ['api'] } } }, code: 'approval_required' },
] as const)('refuses $name before anything reaches the shared computer', async ({ grant, code }) => {
    const j = await createGuestJourney('full');
    try {
        const refused = await j.start((await j.createKey(structuredClone(grant) as Partial<ApiTokenGrantV1>)).token);
        expect(refused.body).toContain(code);
        expect(j.received).toEqual([]);
        expect(await db.accountSignIn.count({ where: { accountId: j.guest.id } })).toBe(0);
    } finally { await j.app.close(); }
});

it("refuses a start the person's own Action settings hold for their answer", async () => {
    const j = await createGuestJourney('full');
    try {
        await db.account.update({ where: { id: j.guest.id }, data: { settings: JSON.stringify({ t: 'plain', v: {
            actionsSettingsV1: { v: 1, actions: { [actionId]: { approvalRequiredSurfaces: ['api'] } } } } }) } });
        expect((await j.start((await j.createKey()).token)).json()).toMatchObject({ execution: { ok: false, errorCode: 'approval_required' } });
        expect(j.received).toEqual([]);
    } finally { await j.app.close(); }
});

it.each([
    { name: 'a start without its Agent', input: { agentTarget: undefined }, names: 'agentTarget' },
    // Only the person's own device can open these. The shared computer would have to look in its owner's settings.
    { name: 'a start with a Preset', input: { profileId: 'my-preset' }, names: 'profileId' },
    { name: 'a start with a Role', input: { roleId: 'my-role' }, names: 'roleId' },
])('refuses $name by its field', async ({ input, names }) => {
    const j = await createGuestJourney('full');
    try {
        const refused = await j.start((await j.createKey()).token, input);
        expect(refused.json(), refused.body).toMatchObject({ execution: { ok: false, errorCode: 'invalid_parameters', error: expect.stringContaining(names) } });
        expect(j.received).toHaveLength(0);
    } finally { await j.app.close(); }
});

it('refuses a start in an Environment on that computer by its field', async () => {
    const j = await createGuestJourney('full');
    try {
        const { installationId } = await db.machine.findUniqueOrThrow({ where: { id: j.machineId }, select: { installationId: true } });
        const refused = await j.start((await j.createKey()).token, { sessionPlacement: { kind: 'in_place', workspace: { v: 2, kind: 'managed',
            serverId: await getOrCreateServerIdentityId(), workspaceId: 'workspace', managedId: 'environment',
            controller: { machineId: j.machineId, installationId }, rootPath: '/workspace' } } });
        expect(refused.json(), refused.body).toMatchObject({ execution: { ok: false, errorCode: 'invalid_parameters', error: expect.stringContaining('sessionPlacement') } });
        expect(j.received).toEqual([]);
    } finally { await j.app.close(); }
});

it('answers a person without access as if the computer did not exist', async () => {
    const j = await createGuestJourney('full', { shared: false });
    try {
        const key = await j.createKey();
        const existing = await j.start(key.token);
        const missingId = randomUUID();
        const missing = await j.start(key.token, {}, missingId);
        expect(existing.json()).toMatchObject({ execution: { ok: false, errorCode: 'target_not_local' } });
        expect({ ...missing.json(), requestId: null }).toEqual({ ...existing.json(), requestId: null });
        expect(j.received).toEqual([]);
    } finally { await j.app.close(); }
});

it("refuses a start the person's own check must allow first", async () => {
    const j = await createGuestJourney('full');
    try {
        const automationId = randomUUID();
        await db.automation.create({ data: { id: automationId, accountId: j.guest.id, name: 'Check a start', enabled: true,
            templateVersion: 1, templateCiphertext: 'workflow', triggers: { create: { id: randomUUID(), kind: 'action', enabled: true,
                actionIdsJson: JSON.stringify([actionId]), phase: 'before', mode: 'wait', onFailure: 'refuse', definitionEnvelope: JSON.stringify({ t: 'plain', v: {
                    kind: 'action', phase: 'before', actionIds: [actionId], mode: 'wait', onFailure: 'refuse' } }) } } } });
        expect((await j.start((await j.createKey()).token)).json()).toMatchObject({ execution: { ok: false,
            failureCause: { nativeErrorReason: 'action_automation_selection_unavailable' } } });
        expect(j.received).toEqual([]);
    } finally { await j.app.close(); }
});

it("leaves a start on the person's own computer with their key", async () => {
    const j = await createGuestJourney('full');
    try {
        const ownKey = await auth.createApiToken({ accountId: j.owner.id, tokenId: randomUUID(),
            label: await preparePlainAccountApiTokenLabel(j.owner.id, 'Own key'), grant: API_TOKEN_FULL_GRANT_V1 });
        expect((await j.start(ownKey.token)).json()).toMatchObject({ execution: { ok: true } });
        expect(j.signedStart().binding).toMatchObject({ accountId: j.owner.id, credentialId: ownKey.tokenId });
        expect(j.signedStart().binding).not.toHaveProperty('startedByApiTokenId');
        expect(await db.accountSignIn.count({ where: { accountId: j.owner.id } })).toBe(0);
    } finally { await j.app.close(); }
});
