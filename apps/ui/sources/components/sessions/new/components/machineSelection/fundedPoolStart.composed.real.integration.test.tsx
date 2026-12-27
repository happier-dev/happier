import 'fake-indexeddb/auto';
import { randomUUID } from 'node:crypto';
import * as React from 'react';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION } from '@happier-dev/protocol/clientCompatibility/accountStoredContentCompatibilityV1';

import { renderScreen } from '@/dev/testkit';
import { createPlainManagedMachinePresetFixture } from '@/dev/testkit/fixtures/machineProvisionerFixtures';
import { serveActionHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { buildManagedMachineAcquireInput } from '@/components/settings/machines/managed/managedMachineCreation';
import { readNewSessionDraftFromRepository, writeNewSessionDraftToRepository } from '@/components/sessions/composer/newSessionDraftRepositoryAdapter';
import { refreshMachinePools } from '@/sync/ops/machinePools';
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
import { plainPrivateLabel } from '../../../../../../../server/sources/testkit/privateLabelFixture';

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
    { payer: 'personal', otherHome: false },
    { payer: 'team', otherHome: false },
    { payer: 'team', otherHome: true },
] as const)('starts a $payer Preset through each Pool and reloads the draft (other Home: $otherHome)', async ({ payer, otherHome }) => {
    const { id: accountId } = await db.account.create({ data: { encryptionMode: 'plain', plan: 'pro', planSource: 'admin' } });
    const team = payer === 'team' ? await db.team.create({ data: { name: 'Paying Team', paidSeats: 2 } }) : null;
    if (team) await db.teamMembership.create({ data: { teamId: team.id, accountId, role: 'member' } });
    const app = createAuthenticatedTestApp();
    const online = new Set<string>();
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
        homes: [{ key: 'pool', serverUrl, serverIdentityId: homeId, accountId, currentAccount: true,
            settings: { managedMachineCreationEnabled: true } }, ...(otherHome ? [{ key: 'composer',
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
            const response = await inject(request.method, request.path, request.accountId, request.body as object | undefined);
            return new Response(response.body, { status: response.statusCode, headers: { 'Content-Type': 'application/json' } });
        },
    });
    const serverId = home.homes.pool!.id;
    const selectedServerId = otherHome ? home.homes.composer!.id : serverId;
    const selectedHomeId = otherHome ? otherHomeId : homeId;
    const scope = { accountId, serverId };
    try {
        const funding = { kind: 'home', size: 'small', ...(team ? { teamId: team.id } : {}) };
        const saved = await post('/v1/machines/presets/create', { homeId, id: presetId, owner: { kind: 'account', accountId },
            contentEncryptionMode: 'plain', content: { t: 'plain', v: { v: 1, name: 'Cloud box', funding } }, recipients: [] });
        expect(saved.statusCode, saved.body).toBe(200);
        const createPool = async (name: string) => {
            const result = await post('/v1/machines/pools/create', { poolId: randomUUID(), name: plainPrivateLabel(name),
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
            function Picker() {
                const pool = useMachinePoolSelection({ requestKey: draftId, onResolved: noop });
                return <NewSessionMachineSelectionContent groups={groups} poolGroups={poolGroups} selectedMachine={null}
                    selectedServerId={selectedServerId} onSelectMachine={noop} onSelectScopedMachine={noop} recentMachines={none} favoriteMachines={none}
                    onSelectPool={pool.selectPool} poolSelectionStatus={pool.status} onDismissPoolSelection={pool.cancelPendingSelection}
                    onSelectManagedMachine={chosen} testIdPrefix="funded" maxHeight={400} showSearch={false} />;
            }
            const screen = await renderScreen(<Picker />);
            try {
                const presetRow = () => screen.find(node => typeof node.props.testID === 'string'
                    && node.props.testID.startsWith(`funded-managed-machine:${selectedHomeId}:preset:${presetId}:`));
                await vi.waitFor(() => expect(presetRow()).not.toBeNull());
                await screen.pressByTestIdAsync(`funded-pool-option:${serverId}:${poolId}`);
                await vi.waitFor(() => expect(chosen).toHaveBeenCalledOnce());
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
        const start = async (input: Awaited<ReturnType<typeof choose>>) => {
            const requestId = randomUUID();
            const originalActionEnvelope = { v: 1 as const, requestId, input: JSON.parse(JSON.stringify(input)) };
            return post('/v1/machines/managed/controller/admit', {
                input, requestId, continuationPresent: false, originalActionEnvelope,
                requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(originalActionEnvelope),
            });
        };
        const assertStart = async (reply: Awaited<ReturnType<typeof start>>, poolId: string) => {
            expect(reply.statusCode, reply.body).toBe(200);
            const { id } = reply.json<{ machine: { id: string } }>().machine;
            expect(await db.managedMachine.findUniqueOrThrow({ where: { id } })).toMatchObject({ machinePoolId: poolId, presetId });
            const lease = await db.hostedSandboxLease.findUniqueOrThrow({ where: { managedMachineId: id } });
            expect(lease).toMatchObject({ accountId, teamId: team?.id ?? null, status: 'reserved' });
            expect(lease.includedReservedCredits).toBeGreaterThan(0);
            return id;
        };

        const buildId = await assertStart(await start(await choose(buildPool)), buildPool);
        // The vendor/daemon boundary reports a ready computer for Build. No hosted worker is started.
        const ready = await db.machine.create({ data: { id: randomUUID(), accountId, metadata: '{}', active: true } });
        await db.managedMachine.update({ where: { id: buildId }, data: { enrolledMachineId: ready.id, creationState: 'active', allocation: 'bound',
            observation: { observedAt: 1, availability: 'present', power: 'running', storage: 'retained' } } });
        online.add(ready.id);
        const resolve = (poolId: string) => post('/v1/machines/pools/resolve', { poolId, requestKey: randomUUID() });
        expect((await resolve(buildPool)).json()).toMatchObject({ kind: 'resolved', machineId: ready.id });

        const testInput = await choose(testPool);
        const testId = await assertStart(await start(testInput), testPool);
        expect(testId).not.toBe(buildId);
        expect((await resolve(testPool)).json()).toMatchObject({ kind: 'unavailable', reason: 'maximum_reached' });
        expect((await start(testInput)).json()).toMatchObject({ code: 'preset_limit_reached' });
        expect(await db.hostedSandboxLease.count({ where: { accountId } })).toBe(2);
    } finally {
        try { await home.dispose(); } finally { await app.close(); }
    }
}, 60_000);
