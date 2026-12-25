import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { afterAll, beforeAll, expect, it, onTestFinished } from 'vitest';
import { PENDING_INPUT_PROTOCOL_VERSION_V5 } from '@happier-dev/protocol/clientCompatibility/primitives';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';
import { resolveSessionAutoResumeAdmissionV1, writeSessionExplicitStopV1ToMetadata } from '@happier-dev/protocol/sessions/metadata/sessionExplicitStopV1';

import { sessionPendingRoutes } from '../../../../../server/sources/app/api/routes/session/pendingRoutes';
import { sessionRoutes } from '../../../../../server/sources/app/api/routes/session/sessionRoutes';
import { machinesRoutes } from '../../../../../server/sources/app/api/routes/machines/machinesRoutes';
import { registerAccountEncryptionRoutes } from '../../../../../server/sources/app/api/routes/account/registerAccountEncryptionRoutes';
import { createAuthenticatedTestApp } from '../../../../../server/sources/app/api/testkit/sqliteFastify';
import { db } from '../../../../../server/sources/storage/db';
import { createAccountTokenForTests, createLightSqliteHarness, type LightSqliteHarness } from '../../../../../server/sources/testkit/lightSqliteHarness';
import { runWithServerHttpBaseUrl } from '../../../../../cli/src/api/client/serverHttpBaseUrl';
import { activatePendingInactiveSession } from '../../../../../cli/src/daemon/sessions/activatePendingInactiveSession';
import { recoverPendingSessionActivations } from '../../../../../cli/src/daemon/sessions/pendingSessionActivationRecovery';
import { buildSessionMetadataEnvelopeCreateFields } from '../../../../../cli/src/session/metadata/buildSessionMetadataEnvelopeCreateFields';
import { createTestMetadata } from '../../../../../cli/src/testkit/backends/sessionMetadata';
import { installAxiosFastifyAdapter } from '../../../../../cli/src/testkit/http/axiosAdapter';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { serveActionHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';

const homeId = 'srv_01234567890123456789012345678901';
let database: LightSqliteHarness;
beforeAll(async () => {
    database = await createLightSqliteHarness({ tempDirPrefix: 'happier-browser-wake-', initAuth: true, initEncrypt: true,
        env: { AUTH_REQUIRED_LOGIN_PROVIDERS: '', HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional', HAPPIER_SERVER_IDENTITY_ID: homeId } });
});
afterAll(async () => { if (database) await database.close(); });

it.each([
    { entry: 'composer', policy: 'when_available', starts: true },
    { entry: 'composer', policy: 'online_only', starts: false },
    { entry: 'composer', policy: 'manual', starts: false },
    { entry: 'another sign-in', policy: 'when_available', starts: true },
] as const)('handles $entry after Stop and offline reconnect ($policy)', async ({ entry, policy, starts }) => {
    const account = await db.account.create({ data: { encryptionMode: 'plain' } });
    const firstToken = await createAccountTokenForTests(account.id, { kind: 'account', authority: 'present_user', signIn: 'new' });
    const machine = await db.machine.create({ data: { id: randomUUID(), accountId: account.id, active: false,
        lastActiveAt: new Date(), installationId: randomUUID(), metadata: encodePlainMachineStoredContent({
            host: 'browser-wake', platform: 'linux', happyCliVersion: 'test', homeDir: tmpdir(), happyHomeDir: tmpdir(),
        }), dataEncryptionKey: Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64'),
        operationProtocolCapabilitiesRevision: 1, operationProtocolCapabilities: { sessionInputAdmission: { protocolVersions: [1, 2, 3] } } } });
    const metadata = writeSessionExplicitStopV1ToMetadata(createTestMetadata({ machineId: machine.id, path: tmpdir() }),
        { v: 1, cause: 'explicit_stop', requestId: 'stopped-before-send', requestedAtMs: Date.now() - 1 });
    const stored = buildSessionMetadataEnvelopeCreateFields({ writePolicy: admitAccountWritePolicy({ mode: 'plain', accountScopedWriteV2At: null }),
        credentials: { token: 'unused', encryption: null }, accountEncryptionMode: 'plain', storedContentMode: 'plain', metadata, agentState: null });
    const session = await db.session.create({ data: { accountId: account.id, tag: randomUUID(), encryptionMode: 'plain', active: false,
        lastActiveAt: new Date(), metadataLayoutVersion: stored.metadataLayoutVersion, metadata: stored.sharedMetadata.ciphertext,
        ownerMetadata: JSON.stringify(stored.ownerMetadata), agentState: stored.agentState } });
    await db.accessKey.create({ data: { accountId: account.id, sessionId: session.id, machineId: machine.id, data: 'test-key' } });
    await db.session.update({ where: { id: session.id }, data: { runtimeMachineTarget: {
        homeId, accountId: account.id, sessionId: session.id, machineId: machine.id, installationId: machine.installationId!,
    } } });
    const token = entry === 'another sign-in'
        ? await createAccountTokenForTests(account.id, { kind: 'account', authority: 'present_user', signIn: 'new' })
        : firstToken;
    const daemonToken = await createAccountTokenForTests(account.id, { kind: 'terminal', authority: 'account_automation' });
    const app = createAuthenticatedTestApp({ authentication: 'real' });
    sessionRoutes(app);
    sessionPendingRoutes(app);
    machinesRoutes(app);
    registerAccountEncryptionRoutes(app);
    await app.ready();
    onTestFinished(() => app.close());
    const origin = `https://${account.id}.browser-wake.test`;
    const homes = await serveActionHomes({ homes: [{ key: 'home', serverUrl: origin, serverIdentityId: homeId, accountId: account.id,
        accountMode: 'plain', currentAccount: true, credentials: { token }, settings: { sessionInactiveResumePolicy: policy } }], route: async request => {
        if (request.url.pathname === '/v1/features' || request.url.pathname === '/v1/features/authenticated') {
            const features = createRootLayoutFeaturesResponse();
            features.capabilities.session.pendingInput = { protocolVersion: PENDING_INPUT_PROTOCOL_VERSION_V5 };
            return Response.json(features);
        }
        // The sender closes before its separate metadata update reaches Home. Only the persisted input can release Stop.
        if (request.method === 'PATCH' && request.url.pathname === `/v2/sessions/${session.id}`) return Response.json({}, { status: 503 });
        const response = await app.inject({ method: request.method, url: request.url.pathname + request.url.search,
            headers: Object.fromEntries(request.headers), ...(request.body === undefined ? {} : { payload: request.body }) });
        return new Response(response.body, { status: response.statusCode, headers: { 'Content-Type': 'application/json' } });
    } });
    try {
        const serverId = homes.homes.home!.id;
        await publishMachineInventoryForTest({ serverId, accountId: account.id }, [createMachineFixture({ id: machine.id,
            active: false, activeAt: Date.now(), presenceProtocolVersion: 1, storageMode: 'plain', dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER })]);
        const { sync } = await import('@/sync/sync');
        await sync.submitMessage(session.id, 'Go on', undefined, undefined, { serverId, localId: 'after-stop' });
    } finally {
        await homes.dispose();
    }
    const restoreTransport = installAxiosFastifyAdapter({ app, origin });
    const resumed: Array<{ sessionId: string | undefined; personMessageAt: number | undefined }> = [];
    try {
        const queued = await db.sessionPendingMessage.findMany({ where: { sessionId: session.id, status: 'queued' },
            select: { localId: true, createdAt: true } });
        expect(queued).toEqual([{ localId: 'after-stop', createdAt: expect.any(Date) }]);
        await db.machine.update({ where: { id: machine.id }, data: { active: true, lastActiveAt: new Date() } });
        await runWithServerHttpBaseUrl(origin, () => recoverPendingSessionActivations({
            token: daemonToken, warn: (_message, _input, error) => { throw error; },
            activate: async input => {
                const outcome = await activatePendingInactiveSession({ ...input, credentials: { token: daemonToken, encryption: null },
                    machineId: machine.id, spawnSessionForInternalResume: async (options, activation) => {
                        expect(resolveSessionAutoResumeAdmissionV1({ metadata, machineAvailable: true, authorityAvailable: true,
                            personMessageAt: activation?.personMessageAt })).toBe('eligible');
                        resumed.push({ sessionId: options.existingSessionId, personMessageAt: activation?.personMessageAt });
                        return { type: 'success', sessionId: session.id };
                    },
                });
                expect(outcome).toEqual({ status: 'activated' });
            },
        }));
        expect(resumed).toEqual(starts ? [{ sessionId: session.id, personMessageAt: queued[0]!.createdAt.getTime() }] : []);
    } finally {
        restoreTransport();
    }
});
