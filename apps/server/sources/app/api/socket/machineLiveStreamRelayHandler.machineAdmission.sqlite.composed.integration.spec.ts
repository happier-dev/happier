import { installationKeyPairFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { signMachineInstallationProof } from '@happier-dev/protocol/machines/identity/installationProof';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { deriveMlDsa65PublicKey, signMlDsa65 } from '@happier-dev/protocol/crypto/mlDsa65';
import Fastify from 'fastify';
import { Server } from 'socket.io';
import { MachineLiveStreamRelayAuthorizationV1Schema, MachineLiveStreamRelayEnvelopeV1Schema } from '@happier-dev/protocol/machines/peer/mediation/stream/v1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { DaemonMachineLiveStreamSourceAdmitResponseV1Schema } from '@happier-dev/protocol/machines/peer/mediation/stream/relayStartRpcV1';
import { MACHINE_VITALS_STREAM_FAMILY, MACHINE_VITALS_STREAM_SOURCES } from '@happier-dev/protocol/machines/vitals/machineVitalsRpcV1';
import { browserViewKey } from '@happier-dev/protocol/browser/view/key';
import { registerMachineLiveStreamSourceAdmissionHandler } from '../../../../../cli/src/daemon/peer/mediation/stream/sourceAdmission';
import { createMachineLiveStreamCaptureRegistry } from '../../../../../cli/src/daemon/peer/mediation/stream/captureRegistry';
import { createBrowserDaemonControlRoutes } from '../../../../../cli/src/daemon/browser/control/routes';
import { createBrowserDaemonControlBroker } from '../../../../../cli/src/daemon/browser/control/broker';
import { createBrowserSidecarCdpControlAdapter } from '../../../../../cli/src/daemon/browser/sidecar/controlAdapter';
import { registerBrowserLiveCapture } from '../../../../../cli/src/daemon/browser/capture/registration';
import { createBrowserCdpScreencastProducer } from '../../../../../cli/src/daemon/browser/capture/cdpScreencast';
import {
    MACHINE_LIVE_STREAM_SOCKET_EVENT,
    MACHINE_LIVE_STREAM_RELAY_AUTHORIZATION_AUDIENCE_V1,
    MACHINE_PLAIN_DATA_KEY_MARKER,
    createMachineLiveStreamRelayAuthorizationSigningInputV1,
    decodeBase64,
    encodePlainMachineStoredContent,
} from '@happier-dev/protocol';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { removeMachineAccessGrantInTx, resolveMachineAdmission, setMachineAccessGrantInTx } from '@/app/machines/machineAccess';
import { revokeMachineInTx } from '@/app/machines/machineMutations';
import { eventRouter } from '@/app/events/eventRouter';
import { createAccountTokenForTests, createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { enableAuthentication } from '@/app/api/utils/enableAuthentication';
import { registerPeerMediationGrantRoutes } from '@/app/api/routes/machines/peer/mediation/registerPeerMediationGrantRoutes';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { createPeerMediationViewerSocketOwnershipVerifier, createPeerMediationViewerSessionAuthenticationReader } from './viewerSocketOwnership';
import { makeShareEligibleForTest } from '@/testkit/shareEligibility.testkit';
import { createFakeSocket, getSocketHandler } from '../testkit/socketHarness';
import { getMachineInstallationSocketRoom } from '../socketRooms';
import { machineLiveStreamRelayHandler } from './machineLiveStreamRelayHandler';
import { retireSessionConsumptionAfterAccessChange } from './sessionConsumption';
import { createSessionHumanPresenceService, notifySessionHumanPresenceAccessChanged } from '@/app/session/humanPresence/sessionHumanPresenceService';
import { deleteSessionAccessGrantInTx } from '@/app/session/access/sessionAccessGrantService';
import { createBaseStartRequest, createLiveStreamStartRequest } from '../../../../../ui/sources/sync/domains/machines/peer/mediation/stream/startRequest';
import { createMachineLiveStreamSocketTransport } from '../../../../../ui/sources/sync/domains/machines/peer/mediation/stream/socketTransport';
import { peerMediationGrantSigningEnv } from '@/testkit/env';
import { readPeerMediationFeatureEnv } from '@/app/features/catalog/readFeatureEnv';

describe('Live stream current Machine admission (real SQLite)', () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-stream-machine-admission-', initAuth: true,
            env: { HAPPIER_FEATURE_SHARING_SESSION__ENABLED: '1', HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: '1' } });
    }, 180_000);
    afterAll(async () => { if (harness) await harness.close(); });

    it.each(['owner-session-browser', 'manage-browser', 'guest-browser', 'guest-own-desktop',
        'shared-view-browser', 'shared-edit-browser', 'shared-view-encrypted-browser', 'unshared-session-browser',
        'withdrawn-session-browser', 'downgraded-session-browser', 'shared-team-browser', 'unqualified-team-browser'] as const)(
        'mints and consumes a viewer-bound grant through HTTP and relay START for %s', async (path) => {
            const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
            const actor = path === 'owner-session-browser' ? owner : await db.account.create({ data: { encryptionMode: 'plain' } });
            const encryptedSessionBrowser = path === 'shared-view-encrypted-browser';
            const teamBrowser = path === 'shared-team-browser' || path === 'unqualified-team-browser';
            let browserTeamId: string | undefined;
            const sessionBrowser = path === 'shared-view-browser' || path === 'shared-edit-browser' || encryptedSessionBrowser
                || path === 'unshared-session-browser' || path === 'withdrawn-session-browser' || path === 'downgraded-session-browser' || teamBrowser;
            if (teamBrowser) await db.account.update({ where: { id: actor.id }, data: { encryptionMode: 'e2ee', publicKey: randomUUID() } });
            const session = sessionBrowser ? await db.session.create({ data: { accountId: owner.id, tag: randomUUID(), metadata: '{}',
                encryptionMode: encryptedSessionBrowser ? 'e2ee' : 'plain' } }) : null;
            if (session && path !== 'unshared-session-browser') await db.sessionGrant.create({ data: { principalKind: 'account',
                sessionId: session.id, createdByAccountId: owner.id, accountId: actor.id,
                accessLevel: path === 'shared-edit-browser' || path === 'downgraded-session-browser' ? 'edit' : 'view',
            } });
            const installation = installationKeyPairFixture();
            const installationId = randomUUID();
            const machine = await db.machine.create({ data: {
                id: randomUUID(), accountId: owner.id, installationId, active: true,
                installationMlDsa65PublicKey: new Uint8Array(installation.publicKey),
                metadata: encodePlainMachineStoredContent({ host: 'stream-owner', platform: 'linux', happyCliVersion: 'test', homeDir: '/home/stream', happyHomeDir: '/home/stream/.happier' }),
                operationProtocolCapabilities: { requesterExecutionIsolation: { protocolVersions: [1] } },
                operationProtocolCapabilitiesRevision: 1,
                dataEncryptionKey: new Uint8Array(decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64')),
            } });
            if (actor.id !== owner.id && !sessionBrowser) {
                await makeShareEligibleForTest(owner.id, actor.id);
                expect(await inTx(tx => setMachineAccessGrantInTx(tx, { actorAccountId: owner.id, machineId: machine.id,
                    principal: { kind: 'account', accountId: actor.id }, level: path === 'manage-browser' ? 'admin' : 'view',
                }))).toMatchObject({ kind: 'saved' });
            }
            const viewer = createFakeSocket({ id: randomUUID(), data: { userId: actor.id, clientType: 'user-scoped',
                authAuthority: 'present_user', ...(path === 'shared-team-browser'
                    ? { authTokenAuthenticationEvidence: [{ kind: 'home_method', methodId: 'key_challenge' }] } : {}) } });
            // Socket.IO is the network boundary; its viewer ownership verifier stays real.
            const viewerSocketIo = {
                sockets: { sockets: new Map([[viewer.id, viewer]]) },
            } as unknown as Parameters<typeof createPeerMediationViewerSocketOwnershipVerifier>[0];
            const verifyViewerSocketOwnership = createPeerMediationViewerSocketOwnershipVerifier(viewerSocketIo);
            const readViewerSessionAuthentication = createPeerMediationViewerSessionAuthenticationReader(viewerSocketIo);
            const source = createFakeSocket({ id: randomUUID(), data: { clientType: 'machine-scoped', machineId: machine.id,
                verifiedMachineInstallationId: installationId } });
            const streamId = randomUUID();
            const streamFamily = path === 'guest-own-desktop' ? 'screen' : 'browser.streamed';
            const view = { browserSessionId: session?.id ?? 'cmvzjl3en0042mcph0uf97bvt', viewId: 'QAR90B-reload12-main' };
            const sourceId = path === 'guest-own-desktop' ? 'personal-desktop' : browserViewKey(view);
            const sourceOccurrenceId = randomUUID();
            const payload = { version: 1 as const, machineId: machine.id, installationId, accountId: owner.id,
                liveStreamSourceAdmission: { homeServerIdentityId: await getOrCreateServerIdentityId(), actorAccountId: actor.id,
                    streamFamily, sourceId, sourceOccurrenceId,
                    ...(session ? { sessionBrowserSessionId: session.id } : {}) } };
            let sourceAdmission = { payload, proof: signMachineInstallationProof({ payload, privateKey: installation.secretKey }) };
            let disposeBrowser: (() => void) | undefined;
            if (streamFamily === 'browser.streamed' && actor.id !== owner.id && !sessionBrowser) {
                const registry = createMachineLiveStreamCaptureRegistry();
                // Chromium/CDP is the OS boundary; Browser discovery, custody and proof issuance stay real.
                const transport = { openPage: async () => ({ targetId: 'page', sessionId: 'cdp' }),
                    dispatchPageCommand: async () => ({}), dispatchBrowserCommand: async () => ({}),
                    subscribeCdpEvents: () => () => {} };
                const adapter = createBrowserSidecarCdpControlAdapter({ browserSessionId: view.browserSessionId, sidecarId: 'browser', transport });
                const contextCapture = { transport, resolvePageHandle: adapter.resolvePageHandle,
                    subscribeCdpEvents: transport.subscribeCdpEvents, subscribeViewLifecycle: adapter.subscribeViewLifecycle };
                const producer = createBrowserCdpScreencastProducer({ contextCapture });
                const registration = registerBrowserLiveCapture({ registry, contextCapture, producer, automation: () => null });
                disposeBrowser = registration.dispose;
                const broker = createBrowserDaemonControlBroker();
                broker.registerAdapter(adapter);
                const browser = createBrowserDaemonControlRoutes({ broker, captureRegistry: registry });
                expect(await browser.dispatchCommand({ kind: 'openView', commandId: 'grantee-open', ...view,
                    platform: 'web', target: { kind: 'externalUrl', targetId: 'example', url: 'https://example.com' } }))
                    .toMatchObject({ status: 'dispatched' });
                const admission = await resolveMachineAdmission({ actorAccountId: actor.id, machineId: machine.id });
                if (admission.kind !== 'admitted') throw new Error('Expected Machine admission');
                const homeServerIdentityId = await getOrCreateServerIdentityId();
                let raw: unknown;
                registerMachineLiveStreamSourceAdmissionHandler({ registerHandler(method, handler) {
                    if (method === RPC_METHODS.DAEMON_MACHINE_LIVE_STREAM_SOURCE_ADMIT) raw = handler({
                        protocolVersion: 1, machineId: machine.id, streamFamily, sourceId,
                    }, { signal: new AbortController().signal, callerAuthority: 'present_user', machineAdmission: admission });
                } }, { machineId: machine.id, resolveComputer: () => null, resolveBrowser: () => browser,
                    readHomeServerIdentityId: () => homeServerIdentityId,
                    readInstallationIdentity: () => ({ version: 1, installationId, createdAt: 0,
                        publicKey: Buffer.from(installation.secretKey.slice(32)).toString('base64url'), privateKey: Buffer.from(installation.secretKey).toString('base64url') }) });
                const result = DaemonMachineLiveStreamSourceAdmitResponseV1Schema.parse(await raw);
                expect(result).toMatchObject({ result: { ok: true } });
                if (!result.result.ok) throw new Error('Browser source admission refused');
                sourceAdmission = result.result.sourceAdmission;
            }
            const signingEnv = peerMediationGrantSigningEnv();
            const home = Fastify();
            enableAuthentication(home);
            registerPeerMediationGrantRoutes(home, { env: { ...harness.envBase,
                HAPPIER_FEATURE_MACHINES_LIVE_STREAM_SERVER_ROUTED__ENABLED: 'true',
                ...signingEnv,
            }, verifyViewerSocketOwnership });
            const delivered: unknown[] = [];
            let onStreamStopped: (() => void) | undefined;
            const sourceControls: unknown[] = [];
            let admissionReads = 0;
            machineLiveStreamRelayHandler(owner.id, source as unknown as Parameters<typeof machineLiveStreamRelayHandler>[1], {
                readMachineAdmission: (machineId) => {
                    admissionReads += 1;
                    return resolveMachineAdmission({ actorAccountId: owner.id, machineId });
                },
                io: { to: (room: string) => ({ emit: (_event: string, value: unknown) => {
                    if (room === viewer.id) {
                        delivered.push(value);
                        const envelope = MachineLiveStreamRelayEnvelopeV1Schema.safeParse(value);
                        if (envelope.success && envelope.data.message.kind === 'control'
                            && envelope.data.message.control.kind === 'stop') onStreamStopped?.();
                    }
                    else sourceControls.push(value);
                } }) },
                serverRoutedLiveStreamEnabled: true, relayCaps: {}, resolveAccountEncryptionMode: async () => 'plain',
                relayAuthorizationTrustRoots: readPeerMediationFeatureEnv(signingEnv).grantSigningKeys,
                verifyViewerSocketOwnership,
                readViewerSessionAuthentication,
            });
            try {
                const token = await createAccountTokenForTests(actor.id, { kind: 'account', authority: 'present_user' });
                if (actor.id !== owner.id) {
                    const unqualified = await home.inject({ method: 'POST', url: '/v1/machines/peer/mediation/route-grants',
                        headers: { authorization: `Bearer ${token}` }, payload: {
                            machineId: machine.id, targetMachineId: machine.id, flowKind: 'live_stream', routeKind: 'server_relay',
                            ttlMs: 60_000, viewerSocketId: viewer.id, codecId: 'image.mjpeg', viewerCodecs: ['image.mjpeg'],
                            scope: { kind: 'live_stream', streamId, streamFamily, sourceId },
                        } });
                    expect(unqualified.json()).toMatchObject({ ok: false, reasonCode: sessionBrowser ? 'access_denied' : 'route_unavailable' });
                }
                const response = await home.inject({ method: 'POST', url: '/v1/machines/peer/mediation/route-grants',
                    headers: { authorization: `Bearer ${token}` }, payload: {
                        machineId: machine.id, targetMachineId: machine.id, flowKind: 'live_stream', routeKind: 'server_relay',
                        ttlMs: 60_000, viewerSocketId: viewer.id, codecId: 'image.mjpeg', viewerCodecs: ['image.mjpeg'],
                        ...(actor.id !== owner.id ? { sourceAdmission } : {}),
                        scope: { kind: 'live_stream', streamId, streamFamily, sourceId },
                    } });
                expect(response.statusCode, response.body).toBe(200);
                if (path === 'unshared-session-browser') {
                    expect(response.json()).toMatchObject({ ok: false, reasonCode: 'capture_source_denied' });
                    return;
                }
                expect(response.json()).toMatchObject({ ok: true });
                const authorization = MachineLiveStreamRelayAuthorizationV1Schema.parse(response.json().relayAuthorization);
                const startRequest = createLiveStreamStartRequest({ baseRequest: createBaseStartRequest({
                    sourceMachineId: machine.id, targetMachineId: machine.id, routeKind: 'server_relay', streamId,
                    streamFamily, sourceId, viewerSocketId: viewer.id, caps: {}, codecId: 'image.mjpeg', viewerCodecs: ['image.mjpeg'],
                }), authorization });
                const envelope = { v: 1 as const, sourceMachineId: machine.id, targetMachineId: machine.id, viewerSocketId: viewer.id };
                const send = getSocketHandler(source, MACHINE_LIVE_STREAM_SOCKET_EVENT);
                if (path === 'withdrawn-session-browser' || path === 'downgraded-session-browser') {
                    // A signed grant is replayable until expiry; opening a stream is a new admission.
                    if (path === 'withdrawn-session-browser') await db.sessionGrant.deleteMany({ where: { principalKind: 'account', sessionId: session!.id } });
                    else await db.sessionGrant.updateMany({ where: { principalKind: 'account', sessionId: session!.id }, data: { accessLevel: 'view' } });
                    notifySessionHumanPresenceAccessChanged({ sessionId: session!.id });
                }
                if (teamBrowser) {
                    // The current viewer credential, rather than the custodian's socket,
                    // must qualify the Team arm when the stream is opened.
                    const team = await db.team.create({ data: { name: 'Browser credential Team', authenticationPolicy: {
                        v: 1, mode: 'restricted', accepted: [{ kind: 'home_method', methodId: 'key_challenge' }],
                    } } });
                    browserTeamId = team.id;
                    await db.teamMembership.create({ data: { teamId: team.id, accountId: actor.id, role: 'member' } });
                    await db.sessionGrant.create({ data: { principalKind: 'team', sessionId: session!.id, teamId: team.id, accessLevel: 'view', effectiveAt: new Date() } });
                    await db.sessionGrant.deleteMany({ where: { principalKind: 'account', sessionId: session!.id } });
                    notifySessionHumanPresenceAccessChanged({ sessionId: session!.id });
                }
                await send({ ...envelope, message: { kind: 'start', startRequest } });
                await send({ ...envelope, message: { kind: 'frame', frame: {
                    v: 1, streamId, sequence: 1, timestampMs: Date.now(), codecId: 'image.mjpeg', payloadKind: 'image_keyframe',
                    payloadEncoding: 'binary_base64', payload: encryptedSessionBrowser ? { t: 'encrypted', c: 'AQID' } : { t: 'plain', v: 'AQID' }, payloadSizeBytes: 3,
                } } });
                const frame = delivered.find(value => typeof value === 'object' && value !== null && 'message' in value
                    && typeof value.message === 'object' && value.message !== null && 'kind' in value.message && value.message.kind === 'frame');
                if (path === 'withdrawn-session-browser' || path === 'downgraded-session-browser' || path === 'unqualified-team-browser') {
                    expect(frame).toBeUndefined();
                    expect(source.emit).toHaveBeenCalledWith(MACHINE_LIVE_STREAM_SOCKET_EVENT, expect.objectContaining({ message: {
                        kind: 'control', control: expect.objectContaining({ streamId, kind: 'stop' }),
                    } }));
                    return;
                }
                expect(frame).toBeDefined();
                if (path === 'owner-session-browser') {
                    // V1 own-Machine: START is the one Machine admission; later frames
                    // consume the admitted state and never re-read the permission graph.
                    expect(admissionReads).toBe(1);
                    for (let sequence = 2; sequence <= 6; sequence += 1) await send({ ...envelope, message: { kind: 'frame', frame: {
                        v: 1, streamId, sequence, timestampMs: Date.now(), codecId: 'image.mjpeg', payloadKind: 'image_keyframe',
                        payloadEncoding: 'binary_base64', payload: { t: 'plain', v: 'AQID' }, payloadSizeBytes: 3,
                    } } });
                    expect(admissionReads).toBe(1);
                }
                if (encryptedSessionBrowser) expect(frame).toMatchObject({ message: { kind: 'frame', frame: {
                    payload: { t: 'encrypted', c: 'AQID' },
                } } });
                else {
                const consumed = await new Promise<unknown>((resolve, reject) => {
                    createMachineLiveStreamSocketTransport({
                        emit: () => {}, deliver: resolve, onError: reject,
                        resolveContent: async () => ({ mode: 'plain' }), isCurrent: () => true,
                    }).receive(frame);
                });
                expect(consumed).toMatchObject({ message: { kind: 'frame', frame: { streamId, payloadBase64: 'AQID' } } });
                }
                if (sessionBrowser) {
                    expect(authorization.payload).toMatchObject({ sessionBrowserAccess: {
                        kind: 'session.browser', sessionId: session?.id,
                        effectiveAccess: { capabilities: { submitAgentInput: path === 'shared-edit-browser' } },
                    } });
                    machineLiveStreamRelayHandler(actor.id, viewer as unknown as Parameters<typeof machineLiveStreamRelayHandler>[1], {
                        io: { to: () => ({ emit: (_event: string, value: unknown) => sourceControls.push(value) }) },
                        serverRoutedLiveStreamEnabled: true, relayCaps: {},
                    });
                    const before = sourceControls.length;
                    await getSocketHandler(viewer, MACHINE_LIVE_STREAM_SOCKET_EVENT)({ ...envelope, message: {
                        kind: 'sideband_control', control: { v: 1, streamId, payload: encryptedSessionBrowser
                            ? { t: 'encrypted', c: 'AQID' } : { t: 'plain', v: {
                                v: 1, streamId, sourceId, eventId: 'browser-input', kind: 'tap', x: 0.5, y: 0.5,
                            } } },
                    } });
                    // Encrypted controls are classified by the daemon after decryption.
                    expect(sourceControls.length > before).toBe(path === 'shared-edit-browser' || encryptedSessionBrowser);
                    const beforeWatchControl = sourceControls.length;
                    await getSocketHandler(viewer, MACHINE_LIVE_STREAM_SOCKET_EVENT)({ ...envelope, message: {
                        kind: 'sideband_control', control: { v: 1, streamId, payload: encryptedSessionBrowser
                            ? { t: 'encrypted', c: 'AQID' } : { t: 'plain', v: {
                                v: 1, streamId, sourceId, eventId: 'watch-control', kind: 'request_keyframe',
                            } } },
                    } });
                    expect(sourceControls.length).toBeGreaterThan(beforeWatchControl);
                    const presenceIo = new Server();
                    const presence = createSessionHumanPresenceService({ io: presenceIo,
                        onSessionAccessChanged: sessionId => retireSessionConsumptionAfterAccessChange([], sessionId),
                    });
                    try {
                        const streamStopped = new Promise<void>(resolve => { onStreamStopped = resolve; });
                        // The real committed access-change seam retires open-ended access.
                        // A downgrade must close the old input-bearing admission too.
                        if (browserTeamId) {
                            const teamId = browserTeamId;
                            expect(await inTx(tx => deleteSessionAccessGrantInTx(tx, {
                                actorAccountId: owner.id, sessionId: session!.id,
                                subject: { kind: 'team', teamId },
                                authentication: { env: harness.envBase, authority: 'present_user', authenticationEvidence: [] },
                            }))).toMatchObject({ ok: true, changed: true });
                        } else if (path === 'shared-edit-browser') await db.sessionGrant.updateMany({
                            where: { principalKind: 'account', sessionId: session!.id }, data: { accessLevel: 'view' },
                        });
                        else await db.sessionGrant.deleteMany({ where: { principalKind: 'account', sessionId: session!.id } });
                        if (!browserTeamId) notifySessionHumanPresenceAccessChanged({ sessionId: session!.id });
                        await streamStopped;
                        expect(delivered).toContainEqual(expect.objectContaining({ message: {
                            kind: 'control', control: expect.objectContaining({ streamId, kind: 'stop' }),
                        } }));
                        const deliveredBefore = delivered.length;
                        await send({ ...envelope, message: { kind: 'frame', frame: {
                            v: 1, streamId, sequence: 2, timestampMs: Date.now(), codecId: 'image.mjpeg', payloadKind: 'image_keyframe',
                            payloadEncoding: 'binary_base64', payload: { t: 'plain', v: 'AQID' }, payloadSizeBytes: 3,
                        } } });
                        expect(delivered).toHaveLength(deliveredBefore);
                    } finally { presence.close(); }
                }
            } finally {
                await getSocketHandler(source, 'disconnect')();
                await home.close();
                disposeBrowser?.();
            }
        },
    );

    it.each([
        { streamFamily: 'screen', sourceId: 'guest-desktop', payloadKind: 'image_keyframe' },
        { streamFamily: MACHINE_VITALS_STREAM_FAMILY, sourceId: MACHINE_VITALS_STREAM_SOURCES.overview, payloadKind: 'metadata' },
    ])('ends the guest $streamFamily stream when its real Use grant is removed', async ({ streamFamily, sourceId, payloadKind }) => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const guest = await db.account.create({ data: { encryptionMode: 'plain' } });
        const installationId = randomUUID();
        const machine = await db.machine.create({ data: {
            id: randomUUID(), accountId: owner.id, installationId, active: true,
            metadata: encodePlainMachineStoredContent({ host: 'guest-stream', platform: 'linux', happyCliVersion: 'test', homeDir: '/home/stream', happyHomeDir: '/home/stream/.happier' }),
            operationProtocolCapabilities: { requesterExecutionIsolation: { protocolVersions: [1] } },
            operationProtocolCapabilitiesRevision: 1,
            dataEncryptionKey: new Uint8Array(decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64')),
        } });
        await makeShareEligibleForTest(owner.id, guest.id);
        expect(await inTx(tx => setMachineAccessGrantInTx(tx, {
            actorAccountId: owner.id, machineId: machine.id, principal: { kind: 'account', accountId: guest.id }, level: 'view',
        }))).toMatchObject({ kind: 'saved' });
        expect(await resolveMachineAdmission({ actorAccountId: guest.id, machineId: machine.id }))
            .toMatchObject({ kind: 'admitted', role: 'use' });

        const source = createFakeSocket({ id: randomUUID(), data: {
            clientType: 'machine-scoped', machineId: machine.id, verifiedMachineInstallationId: installationId,
        } });
        const viewerSocketId = randomUUID();
        const viewerMessages: unknown[] = [];
        const sourceMessages: unknown[] = [];
        const sourceOccurrenceId = randomUUID();
        const keys = { publicKey: deriveMlDsa65PublicKey(new Uint8Array(32).fill(23)), secretKey: new Uint8Array(32).fill(23) };
        const publicKey = Buffer.from(keys.publicKey).toString('base64url');
        machineLiveStreamRelayHandler(owner.id, source as unknown as Parameters<typeof machineLiveStreamRelayHandler>[1], {
            // Socket.IO is the transport boundary; grant mutation, publication and relay logic remain real.
            io: { to: (room: string) => ({ emit: (_event: string, payload: unknown) => {
                if (room === viewerSocketId) viewerMessages.push(payload);
                if (room === getMachineInstallationSocketRoom(owner.id, machine.id, installationId)) sourceMessages.push(payload);
            } }) },
            nowMs: () => 1_000, serverRoutedLiveStreamEnabled: true, relayCaps: {},
            resolveAccountEncryptionMode: async () => 'plain',
            relayAuthorizationTrustRoots: [{ keyId: 'guest-access-loss', publicKey: publicKey }],
            verifyViewerSocketOwnership: async input => input.accountId === guest.id && input.socketId === viewerSocketId,
        });
        const send = getSocketHandler(source, MACHINE_LIVE_STREAM_SOCKET_EVENT);
        const streamId = randomUUID();
        const payload = { v: 2 as const, grantId: randomUUID(), accountId: owner.id,
            sourceMachineId: machine.id, targetMachineId: machine.id, sourceMachineInstallationId: installationId,
            viewerAccountId: guest.id, viewerSocketId, sourceId, flowKind: 'live_stream' as const,
            routeKind: 'server_relay' as const, streamId, streamFamily, iat: 900, exp: 61_000,
            aud: MACHINE_LIVE_STREAM_RELAY_AUTHORIZATION_AUDIENCE_V1,
            personalSourceAdmission: { homeServerIdentityId: 'home', actorAccountId: guest.id, streamFamily, sourceId, sourceOccurrenceId },
        };
        const authorization = { payload, signature: { keyId: 'guest-access-loss', alg: 'ml-dsa-65' as const,
            valueBase64Url: Buffer.from(signMlDsa65(Buffer.from(createMachineLiveStreamRelayAuthorizationSigningInputV1(payload)), keys.secretKey)).toString('base64url'),
        } };
        const startRequest = { v: 1 as const, streamId, streamFamily, routeKind: 'server_relay' as const,
            sourceMachineId: machine.id, targetMachineId: machine.id, sourceId,
            sourceOccurrenceId, viewerSocketId, authorization };
        const envelope = { v: 1 as const, sourceMachineId: machine.id, targetMachineId: machine.id, viewerSocketId };
        const frame = (sequence: number) => ({ ...envelope, message: { kind: 'frame', frame: {
            v: 1, streamId, sequence, timestampMs: 1_000, payloadKind, payloadEncoding: 'binary_base64',
            payload: { t: 'plain', v: 'AQID' }, payloadSizeBytes: 3,
        } } });
        try {
            await send({ ...envelope, message: { kind: 'start', startRequest } });
            expect(source.emit.mock.calls).not.toContainEqual([expect.anything(), expect.objectContaining({ error: expect.anything() })]);
            await send(frame(1));
            expect(viewerMessages).toContainEqual(expect.objectContaining({ message: expect.objectContaining({ kind: 'frame' }) }));
            viewerMessages.length = 0;
            sourceMessages.length = 0;

            expect(await inTx(tx => removeMachineAccessGrantInTx(tx, {
                actorAccountId: owner.id, machineId: machine.id, principal: { kind: 'account', accountId: guest.id },
            }))).toEqual({ kind: 'removed', effectiveAccess: 'none' });
            const stop = expect.objectContaining({ message: { kind: 'control',
                control: expect.objectContaining({ kind: 'stop', streamId, reasonCode: 'machine_unavailable' }) } });
            expect(viewerMessages).toContainEqual(stop);
            expect(sourceMessages).toContainEqual(stop);
            viewerMessages.length = 0;
            // A frame already in flight at withdrawal must also be refused at the server.
            await send(frame(2));
            expect(viewerMessages).not.toContainEqual(expect.objectContaining({ message: expect.objectContaining({ kind: 'frame' }) }));
        } finally {
            await getSocketHandler(source, 'disconnect')();
        }
    });

    it.each(['revoke', 'target-revoke', 'installation-replacement', 'recipient-replacement-before-new-start'] as const)('keeps frame delivery current across %s', async (transition) => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const createMachine = async () => {
            const installationId = randomUUID();
            const machine = await db.machine.create({ data: {
                id: randomUUID(), accountId: owner.id, installationId, active: true,
                metadata: encodePlainMachineStoredContent({ host: 'stream-host', platform: 'linux', happyCliVersion: 'test', homeDir: '/home/stream', happyHomeDir: '/home/stream/.happier' }),
                dataEncryptionKey: new Uint8Array(decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64')),
            } });
            return { ...machine, installationId };
        };
        const source = await createMachine();
        const target = await createMachine();
        const socket = createFakeSocket({ id: randomUUID(), data: {
            clientType: 'machine-scoped', machineId: source.id, verifiedMachineInstallationId: source.installationId,
        } });
        const forwarded: unknown[] = [];
        const recipientInstallations = new Set([target.installationId]);
        const deliveredFrames: string[] = [];
        const key = { publicKey: deriveMlDsa65PublicKey(new Uint8Array(32).fill(23)), secretKey: new Uint8Array(32).fill(23) };
        const caps = { maxBitrateBps: 64_000, maxFramesPerSecond: 12, maxFrameBytes: 32_000, maxDurationMs: 60_000, maxTotalBytes: 1000 };
        let streamId = randomUUID();
        let admissionReads = 0;
        const payload = {
            v: 1 as const, grantId: randomUUID(), accountId: owner.id, sourceMachineId: source.id, targetMachineId: target.id,
            flowKind: 'live_stream' as const, routeKind: 'server_relay' as const, streamId, streamFamily: 'screen',
            ...caps, iat: 900, exp: 61_000, aud: MACHINE_LIVE_STREAM_RELAY_AUTHORIZATION_AUDIENCE_V1,
        };
        const authorization = { payload, signature: {
            keyId: 'current-admission', alg: 'ml-dsa-65' as const,
            valueBase64Url: Buffer.from(signMlDsa65(Buffer.from(createMachineLiveStreamRelayAuthorizationSigningInputV1(payload), 'utf8'), key.secretKey)).toString('base64url'),
        } };
        machineLiveStreamRelayHandler(owner.id, socket as unknown as Parameters<typeof machineLiveStreamRelayHandler>[1], {
            io: { to: (room: string) => ({ emit: (_event: string, envelope: unknown) => {
                for (const installationId of recipientInstallations) {
                    if (room !== `machine:${target.id}:${owner.id}` && room !== `machine:${target.id}:${owner.id}:installation:${installationId}`) continue;
                    forwarded.push(envelope);
                    if (envelope && typeof envelope === 'object' && 'message' in envelope
                        && envelope.message && typeof envelope.message === 'object' && 'kind' in envelope.message && envelope.message.kind === 'frame') {
                        deliveredFrames.push(installationId);
                    }
                }
            } }) },
            nowMs: () => 1000, serverRoutedLiveStreamEnabled: true,
            relayCaps: { ...caps, maxConcurrentStreamsPerAccount: 2, maxConcurrentStreamsPerSocket: 1, maxConcurrentStreamsPerMachine: 1 },
            relayAuthorizationTrustRoots: [{ keyId: 'current-admission', publicKey: Buffer.from(key.publicKey).toString('base64url') }],
            resolveAccountEncryptionMode: async () => {
                const account = await db.account.findUnique({ where: { id: owner.id }, select: { encryptionMode: true } });
                return account?.encryptionMode === 'plain' || account?.encryptionMode === 'e2ee' ? account.encryptionMode : null;
            },
            readMachineAdmission: (machineId) => {
                admissionReads += 1;
                return resolveMachineAdmission({ actorAccountId: owner.id, machineId });
            },
        });
        const send = getSocketHandler(socket, MACHINE_LIVE_STREAM_SOCKET_EVENT);
        const envelope = { v: 1, sourceMachineId: source.id, targetMachineId: target.id } as const;
        const start = () => {
            const currentPayload = { ...payload, streamId };
            return send({ ...envelope, message: { kind: 'start', startRequest: {
                v: 1, streamId, streamFamily: 'screen', routeKind: 'server_relay', sourceMachineId: source.id, targetMachineId: target.id,
                ...caps, authorization: { ...authorization, payload: currentPayload, signature: { ...authorization.signature,
                    valueBase64Url: Buffer.from(signMlDsa65(Buffer.from(createMachineLiveStreamRelayAuthorizationSigningInputV1(currentPayload), 'utf8'), key.secretKey)).toString('base64url'),
                } },
            } } });
        };
        try {
            await start();
            const frame = (sequence: number) => ({ ...envelope, message: { kind: 'frame', frame: {
                v: 1, streamId, sequence, timestampMs: 1000, payloadKind: 'image_keyframe', payloadEncoding: 'binary_base64',
                payload: { t: 'plain', v: Buffer.from('abc').toString('base64') }, payloadSizeBytes: 3,
            } } });
            await send(frame(1));
            expect(forwarded).toContainEqual(expect.objectContaining({ message: expect.objectContaining({ kind: 'frame' }) }));
            // Distinct source and target: START reads each Machine once; frames and
            // ACKs after admission perform no further permission reads.
            expect(admissionReads).toBe(2);
            for (let sequence = 2; sequence <= 5; sequence += 1) await send(frame(sequence));
            await send({ ...envelope, message: { kind: 'control', control: { v: 1, streamId, kind: 'ack', nextSequence: 6 } } });
            expect(admissionReads).toBe(2);
            if (transition === 'recipient-replacement-before-new-start') {
                await send({ ...envelope, message: { kind: 'control', control: { v: 1, streamId, kind: 'stop', reasonCode: 'test' } } });
                const installationId = randomUUID();
                await db.machine.update({ where: { id: target.id }, data: { installationId } });
                recipientInstallations.add(installationId);
                streamId = randomUUID();
                await start();
                deliveredFrames.length = 0;
                await send(frame(1));
                expect(deliveredFrames).toEqual([installationId]);
                return;
            }
            // Withdrawal reaches the open stream through the canonical committed
            // access-loss producer, not through a per-frame permission read.
            const withdrawn = transition === 'target-revoke' ? target.id : source.id;
            if (transition === 'installation-replacement') {
                await db.machine.update({ where: { id: source.id }, data: { installationId: randomUUID() } });
                eventRouter.disconnectMachineAndSessionSockets({ accountId: owner.id, machineId: source.id, sessionBindings: [] });
            } else {
                expect(await inTx(tx => revokeMachineInTx(tx, { accountId: owner.id, machineId: withdrawn }))).toMatchObject({ ok: true });
            }
            expect(forwarded).toContainEqual(expect.objectContaining({ message: { kind: 'control',
                control: expect.objectContaining({ kind: 'stop', streamId, reasonCode: 'machine_unavailable' }) } }));
            forwarded.length = 0;
            await send(frame(6));
            expect(forwarded).not.toContainEqual(expect.objectContaining({ message: expect.objectContaining({ kind: 'frame' }) }));
        } finally {
            await getSocketHandler(socket, 'disconnect')();
        }
    });
});
