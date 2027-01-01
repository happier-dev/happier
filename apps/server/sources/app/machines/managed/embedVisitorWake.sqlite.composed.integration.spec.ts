import Fastify from 'fastify';
import { serializerCompiler, validatorCompiler, type ZodTypeProvider } from 'fastify-type-provider-zod';
import { randomUUID } from 'node:crypto';
import { Server } from 'socket.io';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { ACCOUNT_API_TOKEN_CHILDREN_CREATE_HTTP_PATH_V1, ACCOUNT_API_TOKENS_UPDATE_HTTP_PATH_V1 } from '@happier-dev/protocol/auth/accountApiTokens';
import { API_TOKEN_FULL_GRANT_V1, ApiTokenGrantV1Schema } from '@happier-dev/protocol/auth/apiTokenGrant';
import type { EmbedConfigV1 } from '@happier-dev/protocol/embed';
import { MACHINE_PLAIN_DATA_KEY_MARKER, decodeBase64, encodePlainMachineStoredContent } from '@happier-dev/protocol';

import { registerAccountApiTokenManagementRoutes } from '@/app/api/routes/auth/registerAccountApiTokenManagementRoutes';
import { sessionPendingRoutes } from '@/app/api/routes/session/pendingRoutes';
import { enableAuthentication } from '@/app/api/utils/enableAuthentication';
import { auth } from '@/app/auth/auth';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { projectSessionInputAdmissionReceipt } from '@/app/session/messages/sessionInputAdmission';
import { markPendingActivationAuthorizationFailedInTx, readPendingActivationTargetInTx } from '@/app/session/pending/pendingActivationAuthorization';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createPresentUserSessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication.testkit';
import { loadSessionViewerProjection } from '@/app/session/personal/projection';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { plainPrivateLabel, preparePlainAccountApiTokenLabel } from '@/testkit/privateLabelFixture';
import { admitManagedWakeOriginInTx, prepareManagedFiniteActionWake, readHomeStartWakeTargetsInTx, readPendingManagedWakeTargetInTx } from './managedWake';
import { storeOpaquePresetLaunch } from './managedRows';

const HEADERS = { 'x-happier-account-stored-content-protocol': '2' };

describe('an Embed\'s visitor and a stopped cloud computer', () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-embed-wake-', initAuth: true, initEncrypt: true,
            env: { AUTH_REQUIRED_LOGIN_PROVIDERS: '', HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional' } });
    }, 120_000);
    afterAll(async () => { await harness?.close(); });

    /** A chat on the owner's stopped computer, with an Embed whose page may open it. */
    async function open(input: Readonly<{ mayStart?: boolean; wakeOnAcceptedMessage?: boolean; homeRun?: boolean; someoneElses?: boolean }> = {}) {
        const homeId = await getOrCreateServerIdentityId();
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const machine = (active: boolean) => db.machine.create({ data: { id: randomUUID(), accountId: owner.id, installationId: randomUUID(), active,
            installationMlDsa65PublicKey: new Uint8Array(32).fill(7), metadata: encodePlainMachineStoredContent({ host: 'studio', platform: 'linux',
                happyCliVersion: 'test', homeDir: '/home/wake', happyHomeDir: '/home/wake/.happier' }),
            dataEncryptionKey: new Uint8Array(decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64')), operationProtocolCapabilitiesRevision: 1,
            operationProtocolCapabilities: { sessionInputAdmission: { protocolVersions: [1, 2] }, externalActionExecutionAuthorization: { protocolVersions: [1] } } } });
        const guest = await machine(false);
        const controller = input.homeRun ? null : await machine(true);
        const launch = { provider: { pluginId: 'fixture.compute', localId: 'vm' }, schemaVersion: 1, name: 'Studio', choices: {} };
        const preset = { contentEncryptionMode: 'plain' as const, content: { t: 'plain' as const, v: { v: 1 as const, name: 'Studio', launch } }, recipients: [] };
        const presetId = randomUUID();
        if (input.homeRun && !input.someoneElses) await db.managedMachinePreset.create({ data: { id: presetId, homeId, custodianAccountId: owner.id, name: '',
            launch: storeOpaquePresetLaunch(preset) as never } });
        const custodian = input.someoneElses ? await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } }) : owner;
        // Somebody else's computer for this person comes from a Preset of a Team both are in.
        if (input.someoneElses) {
            const team = await db.team.create({ data: { name: 'Studio' } });
            await db.teamMembership.createMany({ data: [{ teamId: team.id, accountId: custodian.id, role: 'owner' }, { teamId: team.id, accountId: owner.id, role: 'member' }] });
            await db.managedMachinePreset.create({ data: { id: presetId, homeId, teamId: team.id, name: 'Studio',
                launch: input.homeRun ? storeOpaquePresetLaunch(preset) as never : launch, teamAcquireDelegated: true } });
        }
        const row = await db.managedMachine.create({ data: { homeId, custodianAccountId: custodian.id,
            ...(input.someoneElses && !input.homeRun ? { presetId } : {}),
            controllerMachineId: controller?.id ?? null, controllerInstallationId: controller?.installationId ?? null,
            ...(input.homeRun ? { presetId, presetRevision: 0, bootstrapCredentialRef: { kind: 'shared_resource', resourceId: randomUUID(), resourceRevision: 1 } } : {}),
            admittedActionRequestId: randomUUID(), admittedInput: { enrollmentAccountId: owner.id }, allocation: 'bound', creationState: 'active',
            launch: (input.homeRun ? storeOpaquePresetLaunch(preset) : launch) as never,
            resource: { contributionRef: launch.provider, schemaVersion: 1, value: {} }, enrolledMachineId: guest.id, desired: 'stop',
            retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: input.wakeOnAcceptedMessage ?? true,
            observation: { observedAt: 1, availability: 'present', power: 'stopped', storage: 'retained' } } });
        const session = await db.session.create({ data: { accountId: owner.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain',
            currentStorageState: 'hosted', active: false } });
        await db.session.update({ where: { id: session.id }, data: { runtimeMachineTarget: { homeId, accountId: owner.id, sessionId: session.id,
            machineId: guest.id, installationId: guest.installationId! } } });
        await db.accessKey.create({ data: { accountId: owner.id, machineId: guest.id, sessionId: session.id, data: 'opaque' } });
        const home = Fastify({ logger: false }).withTypeProvider<ZodTypeProvider>();
        home.setValidatorCompiler(validatorCompiler);
        home.setSerializerCompiler(serializerCompiler);
        enableAuthentication(home);
        registerAccountApiTokenManagementRoutes(home);
        sessionPendingRoutes(home);
        const embedConfig: EmbedConfigV1 = { v: 1, ui: { attachments: true }, newChat: null, organization: { folderId: null, tagIds: [] }, style: null,
            ...(input.mayStart === undefined ? {} : { visitorsMayStartComputer: input.mayStart }) };
        const parent = await auth.createApiToken({ accountId: owner.id, tokenId: randomUUID(), embedConfig,
            label: await preparePlainAccountApiTokenLabel(owner.id, 'Embed'), grant: ApiTokenGrantV1Schema.parse({ ...API_TOKEN_FULL_GRANT_V1,
                actions: { families: [], ids: ['session.open', 'session.message.send', 'session.transcript.get'] }, targets: { sessions: [session.id], machines: [] } }) });
        const child = await home.inject({ method: 'POST', url: ACCOUNT_API_TOKEN_CHILDREN_CREATE_HTTP_PATH_V1, headers: { authorization: `Bearer ${parent.token}` },
            payload: { tokenId: randomUUID(), label: plainPrivateLabel('Visitor'), expiresAt: new Date(Date.now() + 600_000).toISOString(), grant: parent.grant } });
        expect(child.statusCode, child.body).toBe(200);
        const visitor: string = child.json().token;
        const person = await auth.createToken(owner.id, undefined, { signIn: { replaces: { tokenEpoch: 0 } }, kind: 'account', authority: 'present_user' });
        const send = async (credential: string, resumeWhenAvailable = true) => {
            const localId = randomUUID();
            const response = await home.inject({ method: 'POST', url: `/v2/sessions/${session.id}/pending`, headers: { ...HEADERS, authorization: `Bearer ${credential}` },
                payload: { localId, messageRole: 'user', requestedAction: { v: 1, kind: 'send_now' }, resumeWhenAvailable,
                    content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Hello?' } } } } });
            expect(response.statusCode, response.body).toBe(200);
            return localId;
        };
        /** Why their message waits, as this reader is told. */
        const holdFor = async (credential: string) => {
            const response = await home.inject({ method: 'GET', url: `/v2/sessions/${session.id}/pending`, headers: { ...HEADERS, authorization: `Bearer ${credential}` } });
            expect(response.statusCode, response.body).toBe(200);
            expect(response.json().pending).toHaveLength(1);
            return response.json().pending[0].activationHoldReason as string | undefined;
        };
        /** What the installed controller is told: it starts the computer by itself, or asks the owner. */
        const startsByItself = () => inTx(async tx => {
            const target = await readPendingManagedWakeTargetInTx(tx, session.id);
            if (!target) return 'nothing waits' as const;
            return (await admitManagedWakeOriginInTx(tx, { row: await tx.managedMachine.findUniqueOrThrow({ where: { id: row.id } }), target })).acceptedWork;
        });
        const startedByHome = async () => (await inTx(tx => readHomeStartWakeTargetsInTx(tx, { homeId, machineIds: [guest.id] }))).length > 0;
        /** Whether the owner's Session list, Inbox and badge say that this chat needs them. */
        const needsOwner = async () => (await loadSessionViewerProjection({ accountId: owner.id, sessionId: session.id,
            authentication: createPresentUserSessionAccessAuthentication() }))?.attention.reasons.includes('pending_blocked') === true;
        /** "Send when online" in the chat, "Retry" in the Inbox. */
        const press = async (credential: string, localId: string, body: object = { resumeWhenAvailable: true }) => {
            const response = await home.inject({ method: 'PATCH', url: `/v2/sessions/${session.id}/pending/${localId}/action`,
                headers: { ...HEADERS, authorization: `Bearer ${credential}` }, payload: { requestedAction: { v: 1, kind: 'send_now' }, ...body } });
            expect(response.statusCode, response.body).toBe(200);
        };
        /** The computer came on: its daemon is still offered the waiting start, so nobody has to press in this chat. */
        const goesOutOnceOn = async () => (await inTx(tx => readPendingActivationTargetInTx(tx, session.id)))?.machinePublication?.target.machineId === guest.id;
        const request = async (actionId: 'session.open' | 'session.message.send') => {
            const principal = await auth.verifyPat(visitor);
            if (!principal.ok) throw new Error('The visitor\'s token is not current');
            const actionOrigin = await auth.mintExternalActionExecutionAuthorization({ accountId: owner.id, principalId: principal.principalId,
                credentialId: principal.credentialId, grant: principal.grant, serverIdentityId: homeId, machineId: guest.id, actionId, requestId: randomUUID(),
                requestEnvelopeDigest: 'e'.repeat(43), machineRuntimeDemand: 'required', target: { kind: 'session', sessionId: session.id } },
                { resolveCurrentSessionMachine: async () => guest.id });
            const forwardRpc = vi.fn(async () => ({ ok: true as const, result: { ok: true, result: { kind: 'accepted', managedId: row.id, intentRevision: 1,
                operation: { operationId: 'native-policy' } } } }));
            const prepared = await prepareManagedFiniteActionWake({ io: new Server(), signal: new AbortController().signal, actionOrigin, forwardRpc: forwardRpc as never });
            return { prepared, asked: forwardRpc.mock.calls.length };
        };
        return { owner, session, row, guest, home, parent, visitor, person, send, holdFor, startsByItself, startedByHome, needsOwner, press, goesOutOnceOn, request };
    }

    it.each([
        { given: 'an Embed from before the choice', embed: {}, starts: false },
        { given: 'an Embed with the choice off', embed: { mayStart: false }, starts: false },
        { given: 'an Embed with the choice on', embed: { mayStart: true }, starts: true },
        { given: 'a computer with waking off', embed: { mayStart: true, wakeOnAcceptedMessage: false }, starts: false },
    ])('starts the computer for a visitor\'s message only as the owner allowed: $given', async ({ embed, starts }) => {
        const chat = await open(embed);
        const localId = await chat.send(chat.visitor);
        // With waking off no computer asks the owner either, so the chat itself says that it needs them.
        const asks = !('wakeOnAcceptedMessage' in embed);
        expect(await chat.startsByItself()).toBe(starts);
        expect(await chat.needsOwner()).toBe(!asks);
        // The visitor hears that nobody can answer, never why. The owner sees what they saw before.
        expect(await chat.holdFor(chat.visitor)).toBe(starts ? undefined : 'waits_for_person');
        expect(await chat.holdFor(chat.person)).toBeUndefined();
        const stored = await db.sessionPendingMessage.findUniqueOrThrow({ where: { sessionId_localId: { sessionId: chat.session.id, localId } } });
        for (const reader of [undefined, { nativeAdmission: true as const }]) expect(projectSessionInputAdmissionReceipt(stored.inputAdmissionReceipt, reader)
            .inputAdmissionReceipt).toEqual(expect.not.objectContaining({ embedVisitorMayStartComputer: expect.anything() }));
        await chat.home.close();
    });

    it('starts nothing when a visitor or a limited token asks for the owner\'s waiting message', async () => {
        const chat = await open({ mayStart: true });
        const localId = await chat.send(chat.person, false);
        const limited = await auth.createApiToken({ accountId: chat.owner.id, tokenId: randomUUID(),
            grant: { ...chat.parent.grant, permissionModes: ['default'] }, label: await preparePlainAccountApiTokenLabel(chat.owner.id, 'Limited script') });
        for (const credential of [chat.visitor, limited.token]) {
            await chat.press(credential, localId);
            // Another action rewrites the message first; that asks for no start either.
            await chat.press(credential, localId, { requestedAction: { v: 1, kind: 'enqueue' }, resumeWhenAvailable: true });
            await chat.press(credential, localId, { requestedAction: { v: 1, kind: 'send_now' }, resumeWhenAvailable: true });
            expect.soft(await chat.startsByItself()).toBe('nothing waits');
        }
        await chat.press(chat.person, localId);
        expect(await chat.startsByItself()).toBe(true);
        await chat.home.close();
    });

    it('starts an idle chat when a token limited only to Sessions and Actions asks for its own waiting message', async () => {
        const chat = await open({ mayStart: true });
        const localId = await chat.send(chat.parent.token, false);
        expect(await chat.startsByItself()).toBe('nothing waits');
        await chat.press(chat.parent.token, localId);
        expect(await chat.startsByItself()).toBe(true);
        await chat.home.close();
    });

    it('leaves the owner\'s own message as it was', async () => {
        const chat = await open({ mayStart: false });
        await chat.send(chat.person);
        expect(await chat.startsByItself()).toBe(true);
        await chat.home.close();
    });

    it.each([{ mayStart: undefined, starts: false }, { mayStart: true, starts: true }])('holds for a computer the Home runs itself ($mayStart)', async ({ mayStart, starts }) => {
        const chat = await open({ homeRun: true, ...(mayStart === undefined ? {} : { mayStart }) });
        await chat.send(chat.visitor);
        expect(await chat.startedByHome()).toBe(starts);
        expect(await chat.holdFor(chat.visitor)).toBe(starts ? undefined : 'waits_for_person');
        // The chat says so to its owner too and offers them the start.
        expect(await chat.holdFor(chat.person)).toBe(starts ? undefined : 'resume_not_requested');
        expect(await chat.needsOwner()).toBe(!starts);
        expect(await chat.goesOutOnceOn()).toBe(true);
        await chat.home.close();
    });

    it('starts a computer the Home runs for a visitor\'s message once its owner presses, and only its owner', async () => {
        const chat = await open({ homeRun: true });
        const localId = await chat.send(chat.visitor);
        const guest = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        await db.sessionGrant.create({ data: { principalKind: 'account', sessionId: chat.session.id, createdByAccountId: chat.owner.id,
            accountId: guest.id, accessLevel: 'edit' } });
        const guestToken = await auth.createToken(guest.id, undefined, { signIn: { replaces: { tokenEpoch: 0 } }, kind: 'account', authority: 'present_user' });
        for (const other of [chat.visitor, guestToken]) {
            await chat.press(other, localId);
            expect(await chat.startedByHome()).toBe(false);
            expect(await chat.needsOwner()).toBe(true);
        }
        // "Send now" asks for the start as well as "Send when online" does.
        await chat.press(chat.person, localId, {});
        expect(await chat.startedByHome()).toBe(true);
        expect(await chat.needsOwner()).toBe(false);
        expect(await chat.holdFor(chat.visitor)).toBeUndefined();
        await chat.home.close();
    });

    it('starts nobody else\'s computer for a visitor, only for the person the Embed belongs to', async () => {
        const chat = await open({ homeRun: true, mayStart: true, someoneElses: true });
        const localId = await chat.send(chat.visitor);
        expect(await chat.startedByHome()).toBe(false);
        expect(await chat.holdFor(chat.visitor)).toBe('waits_for_person');
        expect(await chat.request('session.message.send')).toEqual({ prepared: { kind: 'unavailable', reason: 'waits_for_person' }, asked: 0 });
        expect(await chat.needsOwner()).toBe(true);
        // Their own message starts this computer today, so their press does too.
        await chat.press(chat.person, localId);
        expect(await chat.startedByHome()).toBe(true);
        await chat.home.close();
    });

    it('doesn\'t take a continuation after a usage limit for its owner\'s press', async () => {
        const chat = await open({ homeRun: true });
        const localId = await chat.send(chat.visitor);
        // The message came while the Session still ran, so it holds no start of its own.
        await db.session.update({ where: { id: chat.session.id }, data: { pendingActivationStatus: null, pendingActivationRequestId: null,
            pendingActivationRequestedAt: null, pendingActivationFailureCode: null } });
        const response = await chat.home.inject({ method: 'POST', url: `/v2/sessions/${chat.session.id}/pending`,
            headers: { ...HEADERS, authorization: `Bearer ${chat.person}` }, payload: { localId: `connected-service-continuation:${randomUUID()}`,
                messageRole: 'user', deliveryMode: 'queued_user_input_only', requestedAction: { v: 1, kind: 'send_now' },
                content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'continue' } } } } });
        expect(response.json(), response.body).toMatchObject({ suppressed: true });
        expect((await db.session.findUniqueOrThrow({ where: { id: chat.session.id } })).pendingActivationRequestId).toBe(localId);
        expect(await chat.startedByHome()).toBe(false);
        expect(await chat.needsOwner()).toBe(true);
        await chat.home.close();
    });

    it('keeps the start of the owner\'s message when a visitor writes after it', async () => {
        const chat = await open({ homeRun: true });
        const localId = await chat.send(chat.person);
        await chat.send(chat.visitor);
        expect((await db.session.findUniqueOrThrow({ where: { id: chat.session.id } })).pendingActivationRequestId).toBe(localId);
        expect(await chat.startedByHome()).toBe(true);
        expect(await chat.needsOwner()).toBe(false);
        await chat.home.close();
    });

    it('starts a computer the Home runs for its owner\'s message', async () => {
        const chat = await open({ homeRun: true });
        await chat.send(chat.person);
        expect(await chat.startedByHome()).toBe(true);
        await chat.home.close();
    });

    it('answers a visitor\'s request at once instead of keeping it open for the owner', async () => {
        const off = await open();
        for (const actionId of ['session.open', 'session.message.send'] as const) {
            expect(await off.request(actionId)).toEqual({ prepared: { kind: 'unavailable', reason: 'waits_for_person' }, asked: 0 });
        }
        const on = await open({ mayStart: true });
        expect(await on.request('session.open')).toEqual({ prepared: { kind: 'unavailable', reason: 'waits_for_person' }, asked: 0 });
        expect(await on.request('session.message.send')).toMatchObject({ prepared: { kind: 'ready' }, asked: 1 });
        const homeRun = await open({ homeRun: true });
        for (const actionId of ['session.open', 'session.message.send'] as const) {
            expect(await homeRun.request(actionId)).toEqual({ prepared: { kind: 'unavailable', reason: 'waits_for_person' }, asked: 0 });
        }
        expect((await db.managedMachine.findUniqueOrThrow({ where: { id: homeRun.row.id } })).desired).toBe('stop');
        for (const chat of [off, on, homeRun]) await chat.home.close();
    });

    it('tells the visitor nothing while an awake computer is only slow, and tells them once a start failed', async () => {
        const chat = await open();
        await db.managedMachine.update({ where: { id: chat.row.id }, data: { observation: { observedAt: 2, availability: 'present', power: 'running', storage: 'retained' } } });
        const localId = await chat.send(chat.visitor);
        expect(await chat.holdFor(chat.visitor)).toBeUndefined();
        const { pendingActivationRequestedAt } = await db.session.findUniqueOrThrow({ where: { id: chat.session.id } });
        expect(await inTx(tx => markPendingActivationAuthorizationFailedInTx({ tx, sessionId: chat.session.id, requestId: localId,
            requestedAt: pendingActivationRequestedAt!, failureCode: 'runtime_start_failed' }))).toBe(true);
        expect(await chat.holdFor(chat.visitor)).toBe('waits_for_person');
        await chat.home.close();
    });

    it('tells the visitor that nobody can answer while the owner\'s own computer is off, and nothing more once it is on', async () => {
        const chat = await open();
        // The person's own computer: no cloud computer behind it that a message could start.
        await db.managedMachine.delete({ where: { id: chat.row.id } });
        await chat.send(chat.visitor);
        expect(await chat.holdFor(chat.visitor)).toBe('waits_for_person');
        expect(await chat.holdFor(chat.person)).toBeUndefined();
        // It came on, so the start that waits is on its way.
        await db.machine.update({ where: { id: chat.guest.id }, data: { active: true, lastActiveAt: new Date() } });
        expect(await chat.goesOutOnceOn()).toBe(true);
        expect(await chat.holdFor(chat.visitor)).toBeUndefined();
        await chat.home.close();
    });

    it('takes the choice from the Embed\'s own key only', async () => {
        const chat = await open();
        const embedConfig = { v: 1, ui: { attachments: true }, newChat: null, organization: { folderId: null, tagIds: [] }, style: null, visitorsMayStartComputer: true };
        const childId = (await auth.verifyPat(chat.visitor) as { credentialId: string }).credentialId;
        for (const tokenId of [chat.parent.tokenId, childId]) {
            const changed = await chat.home.inject({ method: 'POST', url: ACCOUNT_API_TOKENS_UPDATE_HTTP_PATH_V1,
                headers: { ...HEADERS, authorization: `Bearer ${chat.visitor}` }, payload: { tokenId, embedConfig } });
            expect([401, 403]).toContain(changed.statusCode);
        }
        const claimed = await chat.home.inject({ method: 'POST', url: ACCOUNT_API_TOKEN_CHILDREN_CREATE_HTTP_PATH_V1, headers: { authorization: `Bearer ${chat.parent.token}` },
            payload: { tokenId: randomUUID(), label: plainPrivateLabel('Visitor'), expiresAt: new Date(Date.now() + 600_000).toISOString(), grant: chat.parent.grant, embedConfig } });
        expect(claimed.statusCode).toBe(400);
        await chat.send(chat.visitor);
        expect(await chat.startsByItself()).toBe(false);
        const allowed = await chat.home.inject({ method: 'POST', url: ACCOUNT_API_TOKENS_UPDATE_HTTP_PATH_V1,
            headers: { ...HEADERS, authorization: `Bearer ${chat.person}` }, payload: { tokenId: chat.parent.tokenId, embedConfig } });
        expect(allowed.statusCode, allowed.body).toBe(200);
        // The choice counts for the next message. The one that already waits keeps the answer it was taken with.
        expect(await chat.startsByItself()).toBe(false);
        await db.sessionPendingMessage.deleteMany({ where: { sessionId: chat.session.id } });
        await chat.send(chat.visitor);
        expect(await chat.startsByItself()).toBe(true);
        await chat.home.close();
    });
});
