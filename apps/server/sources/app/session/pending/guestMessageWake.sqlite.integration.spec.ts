import { encodeSessionTeamCredentialSlotKeyV1 } from '@happier-dev/protocol/teams';
import { AUTHORITY_CEILING_HEADER_V1 } from '@happier-dev/protocol/actions/invocationAuthority';
import { MACHINE_PLAIN_DATA_KEY_MARKER, encodePlainMachineStoredContent } from '@happier-dev/protocol/machines/machineStoredContent';
import { buildSessionStopHoldV1, resolveSessionAutoResumeAdmissionV1, SESSION_EXPLICIT_STOP_METADATA_KEY } from '@happier-dev/protocol/sessions/metadata/sessionExplicitStopV1';
import { registerSessionListingRoutes } from '@/app/api/routes/session/registerSessionListingRoutes';
import { sessionPendingRoutes } from '@/app/api/routes/session/pendingRoutes';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { createSessionMachineAccessKeyInTx } from '@/app/accessKeys/sessionMachineAccessKeyMutations';
import { inTx } from '@/storage/inTx';
import { setEligibleMachineAccessGrantInTx } from '@/testkit/machineAccessGrant.testkit';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SESSION_INPUT_REQUEST_META_KEY, buildTrustedHostSessionInputAdmissionV1, projectSettledSessionInputMeta,
    settleSessionInputRequest } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { auth } from '@/app/auth/auth';
import { preparePlainAccountApiTokenLabel } from '@/testkit/privateLabelFixture';
import { createSessionPublisherPresence } from '@/app/presence/sessionPublisherPresence';
import { materializeNextPendingMessage } from './materializeNextPendingMessage';
import { blockPendingDelivery, resolveAcceptedPendingDelivery, settlePendingInputAdmission } from './pendingMessageService';
import { db } from '@/storage/db';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';

describe('a message from a person who may steer a stopped Session', () => {
    const homeId = 'srv_01234567890123456789012345678901';
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-guest-message-wake-', initAuth: true,
            env: { AUTH_REQUIRED_LOGIN_PROVIDERS: '', HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional', HAPPIER_SERVER_IDENTITY_ID: homeId } });
    }, 120_000);
    afterAll(async () => { await harness?.close(); });

    const account = () => db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });

    /** The owner's stopped Session on a computer, and a person they shared it with. */
    async function shared(input: Readonly<{ level?: 'edit' | 'view'; online?: boolean; running?: boolean; encryptionMode?: 'plain' | 'e2ee';
        computerOf?: 'owner' | 'somebody else'; cloud?: Readonly<{ wakes: boolean }> }> = {}) {
        const [owner, guest] = [await account(), await account()];
        const custodian = input.computerOf === 'somebody else' ? await account() : owner;
        const machine = await db.machine.create({ data: { id: randomUUID(), accountId: custodian.id, installationId: randomUUID(),
            active: input.online ?? true, lastActiveAt: new Date(),
            metadata: encodePlainMachineStoredContent({ host: 'studio', platform: 'linux', happyCliVersion: 'test', homeDir: '/home/test', happyHomeDir: '/home/test/.happier' }),
            dataEncryptionKey: new Uint8Array(Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64')),
            operationProtocolCapabilities: { sessionInputAdmission: { protocolVersions: [1, 2] } }, operationProtocolCapabilitiesRevision: 1 } });
        if (custodian !== owner) expect(await inTx(tx => setEligibleMachineAccessGrantInTx(tx, { actorAccountId: custodian.id, machineId: machine.id,
            principal: { kind: 'account', accountId: owner.id }, level: 'view' }))).toMatchObject({ kind: 'saved' });
        if (input.cloud) await db.managedMachine.create({ data: { homeId, custodianAccountId: owner.id, admittedActionRequestId: randomUUID(), admittedInput: {},
            allocation: 'bound', enrolledMachineId: machine.id, launch: { provider: { pluginId: 'fixture.compute', localId: 'vm' }, schemaVersion: 1, name: 'Studio', choices: {} },
            resource: { contributionRef: { pluginId: 'fixture.compute', localId: 'vm' }, schemaVersion: 1, value: {} }, desired: 'start',
            retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: input.cloud.wakes,
            observation: { observedAt: Date.now(), availability: 'present', power: 'running', storage: 'retained' } } });
        const session = await db.session.create({ data: { accountId: owner.id, tag: randomUUID(), metadata: '{}', encryptionMode: input.encryptionMode ?? 'plain',
            active: input.running ?? false } });
        expect(await inTx(tx => createSessionMachineAccessKeyInTx(tx, { accountId: owner.id, sessionId: session.id,
            machineId: machine.id, data: 'opaque' }))).toMatchObject({ ok: true });
        await db.session.update({ where: { id: session.id }, data: { publisherGeneration: 1n, runtimeMachineTarget: { homeId, accountId: owner.id,
            sessionId: session.id, machineId: machine.id, installationId: machine.installationId! } } });
        await db.sessionGrant.create({ data: { principalKind: 'account', sessionId: session.id, createdByAccountId: owner.id,
            accountId: guest.id, accessLevel: input.level ?? 'edit', canApprovePermissions: false } });
        const request = async (personId: string, method: 'POST' | 'PATCH' | 'GET', path: string, payload?: object, bearer?: string, headers?: Record<string, string>) => {
            let answer = { status: 0, body: '' };
            await withAuthenticatedTestApp(sessionPendingRoutes, async app => {
                const response = await app.inject({ method, url: `/v2/sessions/${session.id}/pending${path}`,
                    headers: { ...(bearer ? { authorization: `Bearer ${bearer}` } : { 'x-test-user-id': personId }), ...headers },
                    ...(payload ? { payload } : {}) });
                answer = { status: response.statusCode, body: response.body };
            }, bearer ? { authentication: 'real' } : undefined);
            return answer;
        };
        const send = async (personId: string, ask: Readonly<{ resumeWhenAvailable?: boolean }> = { resumeWhenAvailable: true }, meta?: object) => {
            const localId = randomUUID();
            const answer = await request(personId, 'POST', '', { localId, messageRole: 'user', requestedAction: { v: 1, kind: 'enqueue' }, ...ask,
                ...(input.encryptionMode === 'e2ee' ? { ciphertext: Buffer.from(localId).toString('base64') }
                    : { content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Go on' }, ...(meta ? { meta } : {}) } } }) });
            return { localId, ...answer };
        };
        const start = async () => {
            const row = await db.session.findUniqueOrThrow({ where: { id: session.id } });
            return row.pendingActivationStatus ? { status: row.pendingActivationStatus, message: row.pendingActivationRequestId } : null;
        };
        return { owner, guest, machine, session, request, send, start };
    }

    const { request } = buildTrustedHostSessionInputAdmissionV1('ui');
    const requested = { [SESSION_INPUT_REQUEST_META_KEY]: request };

    /** The Session's process on the owner's computer takes the next message and writes it into the conversation. */
    async function take(chat: Awaited<ReturnType<typeof shared>>) {
        const actor = { actorUserId: chat.owner.id, sessionId: chat.session.id };
        const binding = { accountId: chat.owner.id, sessionId: chat.session.id, machineId: chat.machine.id };
        const registered = await createSessionPublisherPresence().registerPublisher({ socket: {}, binding,
            completeActivitySnapshot: { state: 'idle', activeCount: 0 } });
        if (registered.status !== 'registered') throw new Error(registered.status);
        const publisherAuthority = { ...binding, committedFence: registered.committedFence };
        const claimed = await materializeNextPendingMessage({ ...actor, publisherAuthority, deliveryState: 'provider',
            deliveryTiming: 'after_foreground_ready', foregroundState: 'ready' });
        if (!claimed.ok || !claimed.didMaterialize) throw new Error(JSON.stringify(claimed));
        const input = { ...actor, publisherAuthority, localId: claimed.message.localId };
        const { content, inputAdmissionReceipt } = claimed.message;
        const written = content.t === 'plain' ? content.v as { meta: Record<string, unknown> } : null;
        const finalContent = written && SESSION_INPUT_REQUEST_META_KEY in written.meta ? { t: 'plain' as const, v: { ...written,
            meta: projectSettledSessionInputMeta({ meta: written.meta, request, inputAdmissionReceipt, authority: settleSessionInputRequest({
                request, currentSessionPermissionCeiling: 'yolo', inputAdmissionReceipt }) }) } } : content.t === 'encrypted' ? { t: 'encrypted' as const, c: `${content.c}-admitted` } : content;
        const settled = await settlePendingInputAdmission({ ...input, decision: { kind: 'admit', finalContent } });
        return { ...input, settled };
    }

    it('asks the owner\'s own computer for the start, for this person', async () => {
        const chat = await shared();
        const sent = await chat.send(chat.guest.id);
        expect(sent.status, sent.body).toBe(200);
        expect(await chat.start()).toEqual({ status: 'waiting', message: sent.localId });
        const row = await db.sessionPendingMessage.findUniqueOrThrow({ where: { sessionId_localId: { sessionId: chat.session.id, localId: sent.localId } } });
        expect(row.authorAccountId).toBe(chat.guest.id);
        expect(row.inputAdmissionReceipt).toMatchObject({ actorAccountId: chat.guest.id, sessionRelationship: 'sharedEditor' });
    });

    it('forecasts the wake of a colleague’s Session and withholds it after losing steer access', async () => {
        const chat = await shared();
        const guard = { v: 1, kind: 'stopped', at: 1, rule: 'idle_sessions' };
        const setRuntime = (runtime: object) => db.session.update({ where: { id: chat.session.id }, data: {
            metadataLayoutVersion: 1, metadata: JSON.stringify({ v: 1, sessionGuardStateV1: guard }),
            ownerMetadata: JSON.stringify({ t: 'plain', v: { v: 1, runtime } }),
        } });
        const read = async (version = '&peerWake=1', accountId = chat.guest.id) => {
            let session: unknown;
            await withAuthenticatedTestApp(registerSessionListingRoutes, async app => {
                const response = await app.inject({ method: 'GET',
                    url: `/v2/sessions/${chat.session.id}?accessProjectionVersion=1${version}`,
                    headers: { 'x-test-user-id': accountId, 'x-happier-account-stored-content-protocol': '4' },
                });
                expect(response.statusCode, response.body).toBe(200);
                session = response.json().session;
            });
            return session;
        };
        await setRuntime({});
        expect.soft(await read()).toMatchObject({ peerWake: { kind: 'wakes_on_send' } });
        expect(await read()).not.toHaveProperty('peerWake.payer');
        expect(await read('')).not.toHaveProperty('peerWake');
        const sent = await chat.send(chat.guest.id);
        expect(sent.status, sent.body).toBe(200);
        expect(await chat.start()).toEqual({ status: 'waiting', message: sent.localId });
        await setRuntime({ sessionExplicitStopV1: { v: 1, cause: 'explicit_stop', requestId: 'owner-stop', requestedAtMs: Date.now() } });
        expect.soft(await read()).toMatchObject({ peerWake: { kind: 'held_by_person' } });
        expect.soft(await read('&peerWake=1', chat.owner.id)).not.toHaveProperty('peerWake');
        const held = await chat.send(chat.guest.id);
        expect(held.status, held.body).toBe(200);
        expect(JSON.parse((await chat.request(chat.guest.id, 'GET', '')).body)).toMatchObject({
            pending: expect.arrayContaining([expect.objectContaining({ localId: held.localId })]),
        });
        await db.session.update({ where: { id: chat.session.id }, data: { active: true } });
        const team = await db.team.create({ data: { name: 'Private connection team' } });
        const resource = await db.teamCredentialResource.create({ data: {
            teamId: team.id, custodianAccountId: chat.owner.id, displayName: 'Private connection',
            disclosureCeiling: 'brokered_only', sessionUsePolicy: 'personal_allowed',
            sourceBindingJson: JSON.stringify({ v: 1, kind: 'provider_connection', connectionId: 'private-test-connection',
                connectionSecurityFingerprint: 'connection-security:v1:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
                credentialSlotId: 'apiKey' }),
        } });
        await db.sessionTeamCredentialBinding.create({ data: { sessionId: chat.session.id, slotKind: 'provider_model:brokered',
            slotKey: Buffer.from(encodeSessionTeamCredentialSlotKeyV1({ kind: 'provider_model' })),
            resourceId: resource.id, resourceRevision: resource.revision } });
        expect(await read()).toHaveProperty('peerWake', { kind: 'running', payer: 'team_connection' });
        await db.sessionGrant.updateMany({ where: { sessionId: chat.session.id, accountId: chat.guest.id }, data: { accessLevel: 'view' } });
        expect(await read()).not.toHaveProperty('peerWake');
    });

    it('shows a recipient a waiting wake on the Session read, then clears it without discarding the input', async () => {
        const chat = await shared();
        await db.session.update({ where: { id: chat.session.id }, data: {
            metadataLayoutVersion: 1, metadata: JSON.stringify({ v: 1 }),
            ownerMetadata: JSON.stringify({ t: 'plain', v: { v: 1 } }),
        } });
        const readSession = async () => {
            let session: unknown;
            await withAuthenticatedTestApp(registerSessionListingRoutes, async app => {
                const read = await app.inject({ method: 'GET', url: `/v2/sessions/${chat.session.id}?accessProjectionVersion=1`,
                    headers: { 'x-test-user-id': chat.guest.id, 'x-happier-account-stored-content-protocol': '4' } });
                expect(read.statusCode, read.body).toBe(200);
                session = read.json().session;
            });
            return session;
        };
        const sent = await chat.send(chat.guest.id);
        expect(sent.status, sent.body).toBe(200);
        const accepted = JSON.parse(sent.body);
        expect(accepted).toMatchObject({ didWrite: true, pending: { localId: sent.localId },
            requestedAction: { v: 1, kind: 'enqueue' } });
        expect(accepted).not.toHaveProperty('pendingActivationAuthorization');
        expect(accepted).not.toHaveProperty('managedActivationLocalId');
        const waiting = await readSession();
        expect(waiting).toMatchObject({ active: false, pendingActivationAuthorization: { status: 'waiting', requestId: sent.localId } });
        expect(waiting).not.toHaveProperty('computerMachineBinding');

        const held = await chat.request(chat.owner.id, 'PATCH', `/${sent.localId}/action`,
            { requestedAction: { v: 1, kind: 'enqueue' }, resumeWhenAvailable: false });
        expect(held.status, held.body).toBe(200);
        const stopped = await readSession();
        expect(stopped).toMatchObject({ active: false });
        expect(stopped).not.toHaveProperty('pendingActivationAuthorization');
        const backlog = await chat.request(chat.guest.id, 'GET', '');
        expect(backlog.status, backlog.body).toBe(200);
        expect(JSON.parse(backlog.body)).toMatchObject({ pending: [expect.objectContaining({ localId: sent.localId })] });
    });

    it.each([
        { given: 'their computer is off', chat: { online: false } },
        { given: 'it runs on somebody else\'s computer', chat: { computerOf: 'somebody else' } },
        { given: 'its cloud computer doesn\'t start for messages', chat: { cloud: { wakes: false } } },
        { given: 'it still runs', chat: { running: true } },
    ] as const)('keeps the message and asks for nothing while $given', async ({ chat: input }) => {
        const chat = await shared(input);
        const sent = await chat.send(chat.guest.id);
        expect(sent.status, sent.body).toBe(200);
        expect(await chat.start()).toBeNull();
    });

    it('asks a running cloud computer that starts for messages', async () => {
        const chat = await shared({ cloud: { wakes: true } });
        const sent = await chat.send(chat.guest.id);
        expect(await chat.start(), sent.body).toEqual({ status: 'waiting', message: sent.localId });
    });

    it('only asks when the sender wants it', async () => {
        const chat = await shared();
        for (const ask of [{}, { resumeWhenAvailable: false }]) expect((await chat.send(chat.guest.id, ask)).status).toBe(200);
        expect(await chat.start()).toBeNull();
    });

    it.each(['view', 'withdrawn'] as const)('takes no message or wake request with %s access', async (access) => {
        const chat = await shared({ level: access === 'view' ? 'view' : 'edit' });
        if (access === 'withdrawn') await db.sessionGrant.deleteMany({ where: { sessionId: chat.session.id, accountId: chat.guest.id } });
        expect((await chat.send(chat.guest.id)).status).toBeGreaterThanOrEqual(400);
        expect(await chat.start()).toBeNull();
    });

    it('tells the computer when its owner asks for a guest\'s message, until the guest asks again', async () => {
        const chat = await shared({ online: false });
        const { localId } = await chat.send(chat.guest.id);
        const press = (personId: string) => chat.request(personId, 'PATCH', `/${localId}/action`,
            { requestedAction: { v: 1, kind: 'enqueue' }, resumeWhenAvailable: true });
        const askedByOwner = async () => JSON.parse((await chat.request(chat.owner.id, 'GET', '')).body).pending
            .find((row: { localId: string }) => row.localId === localId).startAskedByOwner;
        expect(await askedByOwner()).toBeUndefined();
        await press(chat.owner.id);
        expect(await chat.start()).toEqual({ status: 'waiting', message: localId });
        expect(await askedByOwner()).toBe(true);
        await db.machine.updateMany({ where: { accountId: chat.owner.id }, data: { active: true, lastActiveAt: new Date() } });
        await press(chat.guest.id);
        expect(await chat.start()).toEqual({ status: 'waiting', message: localId });
        expect(await askedByOwner()).toBeUndefined();
        const exact = await chat.request(chat.owner.id, 'GET', `?activationRequestId=${localId}`);
        expect(exact.status, exact.body).toBe(200);
        expect(JSON.parse(exact.body).pending).toEqual([expect.not.objectContaining({ personMessageAt: expect.any(Number) })]);
    });

    it('lets the owner’s API token ask for a guest’s start without lifting a Stop', async () => {
        const chat = await shared({ online: false });
        const sent = await chat.send(chat.guest.id);
        expect(sent.status, sent.body).toBe(200);
        expect(await chat.start()).toBeNull();
        const pat = await auth.createApiToken({ accountId: chat.owner.id, tokenId: randomUUID(),
            label: await preparePlainAccountApiTokenLabel(chat.owner.id, 'Start guest messages') });
        const ask = () => chat.request(chat.owner.id, 'PATCH', `/${sent.localId}/action`,
            { requestedAction: { v: 1, kind: 'enqueue' }, resumeWhenAvailable: true }, pat.token);
        const exact = async () => {
            const response = await chat.request(chat.owner.id, 'GET', `?activationRequestId=${sent.localId}`);
            expect(response.status, response.body).toBe(200);
            return JSON.parse(response.body).pending[0];
        };
        const automated = await ask();
        expect(automated.status, automated.body).toBe(200);
        expect(await chat.start()).toEqual({ status: 'waiting', message: sent.localId });
        const tokenRequest = await exact();
        expect(tokenRequest).toMatchObject({ localId: sent.localId, startAskedByOwner: true });
        expect(tokenRequest).not.toHaveProperty('personMessageAt');

        const pressed = await chat.request(chat.owner.id, 'PATCH', `/${sent.localId}/action`,
            { requestedAction: { v: 1, kind: 'enqueue' }, resumeWhenAvailable: true });
        expect(pressed.status, pressed.body).toBe(200);
        const present = await exact();
        expect(present).toHaveProperty('personMessageAt', expect.any(Number));
        expect(present).not.toHaveProperty('inputAdmissionReceipt');
        const rearmed = await ask();
        expect(rearmed.status, rearmed.body).toBe(200);
        const tokenRearm = await exact();
        expect(tokenRearm).toMatchObject({ localId: sent.localId, startAskedByOwner: true });
        expect(tokenRearm).not.toHaveProperty('personMessageAt');
    });

    it('holds the owner’s queued message after Stop until the owner presses Send now', async () => {
        const chat = await shared({ running: true });
        const sent = await chat.send(chat.owner.id, { resumeWhenAvailable: false });
        expect(sent.status, sent.body).toBe(200);
        expect(await chat.start()).toBeNull();
        const queued = await db.sessionPendingMessage.findUniqueOrThrow({
            where: { sessionId_localId: { sessionId: chat.session.id, localId: sent.localId } },
            select: { createdAt: true },
        });
        const queuedAt = queued.createdAt.getTime();

        const stop = buildSessionStopHoldV1({ rawSession: chat.session, executionAuthority: 'present_user',
            stopIntent: 'explicit_stop', requestId: randomUUID(), requestedAtMs: Math.max(Date.now(), queuedAt + 1) });
        if (stop.kind !== 'hold') throw new Error('The owner’s Stop did not author a hold');
        const metadata = { [SESSION_EXPLICIT_STOP_METADATA_KEY]: stop.stop };
        // At this boundary the runner has already retired and committed the person's Stop.
        await db.session.update({ where: { id: chat.session.id }, data: { active: false, metadata: JSON.stringify(metadata) } });

        const token = await auth.createToken(chat.owner.id, undefined,
            { signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user' });
        const press = (kind: 'enqueue' | 'send_now', headers?: Record<string, string>) =>
            chat.request(chat.owner.id, 'PATCH', `/${sent.localId}/action`,
                { requestedAction: { v: 1, kind }, resumeWhenAvailable: true }, token, headers);
        const exactPending = async () => {
            const response = await chat.request(chat.owner.id, 'GET', `?activationRequestId=${sent.localId}`, undefined, token);
            expect(response.status, response.body).toBe(200);
            const { pending }: { pending: Array<{ localId: string; personMessageAt?: number; status: string }> } = JSON.parse(response.body);
            expect(pending).toMatchObject([{ localId: sent.localId, status: 'queued' }]);
            return pending[0]!;
        };
        const automatic = await press('enqueue', { [AUTHORITY_CEILING_HEADER_V1]: 'account_automation' });
        expect(automatic.status, automatic.body).toBe(200);
        const waiting = await exactPending();
        expect(waiting.personMessageAt).toBe(queuedAt);
        const stopped = await db.session.findUniqueOrThrow({ where: { id: chat.session.id } });
        expect(stopped.active).toBe(false);
        const wake = { metadata: JSON.parse(stopped.metadata!), machineAvailable: true, authorityAvailable: true };
        expect(resolveSessionAutoResumeAdmissionV1({ ...wake, personMessageAt: waiting.personMessageAt })).toBe('held_by_person');

        const pressed = await press('send_now');
        expect(pressed.status, pressed.body).toBe(200);
        expect(await chat.start()).toEqual({ status: 'waiting', message: sent.localId });
        const ready = await exactPending();
        expect(ready.personMessageAt).toBeGreaterThan(stop.stop.requestedAtMs);
        expect(resolveSessionAutoResumeAdmissionV1({ ...wake, personMessageAt: ready.personMessageAt })).toBe('eligible');
    });

    it.each(['enqueue', 'send_now'] as const)('uses the owner’s fresh %s request to lift an older Stop', async kind => {
        const chat = await shared({ computerOf: 'somebody else', encryptionMode: 'e2ee' });
        const sent = await chat.send(chat.owner.id, { resumeWhenAvailable: false });
        expect(sent.status, sent.body).toBe(200);
        const old = new Date(Date.now() - 10_000);
        await db.sessionPendingMessage.update({ where: { sessionId_localId: { sessionId: chat.session.id, localId: sent.localId } },
            data: { createdAt: old } });
        const respond = await chat.request(chat.owner.id, 'PATCH', `/${sent.localId}/action`,
            { requestedAction: { v: 1, kind }, resumeWhenAvailable: true });
        expect(respond.status, respond.body).toBe(200);
        const session = await db.session.findUniqueOrThrow({ where: { id: chat.session.id } });
        expect(session.pendingActivationRequestedAt!.getTime()).toBeGreaterThan(old.getTime());
        const exact = await chat.request(chat.owner.id, 'GET', `?activationRequestId=${sent.localId}`);
        expect(exact.status, exact.body).toBe(200);
        expect(JSON.parse(exact.body).pending).toMatchObject([{ localId: sent.localId,
            personMessageAt: session.pendingActivationRequestedAt!.getTime() }]);
    });

    it('settles only the refused activation and leaves the stopped input queued', async () => {
        const chat = await shared({ computerOf: 'somebody else', encryptionMode: 'e2ee' });
        const sent = await chat.send(chat.owner.id);
        expect(sent.status, sent.body).toBe(200);
        const waiting = await db.session.findUniqueOrThrow({ where: { id: chat.session.id } });
        expect(waiting.pendingActivationStatus).toBe('waiting');
        const requestedAt = waiting.pendingActivationRequestedAt!.getTime();
        const details = encodeURIComponent(JSON.stringify({ reason: 'ineligible', runtimeReason: 'held_by_person' }));
        const fail = (stamp: number) => chat.request(chat.owner.id, 'POST', `/activation/fail?failureDetails=${details}`,
            { requestId: sent.localId, requestedAt: stamp, failureCode: 'runtime_start_failed' });
        const stale = await fail(requestedAt - 1);
        expect(stale.status, stale.body).toBe(200);
        expect(JSON.parse(stale.body)).toEqual({ ok: true, didFail: false });
        expect(await chat.start()).toEqual({ status: 'waiting', message: sent.localId });
        const current = await fail(requestedAt);
        expect(current.status, current.body).toBe(200);
        expect(JSON.parse(current.body)).toEqual({ ok: true, didFail: true });
        expect(await chat.start()).toEqual({ status: 'failed', message: sent.localId });
        const queue = await chat.request(chat.owner.id, 'GET', '');
        expect(queue.status, queue.body).toBe(200);
        expect(JSON.parse(queue.body).pending).toMatchObject([{ localId: sent.localId,
            status: 'queued', deliveryStatus: { status: 'queued' } }]);
    });

    it('delivers a re-queued message after the refused one that was sent again', async () => {
        const chat = await shared();
        const one = await chat.send(chat.owner.id, undefined, requested);
        const first = await take(chat);
        expect(await blockPendingDelivery({ ...first, reason: 'provider_unavailable_before_acceptance' })).toMatchObject({ ok: true });
        expect((await chat.request(chat.owner.id, 'POST', `/${one.localId}/discard`, { reason: 'resume_failed' })).status).toBe(200);
        const two = await chat.send(chat.owner.id, undefined, requested);
        const second = await take(chat);
        expect(second.localId).toBe(two.localId);
        expect(await blockPendingDelivery({ ...second, reason: 'provider_unavailable_before_acceptance' })).toMatchObject({ ok: true });
        await db.session.update({ where: { id: chat.session.id }, data: { active: false } });
        expect((await chat.request(chat.owner.id, 'POST', `/${one.localId}/restore`, {})).status).toBe(200);
        for (const refused of [true, false]) {
            const pressed = await chat.request(chat.owner.id, 'PATCH', `/${two.localId}/action`,
                { requestedAction: { v: 1, kind: 'send_now' }, resumeWhenAvailable: true });
            expect(pressed.status, pressed.body).toBe(200);
            const again = await take(chat);
            expect(again.localId).toBe(two.localId);
            if (refused) expect(await blockPendingDelivery({ ...again, reason: 'provider_rejected_before_acceptance' })).toMatchObject({ ok: true });
            else expect(await resolveAcceptedPendingDelivery(again)).toMatchObject({ ok: true, didResolve: true, pendingCount: 1, pendingBlockedCount: 0 });
        }
        expect(await take(chat)).toMatchObject({ localId: one.localId, settled: { ok: true, result: { status: 'alreadyAccepted' } } });
    });

    it('delivers a guest\'s refused message once when the owner sends it again, and then the next one', async () => {
        const chat = await shared();
        const [refused, next] = [await chat.send(chat.guest.id, undefined, requested), await chat.send(chat.guest.id, undefined, requested)];
        const first = await take(chat);
        expect(first).toMatchObject({ localId: refused.localId, settled: { ok: true, result: { status: 'accepted' } } });
        expect(await blockPendingDelivery({ ...first, reason: 'provider_rejected_before_acceptance' })).toMatchObject({ ok: true });
        await db.session.update({ where: { id: chat.session.id }, data: { active: false } });

        const pressed = await chat.request(chat.owner.id, 'PATCH', `/${refused.localId}/action`,
            { requestedAction: { v: 1, kind: 'send_now' }, resumeWhenAvailable: true });
        expect(pressed.status, pressed.body).toBe(200);
        const again = await take(chat);
        expect(again).toMatchObject({ localId: refused.localId, settled: { ok: true, result: { status: 'alreadyAccepted' } } });
        expect(await resolveAcceptedPendingDelivery(again)).toMatchObject({ ok: true, didResolve: true });
        expect(await take(chat)).toMatchObject({ localId: next.localId, settled: { ok: true, result: { status: 'accepted' } } });
        expect(await db.sessionMessage.findMany({ where: { sessionId: chat.session.id }, orderBy: { seq: 'asc' }, select: { localId: true, authorAccountId: true } }))
            .toEqual([refused, next].map(({ localId }) => ({ localId, authorAccountId: chat.guest.id })));
    });

    it.each([['guest', 'plain'], ['guest', 'e2ee'], ['owner', 'plain'], ['owner', 'e2ee']] as const)(
        'sends messages as new in their old order, before the ones behind them (%s, %s)', async (writer, encryptionMode) => {
            const chat = await shared({ encryptionMode });
            const send = () => chat.send(chat[writer].id, undefined, requested);
            const [first, second, third] = [await send(), await send(), await send()];
            const uncertain = { actorUserId: chat.owner.id, sessionId: chat.session.id, reason: 'delivery_outcome_uncertain' as const };
            const before = await take(chat);
            expect(before).toMatchObject({ localId: first.localId, settled: { ok: true, result: { status: 'accepted' } } });
            for (const { localId } of [first, second]) {
                expect(await blockPendingDelivery({ ...uncertain, localId })).toMatchObject({ ok: true });
            }

            const copies = new Map<string, string>();
            for (const { localId } of [second, first]) {
                const pressed = await chat.request(chat.owner.id, 'POST', `/${localId}/delivery/send-as-new`, {});
                expect(pressed.status, pressed.body).toBe(200);
                copies.set(localId, JSON.parse(pressed.body).newLocalId);
            }
            const expected = [copies.get(first.localId), copies.get(second.localId), third.localId];
            for (const localId of expected) {
                const taken = await take(chat);
                expect(taken).toMatchObject({ localId, settled: { ok: true, result: { status: 'accepted' } } });
                expect(await resolveAcceptedPendingDelivery(taken)).toMatchObject({ ok: true, didResolve: true });
            }
            expect(await db.sessionPendingMessage.count({ where: { sessionId: chat.session.id, status: 'queued' } })).toBe(0);
            expect(await db.sessionMessage.findMany({ where: { sessionId: chat.session.id }, orderBy: { seq: 'asc' }, select: { localId: true, authorAccountId: true } }))
                .toEqual([first.localId, ...expected].map(localId => ({ localId, authorAccountId: chat[writer].id })));
        });

    it('starts nothing for somebody else\'s message, and leaves a start that is on its way', async () => {
        const chat = await shared();
        const waits = await chat.send(chat.owner.id, { resumeWhenAvailable: false });
        const pressed = await chat.request(chat.guest.id, 'PATCH', `/${waits.localId}/action`,
            { requestedAction: { v: 1, kind: 'enqueue' }, resumeWhenAvailable: true });
        expect(await chat.start(), pressed.body).toBeNull();
        const owners = await chat.send(chat.owner.id);
        expect((await chat.send(chat.guest.id)).status).toBe(200);
        expect(await chat.start()).toEqual({ status: 'waiting', message: owners.localId });
    });
});
