import { randomUUID } from 'node:crypto';
import { decodeBase64 } from 'privacy-kit';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { deriveSessionInputActionRequestAttributionV1, readAccountChangeRefusalV1, type ActionRequestAttributionV1 } from '@happier-dev/protocol/actions/actionRequestAttributionV1';
import { deriveSessionFollowInputLocalIdV1, SessionFollowInputV1Schema } from '@happier-dev/protocol/sessions/follow/sessionFollowInputV1';
import { encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';

import { auth } from '@/app/auth/auth';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { registerAccountEncryptionRoutes } from '@/app/api/routes/account/registerAccountEncryptionRoutes';
import { sessionPendingRoutes } from '@/app/api/routes/session/pendingRoutes';
import { registerSessionFollowRoutes } from '@/app/api/routes/session/registerSessionFollowRoutes';
import { registerSessionFollowSourceRoutes } from '@/app/api/routes/session/registerSessionFollowSourceRoutes';
import { registerSessionListingRoutes } from '@/app/api/routes/session/registerSessionListingRoutes';
import { registerSessionManagerRoutes } from '@/app/api/routes/session/registerSessionManagerRoutes';
import { registerSessionMessageRoutes } from '@/app/api/routes/session/registerSessionMessageRoutes';
import { registerSessionCreateOrLoadRoute } from '@/app/api/routes/session/registerSessionCreateOrLoadRoute';
import { createPresentUserSessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication.testkit';
import { projectSessionInputAdmissionReceipt } from '@/app/session/messages/sessionInputAdmission';
import { observePendingSessionFollowForDestinationInTx } from '@/app/session/follow/sessionFollowEdgeService';
import { enqueuePendingMessage } from '@/app/session/pending/pendingMessageService';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';

const homeId = 'srv_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const origin = 'http://follow-requester.test';

describe('who a wake from a follow counts for', () => {
    let harness: LightSqliteHarness;
    const cleanups: (() => void | Promise<void>)[] = [];
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-follow-requester-', initAuth: true, initEncrypt: true, env: {
            HAPPIER_FEATURE_SESSIONS_FOLLOWING__ENABLED: 'true', HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
            HAPPIER_FEATURE_SESSIONS_CONVERSATIONS__ENABLED: 'true', HAPPIER_SERVER_IDENTITY_ID: homeId } });
    }, 180_000);
    afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });
    afterAll(async () => { await harness?.close(); });

    /** An owner's shared Session can follow a check. The owner's computer answers the Run read; the rest is real. */
    async function fixture() {
        const account = () => db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const [owner, contributor] = [await account(), await account()];
        const installationId = randomUUID();
        const machine = await db.machine.create({ data: { id: randomUUID(), accountId: owner.id, installationId,
            metadata: encodePlainMachineStoredContent({ host: 'host', platform: 'linux', happyCliVersion: 'test',
                homeDir: '/home/test', happyHomeDir: '/home/test/.happier' }), dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER),
            operationProtocolCapabilities: { sessionInputAdmission: { protocolVersions: [1] } }, operationProtocolCapabilitiesRevision: 1 } });
        const session = async () => {
            const row = await db.session.create({ data: { accountId: owner.id, tag: randomUUID(), encryptionMode: 'plain',
                metadata: JSON.stringify({ path: '/work', host: 'host', machineId: machine.id }) } });
            await db.session.update({ where: { id: row.id }, data: { runtimeMachineTarget: { homeId, accountId: owner.id,
                sessionId: row.id, machineId: machine.id, installationId } } });
            await db.accessKey.create({ data: { accountId: owner.id, sessionId: row.id, machineId: machine.id, data: 'opaque' } });
            await db.sessionGrant.create({ data: { principalKind: 'account', sessionId: row.id, createdByAccountId: owner.id,
                accountId: contributor.id, accessLevel: 'edit' } });
            return row;
        };
        const [parent, destination, topLead] = [await session(), await session(), await session()];
        const run = { terminalEventId: null as string | null };
        const app = createAuthenticatedTestApp({ authentication: 'real' });
        app.decorate('forwardRpcForUser', async () => ({ ok: true, result: { sessionId: parent.id, runId: 'check',
            status: run.terminalEventId ? 'succeeded' : 'running', terminalEventId: run.terminalEventId } }));
        for (const register of [registerSessionFollowSourceRoutes, registerSessionFollowRoutes, registerSessionListingRoutes,
            registerSessionMessageRoutes, registerSessionManagerRoutes, registerSessionCreateOrLoadRoute,
            registerAccountEncryptionRoutes, sessionPendingRoutes]) register(app);
        await app.ready();
        cleanups.push(() => app.close());
        const { installAxiosFastifyAdapter } = await vi.importActual<{
            installAxiosFastifyAdapter(input: { app: typeof app; origin: string }): () => void;
        }>('../../../../../cli/src/testkit/http/axiosAdapter');
        cleanups.push(installAxiosFastifyAdapter({ app, origin }));
        const token = (accountId: string) => auth.createToken(accountId, undefined, { signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user' });
        const ownerToken = await token(owner.id);
        const source = { kind: 'execution_run' as const, sessionId: parent.id, runId: 'check' };
        /** The person sets the follow in their own App. */
        const follow = async (accountId: string) => {
            const response = await app.inject({ method: 'PUT',
                url: `/v2/sessions/${destination.id}/follows/sources?sourceRef=${encodeURIComponent(JSON.stringify(source))}`,
                headers: { authorization: `Bearer ${await token(accountId)}` }, payload: { policy: { preset: 'important' } } });
            expect(response.statusCode, response.body).toBe(200);
        };
        /** The one queued wake, as the woken turn sees it, and what that turn may ask for. */
        const wokenTurn = async (sessionId = destination.id) => {
            const [input, ...others] = await db.sessionPendingMessage.findMany({ where: { sessionId } });
            expect(others).toEqual([]);
            const attribution = deriveSessionInputActionRequestAttributionV1({ requestRef: input!.localId, inputAdmissionReceipt: null,
                persona: { serverId: homeId, sessionId }, messageRole: input!.messageRole,
                // What Home gives the receiving Session out of the stored row.
                ...projectSessionInputAdmissionReceipt(input!.inputAdmissionReceipt, { nativeAdmission: true }), origin: null });
            const { readClientActionRequesterRefusal } = await vi.importActual<{ readClientActionRequesterRefusal(context: object): unknown }>(
                '../../../../../cli/src/session/actions/actionPrincipalAccount');
            const context = { actionCaller: { kind: 'session' as const, sessionId }, runtimeAccountId: owner.id,
                actionRequestAttributionV1: attribution };
            return { attribution, appAction: readClientActionRequesterRefusal(context), accountChange: readAccountChangeRefusalV1(context) };
        };
        /** The check finishes and the owner's computer delivers it. */
        const wake = async () => {
            run.terminalEventId = `terminal-${randomUUID()}`;
            const { createSessionFollowOccurrenceDispatcher } = await vi.importActual<{
                createSessionFollowOccurrenceDispatcher(input: object): {
                    dispatchExecutionRunSourceChange(source: object, terminal: boolean): Promise<unknown>; dispose(): void | Promise<void> };
            }>('../../../../../cli/src/agent/runtime/session/follow/sessionFollowOccurrenceDispatcher.testkit');
            const dispatcher = createSessionFollowOccurrenceDispatcher({ accountId: owner.id, credentials: { token: ownerToken, encryption: null },
                serverId: homeId, serverHttpBaseUrl: origin, machineId: machine.id, installationId, signal: new AbortController().signal,
                isCurrent: async () => true, isPersonalCurrent: () => false, subscribeInvalidation: () => () => {},
                resolveSourceKeyContext: async () => ({ serverIdentityId: homeId, authority: 'account_automation', surface: 'api' }),
                dispatchPersonal: async () => {} });
            cleanups.push(() => dispatcher.dispose());
            await dispatcher.dispatchExecutionRunSourceChange(source, true);
            return wokenTurn();
        };
        /** A turn of `accountId` in the lead Session makes a worker report there: the daemon's own Action, signed for the owner. */
        const leadBy = async (accountId: string, worker = parent, lead = destination) => {
            const { createCliActionDeps } = await vi.importActual<{
                createCliActionDeps(input: object): { sessionManagerSet(input: object): Promise<unknown> } }>(
                '../../../../../cli/src/session/actions/createCliActionDeps');
            const deps = createCliActionDeps({ token: ownerToken, credentials: { token: ownerToken, encryption: null }, sessionId: lead.id,
                mode: 'plain', ctx: null, serverId: homeId, serverIdentityId: homeId, serverHttpBaseUrl: origin });
            const actionRequestAttributionV1: ActionRequestAttributionV1 = { requestRef: 'turn', requester: { serverId: homeId, accountId },
                persona: { serverId: homeId, sessionId: lead.id }, origin: null };
            expect(await deps.sessionManagerSet({ sessionId: worker.id, managerSessionId: lead.id, expectedManagerSessionId: null,
                context: { serverId: homeId, runtimeAccountId: owner.id, actionRequestAttributionV1,
                    actionCaller: { kind: 'session', sessionId: lead.id } } })).toMatchObject({ ok: true });
        };
        /** The daemon starts a helper that reports to a Session only the owner reads; a shared one can't lead an unshared helper. */
        const helperLead = async (manager: object) => {
            const lead = await db.session.create({ data: { accountId: owner.id, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}' } });
            const created = await app.inject({ method: 'POST', url: '/v1/sessions', headers: { authorization: `Bearer ${ownerToken}`,
                'x-happier-account-stored-content-protocol': '2' }, payload: { tag: randomUUID(), metadataLayoutVersion: 1, sharedMetadata: { ciphertext: JSON.stringify({ v: 1 }) },
                    ownerMetadata: { t: 'plain', v: { v: 1 } }, agentState: null, dataEncryptionKey: null, encryptionMode: 'plain', manager: { sessionId: lead.id, ...manager } } });
            expect(created.statusCode, created.body).toBe(200);
            return db.sessionFollowEdge.findUniqueOrThrow({ where: { managerSourceSessionId: created.json().session.id } });
        };
        /** The worker's turn stops and wakes its lead through every relation it has there. */
        const workerEnds = async () => {
            const turn = { id: randomUUID(), status: 'failed' as const };
            await db.sessionTurn.create({ data: { sessionId: parent.id, turnId: turn.id, status: turn.status, startedAt: 1n, updatedAt: 2n, terminalAt: 2n } });
            const relations = await db.sessionFollowEdge.findMany({ where: { sourceSessionId: parent.id, destinationSessionId: destination.id } });
            const followDeliveryV1 = SessionFollowInputV1Schema.parse({ v: 1, delivery: 'wake',
                original: { sourceSessionId: parent.id, sourceTurn: turn }, event: { kind: 'failed_or_stopped' } });
            expect(await enqueuePendingMessage({ actorUserId: owner.id, sessionId: destination.id, targetMachineId: machine.id,
                authentication: createPresentUserSessionAccessAuthentication({ env: {} }), requestedAction: { v: 1, kind: 'enqueue' },
                localId: deriveSessionFollowInputLocalIdV1({ destinationSessionId: destination.id, original: followDeliveryV1.original }),
                content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Followed source changed.' } } }, followDeliveryV1,
                followRelations: relations.map(relation => relation.relation === 'manager'
                    ? { relation: 'manager' as const, attachedAt: relation.attachedAt.getTime() } : { relation: 'follower' as const }) }))
                .toMatchObject({ ok: true });
            return wokenTurn();
        };
        /** The worker's lead passes its question up, so the wake of the lead above carries no relation. */
        const questionPassedUp = async () => {
            const request = { requestId: 'question', createdAt: 3, currentHandler: { kind: 'session' as const, sessionId: topLead.id } };
            await db.session.update({ where: { id: parent.id }, data: { agentStateVersion: 1,
                agentState: JSON.stringify({ requests: { question: { createdAt: 3 } } }) } });
            const followDeliveryV1 = SessionFollowInputV1Schema.parse({ v: 1, delivery: 'wake',
                original: { sourceSessionId: parent.id, sourceRequests: { agentStateVersion: 1, requests: [request] } },
                requestEvents: [{ requestId: 'question', event: { kind: 'needs_you', type: 'decision', handling: 'manager' } }] });
            expect(await enqueuePendingMessage({ actorUserId: owner.id, sessionId: topLead.id, targetMachineId: machine.id,
                authentication: createPresentUserSessionAccessAuthentication({ env: {} }), requestedAction: { v: 1, kind: 'enqueue' },
                localId: deriveSessionFollowInputLocalIdV1({ destinationSessionId: topLead.id, original: followDeliveryV1.original }),
                content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Which region?' } } }, followDeliveryV1 }))
                .toMatchObject({ ok: true });
            return wokenTurn(topLead.id);
        };
        const followWorker = async (accountId: string) => {
            const response = await app.inject({ method: 'PUT', url: `/v2/sessions/${destination.id}/follows/sessions/${parent.id}`,
                headers: { authorization: `Bearer ${await token(accountId)}` }, payload: { policy: { preset: 'important' } } });
            expect(response.statusCode, response.body).toBe(200);
        };
        return { owner, contributor, parent, destination, topLead, follow, wake, leadBy, helperLead, workerEnds, questionPassedUp, followWorker };
    }

    it('names nobody when a contributor set the follow, so the woken turn reaches neither the owner’s App nor their Account', async () => {
        const f = await fixture();
        await f.follow(f.contributor.id);
        const woken = await f.wake();
        expect(woken.appAction).toMatchObject({ errorCode: 'client_not_available' });
        expect(woken.accountChange).toMatchObject({ errorCode: 'permission_denied' });
        // The turn is known, only its person isn't: a Discussion still delivers a question it asks.
        expect(woken.attribution).toMatchObject({ requester: null });
    });

    it('keeps the owner’s own follow as the owner’s request', async () => {
        const f = await fixture();
        await f.follow(f.owner.id);
        const woken = await f.wake();
        expect(woken).toMatchObject({ appAction: null, accountChange: null });
        expect(woken.attribution?.requester).toEqual({ serverId: homeId, accountId: f.owner.id });
    });

    it('names nobody when a worker reports to a lead that another person’s turn chose', async () => {
        const f = await fixture();
        await f.leadBy(f.contributor.id);
        const woken = await f.workerEnds();
        expect(woken.attribution).toMatchObject({ requester: null });
        expect(woken.accountChange).toMatchObject({ errorCode: 'permission_denied' });
    });

    it('keeps the wake the owner’s when their own turn chose the lead, or their own follow asks for the same wake', async () => {
        const own = await fixture();
        await own.leadBy(own.owner.id);
        expect((await own.workerEnds()).attribution?.requester?.accountId).toBe(own.owner.id);
        const both = await fixture();
        await both.leadBy(both.contributor.id);
        await both.followWorker(both.owner.id);
        expect((await both.workerEnds()).attribution?.requester?.accountId).toBe(both.owner.id);
    });

    it('tells the lead’s computer who set a follow whose Session waits, as that wake has no queued input', async () => {
        const observed = async (setter: 'owner' | 'contributor') => {
            const f = await fixture();
            await f.followWorker(f[setter].id);
            await db.session.update({ where: { id: f.parent.id }, data: { latestTurnId: 'turn', latestTurnStatus: 'waiting' } });
            const { observations } = await inTx(tx => observePendingSessionFollowForDestinationInTx(tx, { destinationSessionId: f.destination.id,
                principal: { kind: 'destination_runtime', destinationRuntimeAccountId: f.owner.id,
                    authentication: createPresentUserSessionAccessAuthentication({ env: {} }) } }));
            return observations;
        };
        expect(await observed('contributor')).toMatchObject([{ setByAnotherPerson: true }]);
        const own = await observed('owner');
        expect(own).toHaveLength(1);
        expect(own[0]).not.toHaveProperty('setByAnotherPerson');
    });

    it.each([['first', 'the worker’s lead'], ['second', 'the lead above it']] as const)(
        'names nobody when a question is passed up and another person’s turn chose the %s lead (%s)', async which => {
            const f = await fixture();
            await f.leadBy(which === 'first' ? f.contributor.id : f.owner.id);
            await f.leadBy(which === 'second' ? f.contributor.id : f.owner.id, f.destination, f.topLead);
            const woken = await f.questionPassedUp();
            expect(woken.attribution).toMatchObject({ requester: null });
            expect(woken.accountChange).toMatchObject({ errorCode: 'permission_denied' });
        });

    it('keeps a question passed up the owner’s when the owner chose every lead', async () => {
        const f = await fixture();
        await f.leadBy(f.owner.id);
        await f.leadBy(f.owner.id, f.destination, f.topLead);
        expect((await f.questionPassedUp()).attribution?.requester?.accountId).toBe(f.owner.id);
    });

    it('stores with a new helper Session for whom the daemon started it', async () => {
        const f = await fixture();
        expect(await f.helperLead({ setByAnotherPerson: true })).toMatchObject({ setByAnotherPerson: true });
        expect(await f.helperLead({})).toMatchObject({ setByAnotherPerson: false });
    });
});
