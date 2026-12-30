import 'fake-indexeddb/auto';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { SessionMetadataOwnerPatchV1Schema, SessionMetadataTuplePatchSuccessV1Schema } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { afterEach, expect, it, onTestFinished, vi } from 'vitest';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { PROMPT_LIBRARY_ROWS_ROUTE_V1 } from '@happier-dev/protocol/prompts/library/promptLibraryRowsV1';
import { BUILT_IN_ROLES_V1 } from '@happier-dev/protocol/prompts/roles/builtInRolesV1';
import { readSessionRolesV1, snapshotSessionRolesAtSpawnV1 } from '@happier-dev/protocol/prompts/roles/sessionRolesSnapshot';
import { bindExternalActionExecutionAuthorizationHttpPathV1, ExternalActionExecutionAuthorizationRequestV1Schema, ExternalActionRequestEnvelopeSchema } from '@happier-dev/protocol/actions/externalActionApi';
import { SessionCreationKeyV1Schema } from '@happier-dev/protocol/sessions/creation/sessionCreationIdentityV1';
import { computeSessionKeyDigestV1, createSessionOwnerMetadataV1, sealSessionOwnerMetadataEnvelopeV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1';
import { renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { createSealingLegacyAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createAccountTokenForTests } from '@/dev/testkit/fixtures/accountToken';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createHydratedPlainMachineFixture, createMachineMetadataFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createPlainSessionCurrentProjectionRecordFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { answerExternalActionAccountForHome } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createPromptLibraryCatalogBoundary } from '@/dev/testkit/harness/promptLibraryCatalogBoundary';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { createSessionReadBatchFetchBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { configureConnectedServerSocketBoundary, installDisconnectedServerSocketBoundary, restoreServerAccountForTest, settleInitialHomeReadsForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { Modal } from '@/modal';
import { encodeBase64 } from '@/encryption/base64';
import { AES256Encryption } from '@/sync/encryption/encryptor';
import { t } from '@/text';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());

vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('@legendapp/list/react-native', async () =>
    (await import('@/dev/testkit/mocks/legendList')).createLegendListModuleMock({ renderItems: true }));
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
installDisconnectedServerSocketBoundary();
const { sync } = await import('@/sync/syncEngine');
const { createDefaultActionExecutor } = await import('./defaultActionExecutor');
const { executeSessionSpawnNewAction } = await import('./sessionSpawnNewAction');
const { resolveSessionSpawnNewActionFailureMessage } = await import('./sessionSpawnFailurePresentation');

afterEach(async () => { await standardCleanup(); await homes.reset(); });

const accountId = 'crew-owner';
const leadId = 'lead-session';
const roleId = '6780a145-8590-47fa-b294-c5a90aef4041';

it.each(['e2ee', 'plain'] as const)('starts placed and plain Crew rows from a %s lead and explains a missing folder', async mode => {
    const serverIdentityId = `srv_crew_${mode}`;
    const serverUrl = `https://crew-${mode}.test`;
    const secret = new Uint8Array(32).fill(24);
    const credentials = { token: createAccountTokenForTests(accountId, { currentAccount: true }),
        ...(mode === 'e2ee' ? { secret: encodeBase64(secret, 'base64url') } : {}) };
    const serverId = await homes.addHome({ name: 'Crew Home', serverUrl, accountId, serverIdentityId,
        accountEncryptionMode: mode, currentAccount: true, credentials });
    const features = createRootLayoutFeaturesResponse({ capabilities: { serverIdentity: { serverIdentityId } } });
    homes.answer(serverId, '/v1/features', { body: features });
    homes.answer(serverId, '/v1/features/authenticated', { body: features });
    homes.answer(serverId, `GET ${PROMPT_LIBRARY_ROWS_ROUTE_V1}/role-overrides`, { body: { status: 'absent' } });
    if (mode === 'e2ee') homes.answer(serverId, '/v1/account/encryption/currentness', {
        body: await createSealingLegacyAccountEncryptionCurrentnessFixture({ secret, homeId: serverIdentityId, accountId }),
    });
    const context = { surface: 'ui' as const, serverId, expectedAccountId: accountId };
    const created = await createDefaultActionExecutor().execute('roles.create', {
        roleId, role: { ...BUILT_IN_ROLES_V1.reviewer, name: 'Fixed reviewer', runsAs: { kind: 'session' } },
    }, context);
    expect(created, JSON.stringify(created)).toMatchObject({ ok: true });

    const metadata = { host: 'fixture', homeDir: '/home/user', path: '/lead', machineId: 'machine-a', flavor: 'codex',
        work: { sessionRolesV1: snapshotSessionRolesAtSpawnV1({ roles: {}, crew: {
            source: { kind: 'crew', crewId: 'delivery', crewName: 'Delivery', revision: { headerVersion: 1, bodyVersion: 1 } },
            rows: [
                { rowId: 'fixed', as: 'session', label: 'Fixed B', job: 'Read the diff', roleId,
                    setup: { kind: 'custom', setup: { placement: { fixed: { serverId, machineId: 'machine-b' }, directory: '/fixed' } } } },
                { rowId: 'plain', as: 'session', label: 'Plain member', job: 'Check the notes' },
                { rowId: 'no-folder', as: 'session', label: 'No folder yet', job: 'Check the build',
                    setup: { kind: 'custom', setup: { placement: { fixed: { serverId, machineId: 'machine-b' } } } } },
            ],
        } }) } };
    const plainSession = createPlainSessionCurrentProjectionRecordFixture({ id: leadId, active: true, metadata });
    let session = plainSession;
    if (mode === 'e2ee') {
        const sessionKey = new Uint8Array(32).fill(21);
        const randomBytes = (length: number) => crypto.getRandomValues(new Uint8Array(length));
        const owner = createSessionOwnerMetadataV1({ metadata });
        if (!owner.ok) throw new Error('Expected owner metadata');
        const [sharedMetadata] = await new AES256Encryption(sessionKey).encrypt([{ v: 1 }]);
        session = { ...plainSession, encryptionMode: 'e2ee', metadata: encodeBase64(sharedMetadata!),
            dataEncryptionKey: encodeBase64(sealEncryptedDataKeyEnvelopeV1({ suite: 'self', purpose: 'session',
                contentRoot: deriveAccountContentRootV2(secret), dataKey: sessionKey, randomBytes })),
            ownerMetadata: sealSessionOwnerMetadataEnvelopeV1({ material: { type: 'legacy', secret },
                writePolicy: admitAccountWritePolicy({ mode, accountScopedWriteV2At: null }),
                ownerMetadata: { ...owner.ownerMetadata, sessionId: leadId, sessionKeyDigest: computeSessionKeyDigestV1(leadId, sessionKey) },
                randomBytes }) };
    }
    homes.answer(serverId, `GET /v2/sessions/${leadId}`, { body: { session } });
    const launches: unknown[] = [];
    await answerExternalActionAccountForHome(homes, serverId, {
        actionId: 'session.spawn_new', tokenEpoch: 0, machineId: 'machine-a',
        additionalMachines: [{ machineId: 'machine-b' }],
        requesterInvocation: 'optional',
        execute: (input, { target, invocation }) => {
            launches.push({ input, target, roles: invocation?.admittedSessionRolesV1 });
            return { type: 'pending', retryWithSameCreationKey: true, outcome: 'accepted' };
        },
    });
    await publishMachineInventoryForTest({ serverId, accountId }, ['machine-a', 'machine-b']
        .map(id => createHydratedPlainMachineFixture({ id, accountId })));
    const results = [];
    for (const crewRowId of ['fixed', 'plain']) {
        const creationKey = SessionCreationKeyV1Schema.parse(`start-${crewRowId}`);
        results.push(await executeSessionSpawnNewAction({ creationKey, crewRowId, manager: { sessionId: leadId } },
            { ...context, actionRequestId: creationKey }));
    }
    expect(results, JSON.stringify({ results, paths: homes.requests.map(({ path }) => path) })).toMatchObject([{ ok: true }, { ok: true }]);
    expect(launches).toMatchObject([
        { target: { machineId: 'machine-b' }, input: { directory: { kind: 'path', path: '/fixed' }, roleId, manager: { sessionId: leadId } },
            roles: { roleId, startedCrewRow: { rowId: 'fixed' } } },
        { target: { machineId: 'machine-a' }, input: { directory: { kind: 'path', path: '/lead' }, manager: { sessionId: leadId } } },
    ]);
    const creationKey = SessionCreationKeyV1Schema.parse('start-no-folder');
    const missing = await executeSessionSpawnNewAction({ creationKey, crewRowId: 'no-folder', manager: { sessionId: leadId } },
        { ...context, actionRequestId: creationKey });
    expect(launches).toHaveLength(2);
    expect(missing).toMatchObject({ ok: false, errorCode: 'invalid_parameters',
        details: { missing: 'directory' }, effectAttempted: false });
    if (missing.ok) throw new Error('Expected the folder refusal');
    const message = resolveSessionSpawnNewActionFailureMessage(missing, 'details', { crewRow: true });
    expect(message).toMatch(/folder/i);
    expect(message).toMatch(/choose .*setup/i);
});

it('uses the saved Orchestrator Hands-off override when starting a Crew lead', async () => {
    const serverIdentityId = 'srv_crew_role_override';
    const serverUrl = 'https://crew-role-override.test';
    const credentials = { token: createAccountTokenForTests(accountId, { currentAccount: true }) };
    const serverId = await homes.addHome({ name: 'Crew Home', serverUrl, accountId, serverIdentityId,
        accountEncryptionMode: 'plain', currentAccount: true, credentials });
    const features = createRootLayoutFeaturesResponse({ capabilities: { serverIdentity: { serverIdentityId } } });
    homes.answer(serverId, '/v1/features', { body: features });
    homes.answer(serverId, '/v1/features/authenticated', { body: features });
    const catalog = createPromptLibraryCatalogBoundary();
    for (const [method, path] of [['GET', PROMPT_LIBRARY_ROWS_ROUTE_V1],
        ['GET', `${PROMPT_LIBRARY_ROWS_ROUTE_V1}/role-overrides`], ['POST', `${PROMPT_LIBRARY_ROWS_ROUTE_V1}/role-overrides`]]) {
        homes.answer(serverId, `${method} ${path}`, { select: async (_body, request) => {
            const response = await catalog.handle(path, request.init);
            if (!response) throw new Error('Expected the Prompt Library request');
            return { status: response.status, body: await response.json() };
        } });
    }

    const admittedRoles: unknown[] = [];
    await answerExternalActionAccountForHome(homes, serverId, {
        actionId: 'session.spawn_new', tokenEpoch: 0, machineId: 'machine-a', requesterInvocation: 'optional',
        execute: (_input, { invocation }) => {
            admittedRoles.push(invocation?.admittedSessionRolesV1);
            return { type: 'pending', retryWithSameCreationKey: true, outcome: 'accepted' };
        },
    });
    await publishMachineInventoryForTest({ serverId, accountId }, [createHydratedPlainMachineFixture({ id: 'machine-a', accountId })]);

    const execute = createDefaultActionExecutor().execute;
    const context = { surface: 'ui' as const, serverId, expectedAccountId: accountId };
    const crewId = 'b7426790-6ceb-4d3c-88e8-c5e98c9647ff';
    expect(await execute('crews.create', { crewId, crew: { name: 'Release delivery',
        lead: { rowId: 'lead', as: 'session', roleId: 'orchestrator', job: 'Coordinate the release',
            setup: { kind: 'custom', setup: { preferredAgentTargetKey: buildBackendTargetKeyV2({
                kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' },
            }) } } }, members: [],
    } }, context)).toMatchObject({ ok: true, result: { crewId } });

    async function startLead(key: string) {
        const creationKey = SessionCreationKeyV1Schema.parse(key);
        const result = await executeSessionSpawnNewAction({ creationKey, crewId,
            executionTarget: { serverId, machineId: 'machine-a' }, directory: { kind: 'path', path: '/release' },
        }, { ...context, actionRequestId: creationKey });
        expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
    }

    await startLead('hands-off-on');
    expect(await execute('roles.override.set', { roleId: 'orchestrator', workspaceWrites: 'allow' }, context))
        .toMatchObject({ ok: true });

    await startLead('hands-off-off');
    expect(admittedRoles).toMatchObject([
        { roleId: 'orchestrator', sessionRoles: { orchestrator: { workspaceWrites: 'deny' } } },
        { roleId: 'orchestrator', sessionRoles: { orchestrator: { workspaceWrites: 'allow' } } },
    ]);
});

it('saves the folder entered for a Custom Crew member and starts it there', async () => {
    const serverIdentityId = 'srv_crew_editor';
    const serverUrl = 'https://crew-editor.test';
    const credentials = { token: createAccountTokenForTests(accountId, { currentAccount: true }) };
    const serverId = await homes.addHome({ name: 'Crew Home', serverUrl, accountId,
        serverIdentityId, accountEncryptionMode: 'plain', currentAccount: true, credentials });
    const features = createRootLayoutFeaturesResponse({ capabilities: { serverIdentity: { serverIdentityId } } });
    homes.answer(serverId, '/v1/features', { body: features });
    homes.answer(serverId, '/v1/features/authenticated', { body: features });

    const row = { rowId: 'editor-member', as: 'session' as const, label: 'Build member', job: 'Check the build' };
    const metadata = { host: 'fixture', homeDir: '/home/user', path: '/lead', machineId: 'machine-a', flavor: 'codex',
        work: { sessionRolesV1: snapshotSessionRolesAtSpawnV1({
            roles: {}, crew: { source: { kind: 'account' }, rows: [row] },
        }) } };
    let session = createPlainSessionCurrentProjectionRecordFixture({ id: leadId, active: true, metadata });
    const sessionPath = `/v2/sessions/${leadId}`;
    const read = { select: () => ({ body: { session } }) };
    homes.answer(serverId, `GET ${sessionPath}`, read);
    homes.answer(serverId, `GET ${sessionPath}?accessProjectionVersion=1`, read);
    homes.answer(serverId, 'GET /v2/sessions', { select: () => ({ body: { sessions: [session], nextCursor: null, hasNext: false } }) });
    homes.answer(serverId, 'GET /v2/sessions/active', { select: () => ({ body: { sessions: [session], nextCursor: null, hasNext: false } }) });
    homes.answer(serverId, `PATCH ${sessionPath}`, { select: input => {
        const patch = SessionMetadataOwnerPatchV1Schema.parse(input);
        expect(patch.sharedMetadata.expectedVersion).toBe(session.metadataVersion);
        const agentStateChanged = session.agentState !== patch.agentState.ciphertext;
        session = { ...session, metadata: patch.sharedMetadata.ciphertext, ownerMetadata: patch.ownerMetadata,
            metadataVersion: session.metadataVersion + 1, agentState: patch.agentState.ciphertext,
            agentStateVersion: (session.agentStateVersion ?? 0) + (agentStateChanged ? 1 : 0) };
        return { body: SessionMetadataTuplePatchSuccessV1Schema.parse({ success: true, metadataLayoutVersion: 1,
            sharedMetadata: { version: session.metadataVersion }, agentState: { version: session.agentStateVersion } }) };
    } });

    const launches: unknown[] = [];
    await answerExternalActionAccountForHome(homes, serverId, {
        actionId: 'session.spawn_new', tokenEpoch: 0, machineId: 'machine-a',
        additionalMachines: [{ machineId: 'machine-b' }], requesterInvocation: 'optional',
        execute: (input, { target }) => {
            launches.push({ input, target });
            return { type: 'pending', retryWithSameCreationKey: true, outcome: 'accepted' };
        },
    });
    const mountedHome = await restoreServerAccountForTest({ serverUrl, serverIdentityId, accountId, credentials,
        request: createSessionReadBatchFetchBoundary(homes.request), configureSocket: configureConnectedServerSocketBoundary });
    onTestFinished(() => mountedHome.dispose());
    await settleInitialHomeReadsForTest();

    const scope = { serverId, accountId };
    await publishMachineInventoryForTest(scope, ['machine-a', 'machine-b']
        .map(id => createHydratedPlainMachineFixture({ id, accountId })));
    const openedLead = await sync.ensureSessionVisibleForMessageRoute(leadId, { serverId, hydrateMessages: false });
    expect(openedLead, JSON.stringify({ openedLead, paths: homes.requests.map(({ path }) => path) }))
        .toMatchObject({ kind: 'available' });

    const { SessionCrewRowSheet } = await import('@/components/sessions/work/SessionCrewRowSheet');
    const onClose = vi.fn();
    const sheet = await renderScreen(<SessionCrewRowSheet sessionId={leadId} scope={scope} as="session" row={row}
        usedRoleIds={[]} onClose={onClose} setChrome={() => {}} />);
    const custom = `crew.row.${row.rowId}.setup.custom`;
    const field = `${custom}.placement.directory`;
    await sheet.pressByTestIdAsync(`crew.row.${row.rowId}.setup.trigger`);
    await vi.waitFor(() => expect(sheet.findByTestId(`${custom}.open`)).not.toBeNull());
    await sheet.pressByTestIdAsync(`${custom}.open`);
    expect(sheet.findHostByTestId(field)).toBeNull();

    async function chooseMachine(machineId: string) {
        vi.mocked(Modal.show).mockClear();
        await sheet.pressByTestIdAsync(`${custom}.placement`);
        const choose = `${custom}.placement.menu:choose-machine`;
        await vi.waitFor(() => expect(sheet.findByTestId(choose)).not.toBeNull());
        await sheet.pressByTestIdAsync(choose);
        const opened = await vi.waitFor(() => {
            const modal = vi.mocked(Modal.show).mock.lastCall?.[0];
            if (!modal) throw new Error('Expected the Machine picker');
            return modal;
        });
        const picker = await renderScreen(React.createElement(opened.component, {
            ...opened.props, onClose: () => undefined, setChrome: () => undefined,
        }));
        expect(picker.findByTestId('new-session-machine-list')).not.toBeNull();
        await act(async () => { opened.props!.onSelect({ serverId, machineId, machineDisplayName: machineId }); });
        await picker.unmount();
    }

    await chooseMachine('machine-a');
    expect(sheet.findHostByTestId(field)?.props.value, 'Fixed Custom Setup shows its folder field').toBe('');
    await act(async () => { sheet.changeTextByTestId(field, '/machine-a'); });
    await chooseMachine('machine-b');
    expect(sheet.findHostByTestId(field)?.props.value).toBe('');
    await act(async () => { sheet.changeTextByTestId(field, '/machine-b'); });
    await sheet.pressByTestIdAsync(`${custom}.use`);
    await sheet.pressByTestIdAsync('session-crew-row.save');
    await vi.waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    await sheet.unmount();

    const savedRows = session.ownerMetadata?.t === 'plain' ? readSessionRolesV1(session.ownerMetadata.v)?.crew?.rows : undefined;
    expect(savedRows).toMatchObject([{ rowId: row.rowId, setup: { kind: 'custom',
        setup: { placement: { fixed: { serverId, machineId: 'machine-b' }, directory: '/machine-b' } } } }]);

    const creationKey = SessionCreationKeyV1Schema.parse('start-edited-member');
    const started = await executeSessionSpawnNewAction({ creationKey, crewRowId: row.rowId, manager: { sessionId: leadId } },
        { ...scope, expectedAccountId: accountId, surface: 'ui', actionRequestId: creationKey });
    expect(started, JSON.stringify(started)).toMatchObject({ ok: true });
    expect(launches).toMatchObject([
        { target: { machineId: 'machine-b' }, input: { directory: { kind: 'path', path: '/machine-b' }, manager: { sessionId: leadId } } },
    ]);
});

it('names the target Machine when a Crew member cannot start because its Machine is offline', async () => {
    const serverIdentityId = 'srv_crew_offline';
    const serverUrl = 'https://crew-offline.test';
    const credentials = { token: createAccountTokenForTests(accountId, { currentAccount: true }) };
    const serverId = await homes.addHome({ name: 'Crew Home', serverUrl, accountId,
        serverIdentityId, accountEncryptionMode: 'plain', currentAccount: true, credentials });
    const features = createRootLayoutFeaturesResponse({ capabilities: { serverIdentity: { serverIdentityId } } });
    homes.answer(serverId, '/v1/features', { body: features });
    homes.answer(serverId, '/v1/features/authenticated', { body: features });

    const metadata = { host: 'fixture', homeDir: '/home/user', path: '/lead', machineId: 'machine-a', flavor: 'codex',
        work: { sessionRolesV1: snapshotSessionRolesAtSpawnV1({
            roles: {},
            crew: { source: { kind: 'account' }, rows: [{
                rowId: 'builder', as: 'session', label: 'Builder', job: 'Check the build',
                setup: { kind: 'custom', setup: { placement: { fixed: { serverId, machineId: 'machine-b' }, directory: '/build' } } },
            }] },
        }) } };
    const session = createPlainSessionCurrentProjectionRecordFixture({ id: leadId, active: true, metadata });
    homes.answer(serverId, `GET /v2/sessions/${leadId}`, { body: { session } });
    homes.answer(serverId, `GET /v2/sessions/${leadId}?accessProjectionVersion=1`, { body: { session } });
    const sessions = { body: { sessions: [session], nextCursor: null, hasNext: false } };
    homes.answer(serverId, 'GET /v2/sessions', sessions);
    homes.answer(serverId, 'GET /v2/sessions/active', sessions);
    await answerExternalActionAccountForHome(homes, serverId, {
        actionId: 'session.spawn_new', tokenEpoch: 0, machineId: 'machine-a',
        additionalMachines: [{ machineId: 'machine-b' }], requesterInvocation: 'optional',
        execute: () => { throw new Error('Expected the Home to refuse the start'); },
    });
    const refusedMachines: string[] = [];
    const refuseStart = { select: (body: unknown) => {
        const admitted = ExternalActionExecutionAuthorizationRequestV1Schema.safeParse(body);
        const { target, requestId } = ExternalActionRequestEnvelopeSchema.parse(admitted.success ? admitted.data.envelope : body);
        if (target?.kind === 'machine') refusedMachines.push(target.machineId);
        return { status: 503, body: { error: 'invalid_request', code: 'target_unavailable', requestId,
            diagnostic: { reason: 'machine_offline', requiredFact: 'machine_online', remedy: 'reconnect_machine' } } };
    } };
    homes.answer(serverId, `POST ${bindExternalActionExecutionAuthorizationHttpPathV1('session.spawn_new')}`, refuseStart);
    homes.answer(serverId, 'POST /v1/actions/session.spawn_new', refuseStart);
    const home = await restoreServerAccountForTest({ serverUrl, serverIdentityId, accountId, credentials,
        request: createSessionReadBatchFetchBoundary(homes.request), configureSocket: configureConnectedServerSocketBoundary });
    onTestFinished(() => home.dispose());
    await settleInitialHomeReadsForTest();
    await publishMachineInventoryForTest({ serverId, accountId }, [
        createHydratedPlainMachineFixture({ id: 'machine-a', accountId, machine: {
            active: true, activeAt: Date.now(), metadata: createMachineMetadataFixture({ displayName: 'Maple' }),
        } }),
        createHydratedPlainMachineFixture({ id: 'machine-b', accountId, machine: {
            active: false, metadata: createMachineMetadataFixture({ displayName: 'Birch' }),
        } }),
    ]);
    expect(await sync.ensureSessionVisibleForMessageRoute(leadId, { serverId, hydrateMessages: false }))
        .toMatchObject({ kind: 'available' });

    const { useStartCrewMember } = await import('@/components/sessions/agents/launch/useStartCrewMember');
    const hook = await renderHook(() => useStartCrewMember(leadId, serverId));
    const start = hook.getCurrent();
    expect(start).toBeTypeOf('function');
    vi.mocked(Modal.alert).mockClear();
    await act(async () => { start!('builder'); });

    await vi.waitFor(() => expect(Modal.alert).toHaveBeenCalled());
    const alert = vi.mocked(Modal.alert).mock.lastCall;
    expect(refusedMachines, JSON.stringify({ message: alert?.[1], paths: homes.requests.map(({ path }) => path) }))
        .toEqual(['machine-b']);
    expect(alert?.[1]).toBe(t('errors.machineNotAnsweringNamed', { machine: 'Birch' }));
});
