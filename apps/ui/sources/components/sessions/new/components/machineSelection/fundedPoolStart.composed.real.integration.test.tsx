import 'fake-indexeddb/auto';
import { randomUUID } from 'node:crypto';
import * as React from 'react';
import tweetnacl from 'tweetnacl';
import { deriveAccountXWingDraft11PublicKey } from '@happier-dev/protocol/crypto/xWingDraft11';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { sealOwnResourceDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { deriveAccountMachineKeyFromRecoverySecret } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { sealManagedMachinePresetContentV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION } from '@happier-dev/protocol/clientCompatibility/accountStoredContentCompatibilityV1';

import { createDeferred, flushHookEffects, renderScreen } from '@/dev/testkit';
import { CLOUD_COMPUTER_OFFER_PATH_V1 } from '@happier-dev/protocol/machines/managed/homeComputeV1';
import { createPlainManagedMachinePresetFixture } from '@/dev/testkit/fixtures/machineProvisionerFixtures';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { publishMachineActivityForTest } from '@/dev/testkit/harness/machinePresence';
import { createServedHomeAccountToken, serveActionHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { buildManagedMachineAcquireInput } from '@/components/settings/machines/managed/managedMachineCreation';
import { readNewSessionDraftFromRepository, writeNewSessionDraftToRepository } from '@/components/sessions/composer/newSessionDraftRepositoryAdapter';
import * as machineVitalsRpc from '@/sync/domains/machines/resources/machineRpc';
import { machineResourceStore } from '@/sync/domains/machines/resources/machineResourceStore';
import { MachineVitalsSnapshotV1Schema } from '@happier-dev/protocol/machines/vitals/machineVitalsRpcV1';
import { refreshMachinePools, resolveMachinePool } from '@/sync/ops/machinePools';
import { storage } from '@/sync/domains/state/storage';
import { readMachinePresetsSnapshot } from '@/sync/engine/machines/machinePresetsResource';
import { t } from '@/text';
import { prepareSessionDraftPersistenceStorage } from '@/sync/ops/sessionDrafts/sessionDraftPersistenceStorage';
import { reloadSessionDraftFromLocalPersistence } from '@/sync/ops/sessionDrafts/sessionDraftRepository';
import { useMachinePoolSelection } from '@/components/sessions/new/hooks/machines/useMachinePoolSelection';
import { NewSessionMachineSelectionContent } from '../NewSessionMachineSelectionContent';
import type { ManagedMachineUse } from './managedMachineSelection';
import { createAuthenticatedTestApp } from '../../../../../../../server/sources/app/api/testkit/sqliteFastify';
import { registerMachinePresetRoutes } from '../../../../../../../server/sources/app/api/routes/machines/managed/registerMachinePresetRoutes';
import { registerMachinePoolRoutes } from '../../../../../../../server/sources/app/api/routes/machines/pools/registerMachinePoolRoutes';
import { registerManagedMachineRoutes } from '../../../../../../../server/sources/app/machines/managed/managedRoutes';
import { homeGuestCliEnv } from '../../../../../../../server/sources/app/workers/hostedE2bWeb.testkit';
import { db } from '../../../../../../../server/sources/storage/db';
import { createLightSqliteHarness, type LightSqliteHarness } from '../../../../../../../server/sources/testkit/lightSqliteHarness';
import { plainPrivateLabel, prepareCurrentE2eePrivateLabelForAccount } from '../../../../../../../server/sources/testkit/privateLabelFixture';
import { createSignedAccountContentBinding, enrollE2eeFixtureAccount } from '../../../../../../../server/sources/testkit/accountEncryption';
import { inReadSnapshot } from '../../../../../../../server/sources/storage/inTx';
import { readSavedSecretAudienceRecipientEnvelopeCensusInTx } from '../../../../../../../server/sources/app/encryption/savedSecretRecipientEnvelopeCensus';
import { registerAccountEncryptionRoutes } from '../../../../../../../server/sources/app/api/routes/account/registerAccountEncryptionRoutes';
import { readManagedEnrollmentAccessInTx } from '../../../../../../../server/sources/app/machines/managed/restrictedControllerEnrollment';
import { resolveSandboxResourceTier } from '../../../../../../../server/sources/app/sandboxes/sandboxLedger';

vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('@legendapp/list/react-native', async () =>
    (await import('@/dev/testkit/mocks/legendList')).createLegendListModuleMock({ renderItems: true }));

const homeId = `srv_${'h'.repeat(32)}`;
const serverUrl = 'https://funded-pool.test';
let database: LightSqliteHarness;

beforeAll(async () => {
    await prepareSessionDraftPersistenceStorage();
    database = await createLightSqliteHarness({ tempDirPrefix: 'happier-funded-pool-', initAuth: true, initEncrypt: true,
        env: {
            ...homeGuestCliEnv(),
            HAPPIER_SERVER_IDENTITY_ID: homeId,
            HAPPIER_CANONICAL_SERVER_URL: serverUrl,
            HAPPIER_PUBLIC_SERVER_URL: serverUrl,
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
            HAPPIER_PLANS__CONFIG: 'cloud',
            HAPPIER_COMPUTE_PROVIDERS: JSON.stringify([{ id: 'fixture', state: 'active', provider: { pluginId: 'happier.machine.e2b', localId: 'e2b' } }]),
            HAPPIER_COMPUTE_PROVIDER_KEYS: JSON.stringify({ fixture: 'unused-fixture' }),
        },
    });
}, 120_000);
afterAll(async () => { await database?.close(); });

it.each([
    { supportsHint: true, source: 'Guard' },
    { supportsHint: false, source: 'Guard' },
    { supportsHint: true, source: 'CPU' },
])('uses the App $source hint in real placement when accepted by the Home ($supportsHint)', async ({ supportsHint, source }) => {
    const { id: accountId } = await db.account.create({ data: { encryptionMode: 'plain' } });
    const busy = (await db.machine.create({ data: { id: randomUUID(), accountId, metadata: '{}' } })).id;
    const calm = (await db.machine.create({ data: { id: randomUUID(), accountId, metadata: '{}' } })).id;
    const unrelated = randomUUID();
    const poolId = randomUUID();
    const app = createAuthenticatedTestApp();
    registerMachinePoolRoutes(app, { io: { in: () => ({ fetchSockets: async () => [busy, calm].map(machineId =>
        ({ data: { clientType: 'machine-scoped', userId: accountId, machineId } })) }) } });
    await app.ready();
    const inject = (url: string, payload: object, accept?: string) => app.inject({ method: 'POST', url, payload, headers: {
        'x-test-user-id': accountId, 'x-happier-account-stored-content-protocol': String(CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION),
        ...(accept ? { accept } : {}),
    } });
    const home = await serveActionHomes({
        homes: [{ key: 'pool', serverUrl: `https://${supportsHint ? 'new' : 'old'}-pressure-pool.test`, accountId, currentAccount: true }],
        route: async request => {
            if (request.path === '/v1/features' || request.path === '/v1/features/authenticated') return Response.json({
                features: { machines: { enabled: true, pools: { enabled: true } } },
                ...(supportsHint ? { capabilities: { machines: { poolSessionPlacement: { protocolVersions: [1] } } } } : {}),
            });
            if (request.method !== 'POST' || !request.path.startsWith('/v1/machines/pools/')) return undefined;
            if (!supportsHint && request.path.endsWith('/resolve') && Object.hasOwn(request.body as object, 'busyMachineIds')) {
                return Response.json({ code: 'invalid_request' }, { status: 400 });
            }
            const response = await inject(request.path, request.body as object, request.headers.get('accept') ?? undefined);
            return new Response(response.body, { status: response.statusCode, headers: { 'Content-Type': 'application/json' } });
        },
    });
    const vitalsTransport = source === 'CPU' ? vi.spyOn(machineVitalsRpc, 'fetchMachineVitalsViaMachineRpc').mockImplementation(async ({ machineId }) => ({
        ok: true, value: MachineVitalsSnapshotV1Schema.parse({ state: 'reporting', sample: {
            v: 1, sampledAt: Date.now(), intervalMs: 15_000, cpu: { reported: true, busyPct: machineId === busy ? 90 : 20 },
            memory: { reported: true, totalBytes: 100, availableBytes: 80, usedBytes: 20, pressure: { level: 'calm', source: 'psi' } },
            disk: { reported: true, volumes: [] }, network: { reported: true, rxBps: 0, txBps: 0 },
        }, series5m: { cpu: [], memory: [], networkRx: [], networkTx: [] } }),
    })) : undefined;
    try {
        const created = await inject('/v1/machines/pools/create', { poolId, name: plainPrivateLabel('Builders'),
            ...(source === 'CPU' ? { maximumCpuBusyPercent: 75 } : {}), members: [
            { machineId: busy, priorityTier: 0, enabled: true }, { machineId: calm, priorityTier: 1, enabled: true },
        ] });
        expect(created.statusCode, created.body).toBe(200);
        const serverId = home.homes.pool!.id;
        const resources = (state: 'sustaining' | 'verifying') => ({ v: 1, vitals: { state: 'unavailable', reason: 'reader_failed', since: 1 },
            attention: { level: 'calm', reasons: [] }, guard: { v: 1, keepAwakeHolding: false, episode: { state, since: 1 }, capabilities: {
                memoryPressure: { status: 'available' }, ceiling: { status: 'unavailable', reason: 'not_linux' }, keepAwake: { modes: [] },
            } } } as const);
        const machines = [
            createMachineFixture({ id: busy, active: true, activeAt: Date.now(),
                ...(source === 'Guard' ? { daemonState: { resources: resources('sustaining') } } : {}) }),
            createMachineFixture({ id: calm, active: true, activeAt: Date.now(), daemonState: { resources: resources('verifying') } }),
            createMachineFixture({ id: unrelated, daemonState: { resources: resources('sustaining') } }),
        ];
        if (source === 'CPU') publishMachineActivityForTest(machines);
        storage.getState().applyMachines(machines, false, { sourceServerId: serverId, sourceAccountId: accountId });
        await refreshMachinePools(serverId);
        if (source === 'CPU') {
            await Promise.all([busy, calm].map(machineId => machineResourceStore.read({
                machineId, serverId, expectedAccountId: accountId, view: 'summary',
            })));
        }
        const start = home.requests.length;
        expect(await resolveMachinePool(serverId, { poolId, requestKey: 'one' })).toMatchObject({
            kind: 'resolved', machineId: supportsHint ? calm : busy,
        });
        const requests = home.requests.slice(start).filter(request => request.path.startsWith('/v1/machines/'));
        expect(requests.map(request => request.path)).toEqual(['/v1/machines/pools/resolve']);
        expect(requests[0]!.body).toEqual({ poolId, requestKey: 'one', ...(supportsHint ? { busyMachineIds: [busy] } : {}) });
        if (source === 'CPU') expect(vitalsTransport).toHaveBeenCalledTimes(2);
    } finally {
        vitalsTransport?.mockRestore();
        if (source === 'CPU') machineResourceStore.reset();
        try { await home.dispose(); } finally { await app.close(); }
    }
}, 60_000);

it.each([
    { mode: 'plain', payer: 'personal', otherHome: false },
    { mode: 'plain', payer: 'team', otherHome: false },
    { mode: 'plain', payer: 'team', otherHome: true },
    { mode: 'e2ee', payer: 'personal', otherHome: false, offerState: 'late' },
    { mode: 'e2ee', payer: 'personal', otherHome: false, offerState: 'refused' },
] as const)('chooses a $payer funded Pool on a $mode Account ($offerState offer, other Home: $otherHome)', async scenario => {
    const { mode, payer, otherHome } = scenario;
    const offerState = 'offerState' in scenario ? scenario.offerState : undefined;
    const offerRelease = createDeferred<void>();
    const offerRequested = createDeferred<void>();
    const recoverySecret = mode === 'e2ee' ? tweetnacl.randomBytes(32) : null;
    const binding = recoverySecret ? createSignedAccountContentBinding(
        tweetnacl.box.keyPair.fromSecretKey(deriveAccountMachineKeyFromRecoverySecret(recoverySecret)).publicKey,
        tweetnacl.sign.keyPair.fromSeed(recoverySecret),
    ) : undefined;
    const { id: accountId } = await db.account.create({ data: { ...binding, encryptionMode: mode, plan: 'pro', planSource: 'admin' } });
    if (recoverySecret) await enrollE2eeFixtureAccount(accountId, recoverySecret);
    const team = payer === 'team' ? await db.team.create({ data: { name: 'Paying Team', paidSeats: 2 } }) : null;
    if (team) await db.teamMembership.create({ data: { teamId: team.id, accountId, role: 'member' } });
    const app = createAuthenticatedTestApp();
    const online = new Set<string>();
    registerAccountEncryptionRoutes(app);
    registerMachinePresetRoutes(app);
    registerManagedMachineRoutes(app);
    registerMachinePoolRoutes(app, { io: { in: () => ({ fetchSockets: async () => [...online].map(machineId =>
        ({ data: { clientType: 'machine-scoped', userId: accountId, machineId } })) }) } });
    await app.ready();
    const inject = (method: 'GET' | 'POST', url: string, user: string, payload?: object) => app.inject({ method, url,
        headers: { 'x-test-user-id': user, 'x-happier-account-stored-content-protocol': String(CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION) },
        ...(payload === undefined ? {} : { payload }) });
    const post = (url: string, payload: object) => inject('POST', url, accountId, payload);
    const presetId = randomUUID();
    const otherHomeId = `srv_${'a'.repeat(32)}`;
    const otherAccountId = 'account-on-new-session-home';
    const otherPreset = createPlainManagedMachinePresetFixture({ id: presetId, homeId: otherHomeId, revision: 1,
        name: 'Same preset ID on the wrong Home', owner: { kind: 'account', accountId: otherAccountId },
        launch: { name: 'Wrong box', provider: { pluginId: 'custom.compute', localId: 'vm' }, schemaVersion: 1, choices: {} } });
    const home = await serveActionHomes({
        homes: [{ key: 'pool', serverUrl, serverIdentityId: homeId, accountId, currentAccount: true, accountMode: mode,
            ...(recoverySecret ? { credentials: { token: createServedHomeAccountToken(accountId, true),
                secret: encodeBase64(recoverySecret) } } : { settings: { managedMachineCreationEnabled: true } }) }, ...(otherHome ? [{ key: 'composer',
            serverUrl: 'https://composer-pool.test', serverIdentityId: otherHomeId, accountId: otherAccountId, currentAccount: true,
            settings: { managedMachineCreationEnabled: true } }] : [])],
        route: async request => {
            if (request.path === '/v1/features' || request.path === '/v1/features/authenticated') {
                return Response.json({ features: { machines: { enabled: true, pools: { enabled: true } } } });
            }
            if (request.home === 'composer') {
                if (request.path === '/v1/machines/presets/list') return Response.json({ kind: 'listed', presets: [otherPreset] });
                if (request.path === '/v1/machines/presets/get') return Response.json({ kind: 'found', preset: otherPreset });
                return undefined;
            }
            if (!request.accountId || (request.method !== 'GET' && request.method !== 'POST')) return undefined;
            const response = await inject(request.method, request.url.pathname + request.url.search, request.accountId, request.body as object | undefined);
            if (request.path === CLOUD_COMPUTER_OFFER_PATH_V1) {
                offerRequested.resolve();
                if (offerState === 'late') await offerRelease.promise;
                if (offerState === 'refused' && response.statusCode === 200) {
                    return Response.json({ ...response.json(), encryptedStartReady: false });
                }
            }
            return new Response(response.body, { status: response.statusCode, headers: { 'Content-Type': 'application/json' } });
        },
    });
    const serverId = home.homes.pool!.id;
    const selectedServerId = otherHome ? home.homes.composer!.id : serverId;
    const selectedHomeId = otherHome ? otherHomeId : homeId;
    const scope = { accountId, serverId };
    try {
        const funding = { kind: 'home', size: team ? 'standard' : 'small', ...(team ? { teamId: team.id } : {}) } as const;
        const content = { v: 1, name: 'Cloud box', funding } as const;
        const contentRoot = recoverySecret ? deriveAccountContentRootV2(recoverySecret) : null;
        const stored = contentRoot
            ? await sealManagedMachinePresetContentV1({ mode: 'e2ee', presetId, homeId, content, randomBytes: tweetnacl.randomBytes,
                actor: { accountId, readXWingPublicKey: () => deriveAccountXWingDraft11PublicKey(contentRoot),
                    sealOwnDataKey: async dataKey => encodeBase64(sealOwnResourceDataKeyEnvelopeV1({
                        contentRoot, purpose: 'machine-preset', dataKey, randomBytes: tweetnacl.randomBytes,
                })) },
                recipientCensus: (await inReadSnapshot(tx => readSavedSecretAudienceRecipientEnvelopeCensusInTx(tx, {
                    ownerAccountId: accountId,
                }))).recipients })
            : sealManagedMachinePresetContentV1({ mode: 'plain', presetId, content });
        const saved = await post('/v1/machines/presets/create', { homeId, id: presetId, owner: { kind: 'account', accountId },
            contentEncryptionMode: mode, ...stored });
        expect(saved.statusCode, saved.body).toBe(200);
        const createPool = async (name: string) => {
            const poolId = randomUUID();
            const label = mode === 'e2ee' ? await prepareCurrentE2eePrivateLabelForAccount(accountId,
                { entity: 'machine_pool', field: 'name', id: poolId }, name) : plainPrivateLabel(name);
            const result = await post('/v1/machines/pools/create', { poolId, name: label,
                members: [{ presetId, priorityTier: 0, enabled: true, maximumMachines: 1, sessionsPerMachine: 1 }] });
            expect(result.statusCode, result.body).toBe(200);
            return result.json<{ pool: { id: string } }>().pool.id;
        };
        const [buildPool, testPool] = await Promise.all([createPool('Build'), createPool('Test')]);
        const groups = [{ serverId, serverName: 'Pool Home', machines: [], loading: false, signedOut: false }];
        const poolGroups = [{ serverId, serverName: 'Pool Home', accountId, pools: await refreshMachinePools(serverId) }];
        const none: readonly never[] = [];
        const noop = () => {};
        const choose = async (poolId: string) => {
            const draftId = randomUUID();
            const chosen = vi.fn<ManagedMachineUse>();
            const dismiss = vi.fn();
            let status: ReturnType<typeof useMachinePoolSelection>['status'];
            function Picker() {
                const pool = useMachinePoolSelection({ requestKey: draftId, onResolved: noop });
                status = pool.status;
                return <NewSessionMachineSelectionContent groups={groups} poolGroups={poolGroups} selectedMachine={null}
                    selectedServerId={selectedServerId} onSelectMachine={noop} onSelectScopedMachine={noop} recentMachines={none} favoriteMachines={none}
                    onSelectPool={pool.selectPool} poolSelectionStatus={pool.status} onDismissPoolSelection={() => { dismiss(); pool.cancelPendingSelection(); }}
                    onSelectManagedMachine={chosen} testIdPrefix="funded" maxHeight={400} showSearch={false} />;
            }
            const screen = await renderScreen(<Picker />);
            try {
                const presetRows = () => screen.findAll(node => typeof node.props.testID === 'string'
                    && node.props.testID.startsWith(`funded-managed-machine:${selectedHomeId}:preset:${presetId}:`));
                if (team && !otherHome) {
                    const genericOffer = () => screen.find(node =>
                        node.props.testID === `funded-managed-machine:${homeId}:cloud:${team.id}`);
                    await vi.waitFor(() => expect(genericOffer()).not.toBeNull());
                    expect(presetRows()).toHaveLength(0);
                } else if (mode === 'plain') {
                    await vi.waitFor(() => expect(presetRows().length).toBeGreaterThan(0));
                }
                const delayOffer = offerState === 'late' && poolId === buildPool;
                if (delayOffer) {
                    await offerRequested.promise;
                    await vi.waitFor(() => {
                        expect(readMachinePresetsSnapshot(serverId, homeId, accountId).value)
                            .toContainEqual(expect.objectContaining({ id: presetId, name: 'Cloud box' }));
                    });
                }
                await screen.pressByTestIdAsync(`funded-pool-option:${serverId}:${poolId}`);
                if (delayOffer) {
                    await vi.waitFor(() => {
                        if (chosen.mock.calls.length > 0) return;
                        expect(status?.kind).toBe('start_preset');
                    });
                    await flushHookEffects();
                    expect(chosen).not.toHaveBeenCalled();
                    expect(screen.getTextContent()).toContain(t('machinePools.resolvingTarget'));
                    expect(dismiss).not.toHaveBeenCalled();
                    offerRelease.resolve();
                }
                if (offerState === 'refused') {
                    await vi.waitFor(() => {
                        if (chosen.mock.calls.length > 0) return;
                        expect(screen.getTextContent()).toContain(t('machinePools.resolveFailed'));
                    });
                    expect(chosen).not.toHaveBeenCalled();
                    expect(dismiss).not.toHaveBeenCalled();
                    return null;
                }
                await vi.waitFor(() => expect(dismiss).toHaveBeenCalledOnce());
                expect(chosen).toHaveBeenCalledOnce();
                const managedMachineSelection = chosen.mock.calls[0]![0];
                expect(chosen.mock.calls[0]![2]).toBe(serverId);
                expect(managedMachineSelection.selection).toMatchObject({ homeId, id: presetId, poolId });
                writeNewSessionDraftToRepository({ scope, draftId, draft: {
                    input: 'Build', agentType: 'codex', selectedMachineId: null, selectedPath: null, selectedProfileId: null,
                    selectedSecretId: null, acpSessionModeId: null, permissionMode: 'default', updatedAt: 1, managedMachineSelection,
                } });
            } finally { await screen.unmount(); }
            await reloadSessionDraftFromLocalPersistence({ scope, address: { kind: 'newSession', draftId } });
            const draft = readNewSessionDraftFromRepository({ scope, draftId })?.managedMachineSelection;
            if (!draft) throw new Error('Expected the selected machine in the reloaded draft');
            const input = buildManagedMachineAcquireInput(draft);
            if (!input) throw new Error('Expected the reloaded draft to produce acquire input');
            return input;
        };
        const start = async (input: NonNullable<Awaited<ReturnType<typeof choose>>>, pressed = true) => {
            const requestId = randomUUID();
            const originalActionEnvelope = { v: 1 as const, requestId, input: JSON.parse(JSON.stringify(input)) };
            return post('/v1/machines/managed/controller/admit', {
                input, requestId, continuationPresent: false, ...(pressed ? { originalActionEnvelope } : {}),
                requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(originalActionEnvelope),
            });
        };
        const assertStart = async (reply: Awaited<ReturnType<typeof start>>, poolId: string) => {
            expect(reply.statusCode, reply.body).toBe(200);
            const { id } = reply.json<{ machine: { id: string } }>().machine;
            const row = await db.managedMachine.findUniqueOrThrow({ where: { id } });
            expect(row).toMatchObject({ machinePoolId: poolId, presetId });
            if (mode === 'e2ee') {
                expect(await inReadSnapshot(tx => readManagedEnrollmentAccessInTx(tx, row))).toMatchObject({
                    accessClass: 'restricted', controllerPairingAllowed: false, unattendedSignIn: null,
                });
            }
            const lease = await db.hostedSandboxLease.findUniqueOrThrow({ where: { managedMachineId: id } });
            expect(lease).toMatchObject({ accountId, teamId: team?.id ?? null, resourceTier: resolveSandboxResourceTier(funding.size), status: 'reserved' });
            expect(lease.includedReservedCredits).toBeGreaterThan(0);
            return id;
        };

        const buildInput = await choose(buildPool);
        if (offerState === 'refused') {
            expect(buildInput).toBeNull();
            return;
        }
        if (!buildInput) throw new Error('Expected the Build Pool to provide acquire input');
        if (mode === 'e2ee') {
            expect((await start(buildInput, false)).json()).toMatchObject({ code: 'acquisition_disabled' });
        }
        const buildId = await assertStart(await start(buildInput), buildPool);
        // The vendor/daemon boundary reports a ready computer for Build. No hosted worker is started.
        const ready = await db.machine.create({ data: { id: randomUUID(), accountId, metadata: '{}', active: true,
            ...(mode === 'e2ee' ? { accessClass: 'restricted' } : {}) } });
        await db.managedMachine.update({ where: { id: buildId }, data: { enrolledMachineId: ready.id, creationState: 'active', allocation: 'bound',
            observation: { observedAt: 1, availability: 'present', power: 'running', storage: 'retained' } } });
        online.add(ready.id);
        const resolve = (poolId: string) => post('/v1/machines/pools/resolve', { poolId, requestKey: randomUUID() });
        expect((await resolve(buildPool)).json()).toMatchObject(mode === 'e2ee'
            ? { kind: 'unavailable', reason: 'maximum_reached' }
            : { kind: 'resolved', machineId: ready.id });

        const testInput = await choose(testPool);
        if (!testInput) throw new Error('Expected the Test Pool to provide acquire input');
        const testId = await assertStart(await start(testInput), testPool);
        expect(testId).not.toBe(buildId);
        expect((await resolve(testPool)).json()).toMatchObject({ kind: 'unavailable', reason: 'maximum_reached' });
        expect((await start(testInput)).json()).toMatchObject({ code: 'preset_limit_reached' });
        expect(await db.hostedSandboxLease.count({ where: { accountId } })).toBe(2);
    } finally {
        offerRelease.resolve();
        try { await home.dispose(); } finally { await app.close(); }
    }
}, 60_000);
