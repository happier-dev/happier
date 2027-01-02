import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi, onTestFinished } from 'vitest';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { SavedSecretCatalogEntryV1Schema } from '@happier-dev/protocol/account/settings/savedSecretCatalogV1';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { ProviderConnectionIdSchema} from '@happier-dev/protocol/providers/ids';
import { ProviderConnectionSecurityFingerprintV1Schema } from '@happier-dev/protocol/providers/fingerprints';
import { TeamCredentialResourceCreateInputV1Schema, teamCredentialSourceCandidateIdV1 } from '@happier-dev/protocol/teams';
import { projectPrivateLabelForRecipientV1 } from '@happier-dev/protocol/crypto/privateLabelSchemaV1';
import { computeContentPublicKeyFingerprint } from '@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint';
import { createEncryptionFromAuthCredentials } from '@/auth/encryption/createEncryptionFromAuthCredentials';
import { createAccountTokenForTests } from '@/dev/testkit/fixtures/accountToken';
import { createAccountKvHttpFixture } from '@/dev/testkit/fixtures/accountKvHttpFixture';
import { addSealingAccountHomeForTests, makeSignedAccountResourceRecipient } from '@/dev/testkit/harness/accountResourceRecipient';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { PrivateLabelRecipientCensusResponseV1Schema } from '@happier-dev/protocol/crypto/privateLabelRecipientCensusV1';

import { accountDisplayProfileFixture, collectRenderedTestIds, createDeferred, renderScreen, standardCleanup, teamCapabilitiesFixture, teamCredentialDisplayNameFixture, teamCredentialPoolProfileFixture, teamCredentialResourceFixture, teamCredentialSourceCandidateFixture, teamCredentialViewerFixture, teamGroupFixture, teamMembershipFixture, teamSummaryFixture } from '@/dev/testkit';
import { createProviderConnectionViewFixture, createProviderConnectionsDescribeFixture, createProviderSettingsHarness, installProviderSettingsRpcBoundary } from '@/dev/testkit/harness/providerSettingsHarness';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';

import { installSettingsViewCommonModuleMocks } from '../../settingsViewTestHelpers';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// Opening a URL leaves the app (the platform's browser hand-off): the one boundary the terms link reaches.
vi.mock('@/utils/url/requestOpenExternalUrl', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/utils/url/requestOpenExternalUrl')>()), requestOpenExternalUrl: vi.fn(async () => true) }));

const routerPush = vi.hoisted(() => vi.fn());
const routerReplace = vi.hoisted(() => vi.fn());
const routerBack = vi.hoisted(() => vi.fn());
const history = vi.hoisted(() => ({ canGoBack: true }));
const confirmPolicyInvalidation = vi.hoisted(() => vi.fn(async () => true));
/**
 * Every modal this screen opens, captured as the screen configured it.
 *
 * The picker is a portaled `SelectionList`, so driving it through its own
 * `onSelect` is what actually exercises the wiring the person uses: the row id
 * the screen published, resolved back to the candidate whose pinned binding is
 * sent to the Home.
 */
const shownModals = vi.hoisted(() => [] as {
    chrome?: { testID?: string };
    component?: React.ComponentType<Record<string, unknown>>;
    props?: Record<string, unknown>;
}[]);

// The virtualizer requires measured native rows at this boundary.
vi.mock('@legendapp/list/react-native', async () => {
    const { createLegendListModuleMock } = await import('@/dev/testkit/mocks/legendList');
    return createLegendListModuleMock({ renderItems: true });
});
const providerHarness = createProviderSettingsHarness();
installProviderSettingsRpcBoundary(providerHarness);

installSettingsViewCommonModuleMocks({
    router: async () => ({
        useRouter: () => ({ push: routerPush, back: routerBack, replace: routerReplace, canGoBack: () => history.canGoBack }),
        useNavigation: () => ({ setOptions: vi.fn() }),
        useLocalSearchParams: () => ({}),
    }),
    modal: async () => {
        const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
        return createModalModuleMock({
            confirmResult: true,
            spies: {
                confirm: confirmPolicyInvalidation,
                show: (config) => {
                    shownModals.push(config as (typeof shownModals)[number]);
                    return 'modal-id';
                },
            },
        }).module;
    },
    storage: 'real',
});

const harness = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(harness);
// Resolve the real Action and review graphs before per-case interaction deadlines.
const restoreActionExecutorLoader = await (await import('@/dev/testkit/harness/actionHomesHttpHarness')).installRealActionExecutorModuleLoader();
await import('@/components/approvals/ActionConfirmationReview');
afterAll(restoreActionExecutorLoader);
const { createMachineAdministrationTargetSelectionMock, installMachineAdministrationTargetSelectionBoundary } = await import('@/dev/testkit/mocks/machineAdministrationTargetSelection');
const administrationTarget = createMachineAdministrationTargetSelectionMock();
installMachineAdministrationTargetSelectionBoundary(administrationTarget);
const { resetTeamsSnapshotsForTests } = await import('@/sync/store/teams/teamsSnapshots');
const { resetTeamsDirectoryEngineForTests } = await import('@/sync/engine/teams/teamsDirectoryEngine');
const { resetTeamActionClientForTests } = await import('@/sync/ops/teams/teamActionClient');

const TEAM_GET_PATH = '/v1/teams/get';
const LIST_PATH = '/v1/teams/credential-resources/list';
const SOURCES_PATH = '/v1/teams/credential-resources/sources/list';
const REQUEST_POLICY_SUPPORT_PATH = '/v1/teams/credential-resources/request-policy-support/get';
const CREATE_PATH = '/v1/teams/credential-resources/create';

async function addHome(options?: Readonly<{ machinePoolsEnabled?: boolean }>): Promise<string> {
    const serverId = await harness.addHome({
        name: 'Home A',
        serverUrl: 'https://home-a.example',
        accountId: 'account-ada',
        teamsEnabled: true,
        credentialResourcesEnabled: true,
        ...(options?.machinePoolsEnabled === true ? { machinePoolsEnabled: true } : {}),
    });
    administrationTarget.controller.setMachines([
        { machineId: 'machine-a', displayName: 'Provider host', serverId },
        { machineId: 'machine-broker', displayName: 'Office Mac', serverId },
    ]);
    for (const machineId of ['machine-a', 'machine-b', 'machine-broker']) {
        harness.answer(serverId, `/v1/machines/${machineId}`, {
            body: { machine: createPlainMachineRowFixture({ id: machineId, accountId: 'account-ada' }) },
        });
    }
    await harness.selectHomes([serverId]);
    harness.answer(serverId, TEAM_GET_PATH, {
        body: teamSummaryFixture({ capabilities: teamCapabilitiesFixture({}) }),
    });
    // The offered Pool's accounts are on screen before it can be shared.
    harness.answer(serverId, '/v1/account/profile', { body: teamCredentialPoolProfileFixture({ id: 'account-ada' }) });
    harness.answer(serverId, CREATE_PATH, {
        body: teamCredentialResourceFixture({ id: 'resource-created' }),
    });
    harness.answer(serverId, '/v1/account/private-labels/recipient-census', {
        body: PrivateLabelRecipientCensusResponseV1Schema.parse({ contentEncryptionMode: 'plain', recipients: [] }),
    });
    return serverId;
}

function answerViewer(serverId: string, offerOwnCredential: boolean): void {
    harness.answer(serverId, LIST_PATH, {
        body: {
            resources: [],
            viewer: teamCredentialViewerFixture({ offerOwnCredential, manageCredentials: offerOwnCredential }),
        },
    });
}

function answerSourceOnlyViewer(serverId: string): void {
    harness.answer(serverId, LIST_PATH, {
        body: {
            resources: [],
            viewer: teamCredentialViewerFixture({ offerOwnCredential: true, manageCredentials: false }),
        },
    });
}

function providerOffer(connectionId: string, label: string, fingerprint = `connection-security:v1:${connectionId}`) {
    return {
        connectionId: ProviderConnectionIdSchema.parse(connectionId),
        connectionSecurityFingerprint: ProviderConnectionSecurityFingerprintV1Schema.parse(fingerprint),
        credentialSlotId: 'apiKey',
        label,
    } as const;
}

function answerProviderConnections(...offers: readonly ReturnType<typeof providerOffer>[]): void {
    providerHarness.setResponse(RPC_METHODS.DAEMON_PROVIDERS_CONNECTIONS_DESCRIBE, createProviderConnectionsDescribeFixture({
        connections: offers.map((offer) => createProviderConnectionViewFixture({
            connectionId: offer.connectionId,
            teamCredentialSourceOffer: offer,
        })),
    }));
}

function emptyBrokerPresentation() {
    return { selectedTarget: null, eligibleTargets: [], selectedPool: null, eligiblePools: [] } as const;
}

function answerRequestPolicySupport(serverId: string, modelId: string): void {
    harness.answer(serverId, REQUEST_POLICY_SUPPORT_PATH, {
        body: {
            status: 'available',
            models: [{
                descriptor: { id: modelId, name: modelId },
                application: {
                    agentTargetKey: 'agent:happier.agent.codex/codex',
                    implementationIdentity: { pluginId: 'happier.provider.test', localId: 'test' },
                    endpointTemplateId: 'responses',
                    protocol: 'openai-responses',
                },
                sourceRevision: `source-revision:${modelId}`,
                allowedProtocolKinds: ['openai_responses'],
                reasoningEffort: { allowedValues: ['low', 'high'], defaultValue: 'low' },
            }],
        },
    });
}

// Load the real screen graph outside individual interaction deadlines.
const { TeamCredentialCreateScreen } = await import('./TeamCredentialCreateScreen');

async function renderCreate(serverId: string, savedSecretId?: string) {
    return renderScreen(<TeamCredentialCreateScreen serverId={serverId} teamId="team-1" savedSecretId={savedSecretId} />);
}

async function chooseFirstSource(screen: Awaited<ReturnType<typeof renderCreate>>): Promise<void> {
    await waitForTestId(screen, 'team-credential-create-source');
    await vi.waitFor(() => expect(screen.findByTestId('team-credential-create-source')?.props.disabled).not.toBe(true));
    await screen.pressByTestIdAsync('team-credential-create-source');
    const picker = shownModals.find((modal) => modal.chrome?.testID === 'team-credential-source-picker:modal');
    const step = picker?.props?.rootStep as { sections: { options: { id: string }[] }[] };
    await act(async () => { (picker?.props?.onSelect as (id: string) => void)(step.sections[0]!.options[0]!.id); });
}

function sourceOptions(): readonly { id: string; label: string }[] {
    return (shownModals[0]?.props?.rootStep as { sections: { options: { id: string; label: string }[] }[] } | undefined)?.sections[0]?.options ?? [];
}

async function waitForTestId(
    screen: Awaited<ReturnType<typeof renderCreate>>,
    testID: string,
): Promise<void> {
    await vi.waitFor(() => {
        expect(collectRenderedTestIds(screen.tree.toJSON()), JSON.stringify({
            text: screen.getTextContent(), requests: harness.requests.map(request => ({ path: request.path, serverId: request.serverId })),
        })).toContain(testID);
    });
}

function selectBrokerMachine(screen: Awaited<ReturnType<typeof renderCreate>>, machineId: string): void {
    const selector = screen.findByType('MachineAdministrationTargetSelector');
    const selection = selector.props.selection as {
        pickerRows: readonly { candidate: { target: { serverIdentityId: string; machineId: string } } }[];
        selectTarget: (target: { serverIdentityId: string; machineId: string }) => void;
    };
    const target = selection.pickerRows.find((row) => row.candidate.target.machineId === machineId)?.candidate.target;
    if (!target) throw new Error(`broker_machine_not_rendered:${machineId}`);
    act(() => selection.selectTarget(target));
}

beforeEach(async () => {
    resetTeamsSnapshotsForTests();
    resetTeamsDirectoryEngineForTests();
    resetTeamActionClientForTests();
    await harness.reset();
    await harness.selectHomes([]);
    routerPush.mockReset();
    routerReplace.mockReset();
    routerBack.mockReset();
    history.canGoBack = true;
    confirmPolicyInvalidation.mockClear();
    shownModals.length = 0;
    providerHarness.reset();
    administrationTarget.controller.reset();
});

afterEach(standardCleanup);

describe('TeamCredentialCreateScreen', () => {
    it.each([
        { status: 400, error: 'invalid_resource_input', label: 'teams.credentials.errors.invalidResourceRead' },
        { status: 404, error: 'not_found_or_not_visible', label: 'teams.errors.notFound' },
        { status: 403, error: 'forbidden', label: 'teams.credentials.forbidden' },
        { status: 403, error: 'team_authentication_required', label: 'teams.credentials.errors.teamAuthenticationRequired', recovery: 'sign-in' },
        { status: 503, error: 'team_authentication_policy_unavailable', label: 'teams.credentials.externalApi.authenticationUnavailable' },
        { status: 503, error: 'feature_disabled', label: 'teams.credentials.errors.featureDisabled' },
        { status: 503, error: 'temporarily_unavailable', label: 'teams.errors.loadFailed', recovery: 'retry' },
    ] as const)('explains the source chooser refusal $error with its recovery', async (scenario) => {
        const serverId = await addHome();
        answerViewer(serverId, true);
        harness.answer(serverId, SOURCES_PATH, { status: scenario.status, body: { error: scenario.error } });
        const screen = await renderCreate(serverId);
        await vi.waitFor(() => {
            expect(screen.getTextContent()).toContain(scenario.label);
        });
        const recovery = 'recovery' in scenario ? scenario.recovery : null;
        expect(screen.getTextContent()).not.toContain('teams.credentials.create.sourceEmpty');
        expect(screen.findByTestId('team-credential-create-source-sign-in') !== null).toBe(recovery === 'sign-in');
        expect(screen.findByTestId('team-credential-create-source-retry') !== null).toBe(recovery === 'retry');
        if (recovery === 'sign-in') {
            await screen.pressByTestIdAsync('team-credential-create-source-sign-in');
            expect(routerPush).toHaveBeenCalledWith(expect.stringContaining(`/teams/team-1/sign-in?serverId=${serverId}`));
        } else if (recovery === 'retry') {
            harness.answer(serverId, SOURCES_PATH, {
                body: { candidates: [teamCredentialSourceCandidateFixture()], supportedKinds: ['connected_pool'], brokerPresentation: emptyBrokerPresentation() },
            });
            await screen.pressByTestIdAsync('team-credential-create-source-retry');
            await vi.waitFor(() => expect(screen.findByTestId('team-credential-create-source')?.props.disabled).not.toBe(true));
        }
    });

    it('keeps the observed source chooser on return and waits for fresh choices before enabling it', async () => {
        const serverId = await addHome();
        answerViewer(serverId, true);
        const candidate = teamCredentialSourceCandidateFixture();
        const body = { candidates: [candidate], supportedKinds: ['connected_pool'], brokerPresentation: emptyBrokerPresentation() };
        const picker = 'team-credential-create-source';
        harness.answer(serverId, SOURCES_PATH, { body });
        const first = await renderCreate(serverId);
        await vi.waitFor(() => expect(first.findByTestId(picker)?.props.accessibilityLabel).toContain('teams.credentials.create.sourceChoose'));
        await first.unmount();

        const observedRequests = harness.requestsFor(SOURCES_PATH).length;
        const fresh = createDeferred<void>();
        harness.answer(serverId, SOURCES_PATH, { body, respondAfter: fresh.promise });
        const returned = await renderCreate(serverId);
        await vi.waitFor(() => expect(harness.requestsFor(SOURCES_PATH).length).toBeGreaterThan(observedRequests));
        expect(returned.findByTestId(picker)?.props.accessibilityLabel).toContain('teams.credentials.create.sourceChoose');
        expect(returned.findByTestId(picker)?.props.disabled).toBe(true);
        await act(async () => fresh.resolve());
        await vi.waitFor(() => expect(returned.findByTestId(picker)?.props.disabled).not.toBe(true));
        await returned.unmount();
    });

    it('offers brokered use for the Gateway and keeps Direct for the underlying Account', async () => {
        const serverId = await addHome();
        answerViewer(serverId, true);
        const source = {
            v: 1, kind: 'connected_account', credentialIncarnation: 'vercel-account-incarnation',
            target: { kind: 'account', account: {
                service: { pluginId: 'happier.machine.vercel', localId: 'vercel-account' },
                accountId: 'vercel-team-one',
            } },
        } as const;
        const candidate = teamCredentialSourceCandidateFixture({
            source, memberCount: null, label: 'Vercel login', directExportSupport: 'supported',
        });
        harness.answer(serverId, SOURCES_PATH, {
            body: { candidates: [candidate], supportedKinds: ['connected_account'], brokerPresentation: {
                ...emptyBrokerPresentation(), eligibleTargets: [{ machineId: 'machine-broker', displayName: 'Office Mac', availability: 'available' }],
            } },
        });
        const screen = await renderCreate(serverId);
        await chooseFirstSource(screen);
        await waitForTestId(screen, 'team-credential-create-ceiling:brokered_only');
        expect(screen.findByTestId('team-credential-create-ceiling:direct_allowed')).toBeNull();

        shownModals.length = 0;
        await screen.pressByTestIdAsync('team-credential-create-source');
        const options = sourceOptions();
        expect(options).toHaveLength(2);
        await act(async () => { (shownModals[0]!.props!.onSelect as (id: string) => void)(options[1]!.id); });
        await waitForTestId(screen, 'team-credential-create-ceiling:direct_allowed');
        await screen.pressByTestIdAsync('team-credential-create-ceiling:direct_allowed');
        shownModals.length = 0;
        await chooseFirstSource(screen);
        selectBrokerMachine(screen, 'machine-broker');
        await screen.pressByTestIdAsync('team-credential-create-audience-everyone');
        await screen.pressByTestIdAsync('team-credential-audience-mode:everyone:brokered');
        await vi.waitFor(() => expect(screen.findByTestId('team-credential-create-submit')?.props.disabled).toBe(false));
        await screen.pressByTestIdAsync('team-credential-create-submit');
        await vi.waitFor(() => expect(harness.requestsFor(CREATE_PATH)).toHaveLength(1));
        expect(harness.requestsFor(CREATE_PATH)[0]!.input).toMatchObject({
            source: { ...source, providerPurpose: { purpose: 'model-inference' } },
            deliveryPolicy: { preferredAllowedModes: ['brokered'] },
            allMembersAllowedRoutes: ['brokered'],
        });
    });

    it('submits a hosted Broker share with no personal computer selected', async () => {
        const serverId = await addHome();
        answerViewer(serverId, true);
        const source = {
            v: 1, kind: 'connected_account', credentialIncarnation: 'hosted-account-incarnation',
            target: { kind: 'account', account: { service: { pluginId: 'test.hosted', localId: 'directory' },
                accountId: 'opaque-account' } },
        } as const;
        const candidate = teamCredentialSourceCandidateFixture({
            source, memberCount: null, label: 'Hosted account', directExportSupport: 'unsupported', secretLocation: 'broker',
        });
        harness.answer(serverId, SOURCES_PATH, {
            body: { candidates: [candidate], supportedKinds: ['connected_account'], brokerPresentation: emptyBrokerPresentation() },
        });
        const screen = await renderCreate(serverId);
        await chooseFirstSource(screen);
        await screen.pressByTestIdAsync('team-credential-create-audience-everyone');
        await screen.pressByTestIdAsync('team-credential-audience-mode:everyone:brokered');
        await vi.waitFor(() => expect(screen.findByTestId('team-credential-create-submit')?.props.disabled).toBe(false));
        await screen.pressByTestIdAsync('team-credential-create-submit');
        await vi.waitFor(() => expect(harness.requestsFor(CREATE_PATH)).toHaveLength(1));
        expect(harness.requestsFor(CREATE_PATH)[0]!.input).toMatchObject({
            source, brokerPlacement: null, allMembersAllowedRoutes: ['brokered'],
        });
    });

    const savedDeployKey = (resourceId: string, name: string) => SavedSecretCatalogEntryV1Schema.parse({
        ref: formatSharedSavedSecretRefV1(resourceId), source: 'shared_resource', relationship: 'owner', name,
        kind: 'token', ownerAccountId: 'account-ada', encryptionMode: 'plain', revision: 3, materialStatus: 'ready',
        capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true },
    });

    /** The Team page with two deploy keys to offer; the one somebody came for is the second. */
    async function openForDeployKey(offeredByResourceId?: string) {
        const serverId = await addHome();
        answerViewer(serverId, true);
        const source = (resourceId: string) => ({ v: 1 as const, kind: 'saved_secret' as const, resourceId, resourceRevision: 3 });
        const candidate = (resourceId: string, label: string, offered?: string) => teamCredentialSourceCandidateFixture({
            source: source(resourceId), candidateId: teamCredentialSourceCandidateIdV1(source(resourceId)),
            memberCount: null, label, directExportSupport: 'unsupported', secretLocation: 'broker',
            ...(offered ? { offeredByResourceId: offered } : {}),
        });
        harness.answer(serverId, SOURCES_PATH, { body: {
            candidates: [candidate('other-key', 'Another key'), candidate('deploy-key', 'Production deploys', offeredByResourceId)],
            supportedKinds: ['saved_secret'], brokerPresentation: emptyBrokerPresentation(),
        } });
        const entries = [['other-key', 'Another key'], ['deploy-key', 'Production deploys']].map(([resourceId, name]) => savedDeployKey(resourceId!, name!));
        const { applySavedSecretCatalogPage } = await import('@/sync/store/settings/savedSecretCatalogSnapshot');
        applySavedSecretCatalogPage({ scope: { serverId, accountId: 'account-ada' }, observedAt: Date.now(), entries });
        harness.answer(serverId, '/v1/account/saved-secrets/resources', { body: { resources: entries } });
        return { serverId, screen: await renderCreate(serverId, 'deploy-key') };
    }

    /** The private service holds the key; the App asks it to record who may use it. */
    async function answerPrivateService() {
        const service = await import('@/sync/ops/connectedAccounts/connectedAccountBroker');
        const share = vi.fn(async (_input: unknown) => undefined);
        const bound = vi.spyOn(service, 'bindUiBrokerAccount').mockReturnValue({ kind: 'bound', cloud: false, broker: {} } as never);
        const client = vi.spyOn(service, 'createBoundUiConnectedAccountBroker').mockReturnValue({ share } as never);
        onTestFinished(() => { bound.mockRestore(); client.mockRestore(); });
        return share;
    }

    it.each(['returns to the page that needed it', 'opens the share when there is no page to return to'] as const)(
        'shares the saved key somebody came for with the whole Team, never its value, and %s', async (after) => {
        history.canGoBack = after === 'returns to the page that needed it';
        const share = await answerPrivateService();
        const { serverId, screen } = await openForDeployKey();
        await vi.waitFor(() => expect(screen.findByTestId('team-credential-create-submit')?.props.disabled).toBe(false));
        expect(screen.getTextContent()).toContain('teams.credentials.share.deployKeyUse');
        await screen.pressByTestIdAsync('team-credential-create-submit');
        await vi.waitFor(() => expect(harness.requestsFor(CREATE_PATH)).toHaveLength(1));
        expect(harness.requestsFor(CREATE_PATH)[0]!.input).toMatchObject({
            source: { v: 1, kind: 'saved_secret', resourceId: 'deploy-key', resourceRevision: 3 },
            brokerPlacement: null, allMembersAllowedRoutes: ['brokered'],
        });
        await vi.waitFor(() => expect(share).toHaveBeenCalledTimes(1));
        expect(share.mock.calls[0]![0]).toMatchObject({
            teamId: 'team-1', source: { kind: 'saved_secret', resourceId: 'deploy-key', resourceRevision: 3 },
        });
        expect(share.mock.calls[0]![0]).not.toHaveProperty('giveValue');
        if (history.canGoBack) {
            await vi.waitFor(() => expect(routerBack).toHaveBeenCalledTimes(1));
            expect(routerReplace).not.toHaveBeenCalled();
        } else {
            await vi.waitFor(() => expect(routerReplace).toHaveBeenCalledWith(
                `/settings/teams/${serverId}/team-1/credentials/resource-created`));
            expect(routerBack).not.toHaveBeenCalled();
        }
    });

    it('stays on the page when the private service does not confirm that the Team may use the saved key', async () => {
        history.canGoBack = true;
        const { screen } = await openForDeployKey();
        await vi.waitFor(() => expect(screen.findByTestId('team-credential-create-submit')?.props.disabled).toBe(false));
        await screen.pressByTestIdAsync('team-credential-create-submit');
        await vi.waitFor(() => expect(harness.requestsFor(CREATE_PATH)).toHaveLength(1));
        await vi.waitFor(() => expect(screen.findByTestId('team-credential-create-submit')?.props.disabled).toBe(false));
        expect(routerBack).not.toHaveBeenCalled();
        expect(routerReplace).not.toHaveBeenCalled();
    });

    it('opens the existing share when the Team may already use the saved key somebody came for', async () => {
        const { serverId } = await openForDeployKey('existing-share');
        await vi.waitFor(() => expect(routerReplace).toHaveBeenCalledWith(
            `/settings/teams/${serverId}/team-1/credentials/existing-share`));
        expect(harness.requestsFor(CREATE_PATH)).toEqual([]);
    });

    it.each(['saved_secret', 'connected_account'] as const)('says what Team members can do before sharing a %s only when it is a deploy key', async (kind) => {
        const serverId = await addHome();
        answerViewer(serverId, true);
        const resourceId = 'deploy-key';
        const { applySavedSecretCatalogPage } = await import('@/sync/store/settings/savedSecretCatalogSnapshot');
        const entry = savedDeployKey(resourceId, 'Production deploys');
        applySavedSecretCatalogPage({ scope: { serverId, accountId: 'account-ada' }, observedAt: Date.now(), entries: [entry] });
        harness.answer(serverId, '/v1/account/saved-secrets/resources', { body: { resources: [entry] } });
        const candidate = teamCredentialSourceCandidateFixture({
            source: kind === 'saved_secret'
                ? { v: 1, kind, resourceId, resourceRevision: 3 }
                : { v: 1, kind, credentialIncarnation: 'hosted-account-incarnation', target: { kind: 'account', account: {
                    service: { pluginId: 'test.hosted', localId: 'directory' }, accountId: 'opaque-account' } } },
            memberCount: null, label: 'Hosted credential', directExportSupport: 'unsupported', secretLocation: 'broker',
        });
        harness.answer(serverId, SOURCES_PATH, {
            body: { candidates: [candidate], supportedKinds: [kind], brokerPresentation: emptyBrokerPresentation() },
        });
        const screen = await renderCreate(serverId);
        expect(screen.getTextContent()).not.toContain('teams.credentials.share.deployKeyUse');
        await chooseFirstSource(screen);
        await waitForTestId(screen, 'team-credential-create-ceiling:brokered_only');
        const text = screen.getTextContent();
        const sentence = text.indexOf('teams.credentials.share.deployKeyUse');
        if (kind === 'saved_secret') {
            expect(sentence).toBeGreaterThan(-1);
            expect(sentence).toBeLessThan(text.indexOf('teams.credentials.edit.ceilingBrokeredOnly'));
        } else {
            expect(sentence).toBe(-1);
            expect(text).toContain('teams.credentials.edit.directUnsupported');
        }
    });

    it('offers only brokered sharing when the source does not support direct export', async () => {
        const serverId = await addHome();
        answerViewer(serverId, true);
        const candidate = teamCredentialSourceCandidateFixture({ directExportSupport: 'unsupported' });
        harness.answer(serverId, SOURCES_PATH, { body: { candidates: [candidate],
            supportedKinds: ['connected_pool'], brokerPresentation: emptyBrokerPresentation() } });
        const screen = await renderCreate(serverId);
        await chooseFirstSource(screen);
        await waitForTestId(screen, 'team-credential-create-ceiling:brokered_only');
        expect(screen.findByTestId('team-credential-create-ceiling:direct_allowed')).toBeNull();
        expect(screen.getTextContent()).toContain('teams.credentials.edit.directUnsupported');
        expect(screen.findByTestId('team-credential-create-ceiling:brokered_only')).not.toBeNull();
        expect(screen.findByTestId('team-credential-create-ceiling:brokered_only')?.props.disabled).not.toBe(true);
    });
    it('asks for access first instead of calling a brokered-only credential direct', async () => {
        const serverId = await addHome();
        answerViewer(serverId, true);
        const candidate = teamCredentialSourceCandidateFixture({ directExportSupport: 'unsupported' });
        harness.answer(serverId, SOURCES_PATH, { body: { candidates: [candidate],
            supportedKinds: ['connected_pool'], brokerPresentation: emptyBrokerPresentation() } });
        const screen = await renderCreate(serverId);
        await chooseFirstSource(screen);
        await waitForTestId(screen, 'team-credential-create-ceiling:brokered_only');
        expect(screen.getTextContent()).toContain('teams.credentials.limits.accessFirst');
        expect(screen.getTextContent()).not.toContain('teams.credentials.limits.directOnly');
    });
    it('offers Machine Pools as accessible radio choices with the Home\u2019s availability, and lets a Pool be cleared', async () => {
        const serverId = await addHome({ machinePoolsEnabled: true });
        answerViewer(serverId, true);
        const poolId = '00000000-0000-4000-8000-000000000001';
        const candidate = teamCredentialSourceCandidateFixture();
        harness.answer(serverId, SOURCES_PATH, {
            body: {
                candidates: [candidate],
                supportedKinds: ['connected_account'],
                brokerPresentation: {
                    selectedTarget: null,
                    eligibleTargets: [{ machineId: 'machine-broker', displayName: 'Office Mac', availability: 'available' }],
                    selectedPool: null,
                    eligiblePools: [{
                        poolId,
                        displayName: { kind: 'available', label: teamCredentialDisplayNameFixture('Development') },
                        availability: 'unavailable',
                        availableMachineCount: 0,
                    }],
                },
            },
        });
        const { storage } = await import('@/sync/domains/state/storage');
        storage.setState({
            profileScope: { serverId, accountId: 'account-ada' },
            settingsScope: { serverId, accountId: 'account-ada' },
            machineListByServerId: { [serverId]: [] },
            machineListStatusByServerId: { [serverId]: 'idle' },
            machinePoolListByServerId: { [serverId]: [{
                pool: {
                    id: poolId, name: 'Development', description: null, revision: 1, createdAt: 1, updatedAt: 1,
                    members: [{ machineId: 'machine-broker', priorityTier: 0, enabled: true, state: 'connected' }],
                },
                availability: { state: 'known', connectedCount: 1, enabledCount: 1 },
            }] },
            machinePoolListStatusByServerId: { [serverId]: 'idle' },
            machinePoolAccountIdByServerId: { [serverId]: 'account-ada' },
        });

        const screen = await renderCreate(serverId);
        const rowTestId = `team-credential-create-broker:machine_pool:${poolId}`;
        await waitForTestId(screen, rowTestId);
        // The declared row carries the projection; the painted host only carries its text.
        const declared = (testID: string) => screen.findAllByTestId(testID)[0];
        const row = declared(rowTestId);
        expect(row?.props.accessibilityRole).toBe('radio');
        expect(row?.props.detail).toBe('machinePools.brokerUnavailable');
        expect(row?.props.selected).toBe(false);
        const group = screen.findAllByProps({ accessibilityRole: 'radiogroup' })
            .find((node) => node.props.accessibilityLabel === 'machinePools.myTitle');
        expect(group).toBeTruthy();

        await screen.pressByTestIdAsync(rowTestId);
        expect(declared(rowTestId)?.props.selected).toBe(true);
        expect(declared('team-credential-create-review-broker')?.props.detail).toBe('Development');

        // A Pool placement is not a one-way door: it clears back to no placement.
        await screen.pressByTestIdAsync('team-credential-create-broker:clear');
        expect(declared(rowTestId)?.props.selected).toBe(false);
        expect(declared('team-credential-create-review-broker')?.props.detail).toBe('teams.credentials.detail.brokerNone');
    });

    it('settles a failed first credential read instead of spinning forever', async () => {
        const serverId = await addHome();
        harness.answer(serverId, LIST_PATH, { status: 503, body: { error: 'unavailable' } });
        harness.answer(serverId, SOURCES_PATH, {
            body: { candidates: [], supportedKinds: ['connected_account'], brokerPresentation: emptyBrokerPresentation() },
        });

        const screen = await renderCreate(serverId);

        // The viewer projection is null for both "loading" and "failed", and the
        // source/provider retries live behind the loading return, so a first
        // failure used to render as permanent loading with no way out.
        await waitForTestId(screen, 'team-credential-create-retry');
        expect(collectRenderedTestIds(screen.tree.toJSON())).not.toContain('team-credential-create-loading');

        answerViewer(serverId, true);
        await screen.pressByTestIdAsync('team-credential-create-retry');

        await waitForTestId(screen, 'team-credential-create-source');
    });

    it.each([
        { status: 400, error: 'invalid_resource_input', reason: 'teams.credentials.errors.invalidResourceRead' },
        { status: 404, error: 'not_found_or_not_visible', reason: 'teams.credentials.detail.notFound' },
        { status: 503, error: 'feature_disabled', reason: 'teams.credentials.errors.featureDisabled' },
        { status: 503, error: 'team_authentication_policy_unavailable', reason: 'teams.credentials.externalApi.authenticationUnavailable' },
    ])('shows a settled credential list refusal $error without Retry', async ({ status, error, reason }) => {
        const serverId = await addHome();
        harness.answer(serverId, LIST_PATH, { status, body: { error } });
        const screen = await renderCreate(serverId);

        await vi.waitFor(() => expect(screen.getTextContent()).toContain(reason));
        expect(screen.findByTestId('team-credential-create-retry')).toBeNull();
        expect(screen.findByTestId('team-credential-create-loading')).toBeNull();
    });

    it('offers sign-in to the exact Team after the credential assessment requires it', async () => {
        const serverId = await addHome();
        harness.answer(serverId, LIST_PATH, { status: 403, body: { error: 'team_authentication_required' } });
        const screen = await renderCreate(serverId);

        await waitForTestId(screen, 'team-credential-create-sign-in');
        expect(screen.findByTestId('team-credential-create-retry')).toBeNull();
        await screen.pressByTestIdAsync('team-credential-create-sign-in');

        const [href] = routerPush.mock.lastCall ?? [];
        const destination = new URL(href, 'https://app.example');
        expect(destination.pathname).toBe('/teams/team-1/sign-in');
        expect(destination.searchParams.get('serverId')).toBe(serverId);
    });

    it('lets a source-only member offer through the known computer without manager controls', async () => {
        const serverId = await addHome();
        answerSourceOnlyViewer(serverId);
        const candidate = teamCredentialSourceCandidateFixture({
            source: {
                v: 1,
                kind: 'connected_account',
                target: {
                    kind: 'account',
                    account: {
                        service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' },
                        accountId: 'work',
                    },
                },
                credentialIncarnation: 'credential-life-1',
            },
            candidateId: 'candidate-account-1',
            label: 'Work account',
            memberCount: null,
        });
        harness.answer(serverId, SOURCES_PATH, {
            body: { candidates: [candidate], supportedKinds: ['connected_account'], brokerPresentation: {
                ...emptyBrokerPresentation(),
                eligibleTargets: [{ machineId: 'machine-broker', displayName: 'Office Mac', availability: 'available' }],
            } },
        });

        const screen = await renderCreate(serverId);
        await waitForTestId(screen, 'team-credential-create-source');
        await vi.waitFor(() => {
            const item = screen.findByTestId('team-credential-create-source');
            expect(item?.props.disabled, String(item?.props.accessibilityLabel)).not.toBe(true);
        });
        await screen.pressByTestIdAsync('team-credential-create-source');
        const picker = shownModals.find((modal) => modal.chrome?.testID === 'team-credential-source-picker:modal');
        const step = picker?.props?.rootStep as { sections: { options: { id: string }[] }[] };
        await act(async () => {
            (picker?.props?.onSelect as (id: string) => void)(step.sections[0]!.options[0]!.id);
        });

        const ids = collectRenderedTestIds(screen.tree.toJSON());
        expect(ids).toContain('team-credential-create-name');
        expect(ids).not.toContain('team-credential-create-audience-everyone');
        expect(ids).not.toContain('team-credential-create-broker:none');
        expect(ids).not.toContain('team-credential-create-use-policy:personal_allowed');
        expect(ids).not.toContain('team-credential-create-policy-protocol:openai_responses');
        expect(ids).not.toContain('team-credential-create-limit-maximum');
        await vi.waitFor(() => expect(screen.findByTestId('team-credential-create-submit')?.props.disabled).toBe(false));
        await screen.pressByTestIdAsync('team-credential-create-submit');

        await vi.waitFor(() => expect(harness.requestsFor(CREATE_PATH)).toHaveLength(1));
        const sent = harness.requestsFor(CREATE_PATH)[0]!.input as Record<string, unknown>;
        expect(sent).toMatchObject({
            source: candidate.source,
            deliveryPolicy: { preferredAllowedModes: ['brokered'] },
            sessionUsePolicy: 'personal_allowed',
            brokerPlacement: { kind: 'machine', machineId: 'machine-broker' },
            requestPolicy: null,
            allMembersAllowedRoutes: null,
            groupGrants: [],
            memberGrants: [],
            usageLimits: [],
        });
    });

    it('keeps settled connected sources available while optional Provider discovery is pending', async () => {
        const serverId = await addHome();
        answerViewer(serverId, true);
        const candidate = teamCredentialSourceCandidateFixture({
            source: {
                v: 1,
                kind: 'connected_account',
                target: {
                    kind: 'account',
                    account: {
                        service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' },
                        accountId: 'connected-codex-account',
                    },
                },
                credentialIncarnation: 'credential-life-1',
            },
            candidateId: 'candidate-connected-account',
            label: 'Connected Codex',
            memberCount: null,
        });
        harness.answer(serverId, SOURCES_PATH, {
            body: {
                candidates: [candidate],
                supportedKinds: ['connected_account', 'connected_pool', 'provider_connection'],
                brokerPresentation: emptyBrokerPresentation(),
            },
        });
        providerHarness.intercept(
            RPC_METHODS.DAEMON_PROVIDERS_CONNECTIONS_DESCRIBE,
            async () => await new Promise<never>(() => {}),
        );

        const screen = await renderCreate(serverId);
        await waitForTestId(screen, 'team-credential-create-source');
        await vi.waitFor(() => expect(harness.requestsFor(SOURCES_PATH)).toHaveLength(1));

        const source = screen.findByTestId('team-credential-create-source');
        expect(source?.props.disabled, String(source?.props.accessibilityLabel)).not.toBe(true);
        await screen.pressByTestIdAsync('team-credential-create-source');
        const picker = shownModals.find((modal) => modal.chrome?.testID === 'team-credential-source-picker:modal');
        const step = picker?.props?.rootStep as { sections: { options: { label: string }[] }[] };
        expect(step.sections[0]?.options.map((option) => option.label)).toContain('Connected Codex');
    });

    it('names two unnamed accounts of one service apart, and still suggests a name without that number to the Team', async () => {
        const serverId = await addHome();
        answerViewer(serverId, true);
        const service = { pluginId: 'happier.agent.droid', localId: 'factory-cloud' };
        const { t } = await import('@/text');
        const second = t('connectedServicesCollection.accountLabelNumbered', { service: 'Factory Cloud', number: 2 });
        // The Home knows only the name each account was stored with.
        harness.answer(serverId, '/v1/account/profile', { body: teamCredentialPoolProfileFixture({ id: 'account-ada', service,
            accounts: [{ accountId: 'first', name: 'Factory Cloud' }, { accountId: 'second', name: 'Factory Cloud' }] }) });
        harness.answer(serverId, SOURCES_PATH, { body: {
            candidates: ['first', 'second'].map(accountId => teamCredentialSourceCandidateFixture({
                source: { v: 1, kind: 'connected_account', target: { kind: 'account', account: { service, accountId } }, credentialIncarnation: `life-${accountId}` },
                candidateId: `candidate-${accountId}`, label: 'Factory Cloud', memberCount: null,
            })),
            supportedKinds: ['connected_account'],
            brokerPresentation: emptyBrokerPresentation(),
        } });

        const screen = await renderCreate(serverId);
        await waitForTestId(screen, 'team-credential-create-source');
        await vi.waitFor(async () => {
            shownModals.length = 0;
            await screen.pressByTestIdAsync('team-credential-create-source');
            expect(sourceOptions().map(option => option.label)).toEqual([
                t('connectedServicesCollection.accountLabel', { service: 'Factory Cloud' }), second]);
        });
        await act(async () => { (shownModals[0]!.props!.onSelect as (id: string) => void)(sourceOptions()[1]!.id); });

        await vi.waitFor(() => expect(screen.findByTestId('team-credential-create-source')?.props.accessibilityLabel).toContain(second));
        expect(screen.getTextContent().split(second).length - 1, 'the source row and the review').toBe(2);
        expect(screen.findByTestId('team-credential-create-name')?.props.value).toBe('Factory Cloud');
    });

    it('discovers Provider offers without a route hint and authors policy from the selected source catalog', async () => {
        const serverId = await addHome();
        answerViewer(serverId, true);
        const offer = providerOffer('pc_work', 'Work Provider');
        answerProviderConnections(offer);
        harness.answer(serverId, SOURCES_PATH, { body: {
            candidates: [],
            supportedKinds: ['provider_connection'],
            brokerPresentation: {
                selectedTarget: null,
                eligibleTargets: [{ machineId: 'machine-broker', displayName: 'Office Mac', availability: 'available' }],
                selectedPool: null,
                eligiblePools: [],
            },
        } });
        harness.answer(serverId, REQUEST_POLICY_SUPPORT_PATH, { body: {
            status: 'available',
            models: [{
                descriptor: { id: 'model-work', name: 'Work Model', description: 'Canonical model' },
                application: {
                    agentTargetKey: 'agent:happier.agent.codex/codex',
                    implementationIdentity: { pluginId: 'happier.provider.test', localId: 'test' },
                    endpointTemplateId: 'responses',
                    protocol: 'openai-responses',
                },
                sourceRevision: 'provider-source-revision-1',
                allowedProtocolKinds: ['openai_responses'],
                reasoningEffort: { allowedValues: ['low', 'high'], defaultValue: 'low' },
            }],
        } });

        const screen = await renderCreate(serverId);
        await waitForTestId(screen, 'team-credential-create-source');
        await vi.waitFor(() => expect(screen.findByTestId('team-credential-create-source')?.props.disabled).not.toBe(true));
        await screen.pressByTestIdAsync('team-credential-create-source');
        const picker = shownModals.find((modal) => modal.chrome?.testID === 'team-credential-source-picker:modal');
        const step = picker?.props?.rootStep as { sections: { options: { id: string }[] }[] };
        await act(async () => {
            (picker?.props?.onSelect as (id: string) => void)(step.sections[0]!.options[0]!.id);
        });
        await waitForTestId(screen, 'team-credential-create-policy-model:model-work');

        await screen.pressByTestIdAsync('team-credential-create-policy-model:model-work');
        expect(screen.findByTestId('team-credential-create-policy-protocol:openai_responses')).not.toBeNull();
        expect(screen.findByTestId('team-credential-create-policy-protocol:anthropic_messages')).toBeNull();
        expect(screen.findByTestId('team-credential-create-policy-max-output')).toBeNull();
        selectBrokerMachine(screen, 'machine-broker');
        await screen.pressByTestIdAsync('team-credential-create-audience-everyone');
        await screen.pressByTestIdAsync('team-credential-audience-mode:everyone:brokered');
        await vi.waitFor(() => expect(screen.findByTestId('team-credential-create-submit')?.props.disabled).toBe(false));
        await screen.pressByTestIdAsync('team-credential-create-submit');

        await vi.waitFor(() => expect(harness.requestsFor(CREATE_PATH)).toHaveLength(1));
        const sent = harness.requestsFor(CREATE_PATH)[0]!.input as {
            source: unknown;
            requestPolicy: { allowedModelIds: unknown };
        };
        expect(sent.source).toMatchObject({ kind: 'provider_connection', connectionId: 'pc_work' });
        expect(sent.requestPolicy.allowedModelIds).toEqual(['model-work']);
        expect(harness.requestsFor(REQUEST_POLICY_SUPPORT_PATH).at(-1)?.input).toEqual({
            scope: 'source_draft',
            teamId: 'team-1',
            source: sent.source,
            brokerPlacement: { kind: 'machine', machineId: 'machine-broker' },
        });
    });

    it('reloads models from the selected Provider offer and refuses a rotated offer at submit', async () => {
        const serverId = await addHome();
        answerViewer(serverId, true);
        const work = providerOffer('pc_work', 'Work Provider');
        const personal = providerOffer('pc_personal', 'Personal Provider');
        answerProviderConnections(work, personal);
        harness.answer(serverId, SOURCES_PATH, { body: {
            candidates: [], supportedKinds: ['provider_connection'],
            brokerPresentation: { selectedTarget: null, eligibleTargets: [{ machineId: 'machine-broker', displayName: null, availability: 'available' }], selectedPool: null, eligiblePools: [] },
        } });
        answerRequestPolicySupport(serverId, 'model-work');

        const screen = await renderCreate(serverId);
        await waitForTestId(screen, 'team-credential-create-source');
        await vi.waitFor(() => expect(screen.findByTestId('team-credential-create-source')?.props.disabled).not.toBe(true));
        await screen.pressByTestIdAsync('team-credential-create-source');
        let picker = shownModals.at(-1);
        let step = picker?.props?.rootStep as { sections: { options: { id: string }[] }[] };
        await act(async () => { (picker?.props?.onSelect as (id: string) => void)(step.sections[0]!.options[0]!.id); });
        await waitForTestId(screen, 'team-credential-create-policy-model:model-work');
        await screen.pressByTestIdAsync('team-credential-create-policy-model:model-work');

        await screen.pressByTestIdAsync('team-credential-create-source');
        picker = shownModals.at(-1);
        step = picker?.props?.rootStep as { sections: { options: { id: string }[] }[] };
        answerRequestPolicySupport(serverId, 'model-personal');
        await act(async () => { (picker?.props?.onSelect as (id: string) => void)(step.sections[0]!.options[1]!.id); });
        await waitForTestId(screen, 'team-credential-create-policy-model:model-personal');
        await vi.waitFor(() => expect(confirmPolicyInvalidation).toHaveBeenCalledWith(
            'teams.credentials.requestPolicy.title',
            expect.stringContaining('model-work'),
            expect.objectContaining({ destructive: true }),
        ));
        expect(JSON.stringify(screen.tree.toJSON())).toContain('teams.credentials.requestPolicy.modelsAny');

        selectBrokerMachine(screen, 'machine-broker');
        await screen.pressByTestIdAsync('team-credential-create-audience-everyone');
        await screen.pressByTestIdAsync('team-credential-audience-mode:everyone:brokered');
        answerProviderConnections(work, providerOffer('pc_personal', 'Personal Provider', 'connection-security:v1:rotated'));
        await vi.waitFor(() => expect(screen.findByTestId('team-credential-create-submit')?.props.disabled).toBe(false));
        await screen.pressByTestIdAsync('team-credential-create-submit');

        await vi.waitFor(() => expect(screen.findByTestId('team-credential-create-submit')?.props.loading).not.toBe(true));
        expect(harness.requestsFor(CREATE_PATH)).toHaveLength(0);
        expect(JSON.stringify(screen.tree.toJSON()))
            .toContain('teams.credentials.directReadiness.state.sourceChanged');
    });

    it('confirms the direct audience once at Submit and retains a cancelled share', async () => {
        const serverId = await addHome();
        answerViewer(serverId, true);
        const first = teamCredentialSourceCandidateFixture({
            candidateId: 'candidate-pool-1',
            label: 'Primary source',
            directExportSupport: 'supported',
        });
        harness.answer(serverId, SOURCES_PATH, {
            body: {
                candidates: [first],
                supportedKinds: ['connected_pool'],
                brokerPresentation: emptyBrokerPresentation(),
            },
        });

        const screen = await renderCreate(serverId);
        await waitForTestId(screen, 'team-credential-create-source');
        await screen.pressByTestIdAsync('team-credential-create-source');
        let picker = shownModals.at(-1);
        let step = picker?.props?.rootStep as { sections: { options: { id: string }[] }[] };
        await act(async () => {
            await (picker?.props?.onSelect as (id: string) => Promise<void>)(step.sections[0]!.options[0]!.id);
        });
        await screen.pressByTestIdAsync('team-credential-create-ceiling:direct_allowed');
        await screen.pressByTestIdAsync('team-credential-create-audience-everyone');
        await screen.pressByTestIdAsync('team-credential-audience-mode:everyone:direct');
        expect(confirmPolicyInvalidation).not.toHaveBeenCalled();
        await vi.waitFor(() => expect(screen.findByTestId('team-credential-create-submit')?.props.disabled).toBe(false));

        confirmPolicyInvalidation.mockResolvedValueOnce(false);
        await screen.pressByTestIdAsync('team-credential-create-submit');
        expect(confirmPolicyInvalidation).toHaveBeenCalledOnce();
        expect(confirmPolicyInvalidation).toHaveBeenCalledWith(
            'teams.credentials.audience.directTitle',
            expect.stringContaining('teams.credentials.audience.everyone'),
            expect.objectContaining({ destructive: true }),
        );
        expect(harness.requestsFor(CREATE_PATH)).toHaveLength(0);
        expect(screen.findByTestId('team-credential-create-submit')?.props.disabled).toBe(false);

        await screen.pressByTestIdAsync('team-credential-create-submit');
        await vi.waitFor(() => expect(harness.requestsFor(CREATE_PATH)).toHaveLength(1));
        expect(confirmPolicyInvalidation).toHaveBeenCalledTimes(2);
        expect(harness.requestsFor(CREATE_PATH)[0]?.input).toMatchObject({ allMembersAllowedRoutes: ['direct'] });
    });

    it('carries the picked unnamed recipient identity into the form, review and direct confirmation', async () => {
        const serverId = await addHome();
        answerViewer(serverId, true);
        harness.answer(serverId, SOURCES_PATH, {
            body: {
                candidates: [teamCredentialSourceCandidateFixture({ directExportSupport: 'supported' })],
                supportedKinds: ['connected_pool'],
                brokerPresentation: emptyBrokerPresentation(),
            },
        });
        const unnamed = accountDisplayProfileFixture('', { name: null, firstName: null });
        harness.answer(serverId, '/v1/teams/members/list', { body: {
            items: [
                teamMembershipFixture({ id: 'membership-river', accountId: 'account-river', account: unnamed }),
                teamMembershipFixture({ id: 'membership-shore', accountId: 'account-shore', account: unnamed }),
            ],
            nextCursor: null,
        } });
        harness.answer(serverId, '/v1/teams/groups/list', { body: { items: [], nextCursor: null } });

        const screen = await renderCreate(serverId);
        await waitForTestId(screen, 'team-credential-create-source');
        await screen.pressByTestIdAsync('team-credential-create-source');
        const source = shownModals.at(-1)?.props;
        const step = source?.rootStep as { sections: { options: { id: string }[] }[] };
        await act(async () => {
            await (source?.onSelect as (id: string) => Promise<void>)(step.sections[0]!.options[0]!.id);
        });
        await screen.pressByTestIdAsync('team-credential-create-ceiling:direct_allowed');
        await screen.pressByTestIdAsync('team-credential-create-audience-add');
        const modal = shownModals.at(-1);
        if (!modal?.component) throw new Error('audience_picker_not_opened');
        const picker = await renderScreen(React.createElement(modal.component, { ...modal.props, onClose: () => {} }));
        const riverHint = 'accountDisplay.shortId(id=river)';
        const shoreHint = 'accountDisplay.shortId(id=shore)';
        await vi.waitFor(() => {
            expect(picker.getTextContent()).toContain(riverHint);
            expect(picker.getTextContent()).toContain(shoreHint);
        });
        await picker.pressByTestIdAsync('team-credential-audience-pick-member:membership-shore');
        await screen.pressByTestIdAsync('team-credential-audience-mode:member:membership-shore:direct');
        const formRecipient = screen.findAllByTestId('team-credential-create-audience-member:membership-shore')[0]?.props.title;
        expect(formRecipient).toContain(shoreHint);
        const { ItemGroup } = await import('@/components/ui/lists/ItemGroup');
        const review = screen.findAllByType(ItemGroup).find(node => node.props.title === 'teams.credentials.create.reviewLabel');
        expect(review?.findAllByProps({ title: formRecipient, detail: 'teams.credentials.delivery.direct' }).length).toBeGreaterThan(0);
        expect(screen.getTextContent()).not.toContain(riverHint);

        await vi.waitFor(() => expect(screen.findByTestId('team-credential-create-submit')?.props.disabled).toBe(false));
        confirmPolicyInvalidation.mockResolvedValueOnce(false);
        await screen.pressByTestIdAsync('team-credential-create-submit');
        expect(confirmPolicyInvalidation).toHaveBeenCalledWith(
            'teams.credentials.audience.directTitle',
            expect.stringContaining(formRecipient),
            expect.objectContaining({ destructive: true }),
        );
        expect(harness.requestsFor(CREATE_PATH)).toHaveLength(0);
    });

    // Child 01 §7.1 rule 5: narrowing withdraws only direct disclosure. The
    // create draft and the edit draft share that one rule with the Home PATCH.
    it('narrows a drafted direct-only grant to no access and a both grant to its broker half', async () => {
        const serverId = await addHome();
        answerViewer(serverId, true);
        harness.answer(serverId, SOURCES_PATH, {
            body: {
                candidates: [teamCredentialSourceCandidateFixture({ directExportSupport: 'supported' })],
                supportedKinds: ['connected_pool'],
                brokerPresentation: emptyBrokerPresentation(),
            },
        });

        const screen = await renderCreate(serverId);
        await waitForTestId(screen, 'team-credential-create-source');
        await screen.pressByTestIdAsync('team-credential-create-source');
        const picker = shownModals.at(-1);
        const step = picker?.props?.rootStep as { sections: { options: { id: string }[] }[] };
        await act(async () => {
            await (picker?.props?.onSelect as (id: string) => Promise<void>)(step.sections[0]!.options[0]!.id);
        });
        const everyoneDetail = () => screen.findAllByTestId('team-credential-create-audience-everyone')[0]?.props.detail;

        await screen.pressByTestIdAsync('team-credential-create-ceiling:direct_allowed');
        await screen.pressByTestIdAsync('team-credential-create-audience-everyone');
        await screen.pressByTestIdAsync('team-credential-audience-mode:everyone:direct');
        expect(everyoneDetail()).toBe('teams.credentials.delivery.direct');
        await screen.pressByTestIdAsync('team-credential-create-ceiling:brokered_only');
        expect(everyoneDetail()).toBe('teams.credentials.audience.everyoneOff');

        await screen.pressByTestIdAsync('team-credential-create-ceiling:direct_allowed');
        await screen.pressByTestIdAsync('team-credential-create-audience-everyone');
        await screen.pressByTestIdAsync('team-credential-audience-mode:everyone:both');
        expect(everyoneDetail()).toBe('teams.credentials.delivery.both');
        await screen.pressByTestIdAsync('team-credential-create-ceiling:brokered_only');
        expect(everyoneDetail()).toBe('teams.credentials.delivery.brokered');
    });

    it('identifies a picked locked Group in the create form and review', async () => {
        const serverId = await addHome();
        answerViewer(serverId, true);
        harness.answer(serverId, SOURCES_PATH, {
            body: { candidates: [teamCredentialSourceCandidateFixture({})], supportedKinds: ['connected_pool'],
                brokerPresentation: emptyBrokerPresentation() },
        });
        harness.answer(serverId, '/v1/teams/groups/list', { body: {
            items: [teamGroupFixture({ id: 'group-locked', name: { kind: 'available',
                label: { content: { t: 'encrypted', c: encodeBase64(new Uint8Array(64).fill(1)) }, recipientEnvelope: null },
            } })], nextCursor: null,
        } });
        const screen = await renderCreate(serverId);
        await waitForTestId(screen, 'team-credential-create-source');
        await screen.pressByTestIdAsync('team-credential-create-source');
        const source = shownModals.at(-1)?.props;
        const step = source?.rootStep as { sections: { options: { id: string }[] }[] };
        await act(async () => {
            await (source?.onSelect as (id: string) => Promise<void>)(step.sections[0]!.options[0]!.id);
        });
        await screen.pressByTestIdAsync('team-credential-create-audience-add');
        const modal = shownModals.at(-1);
        if (!modal?.component) throw new Error('audience_picker_not_opened');
        const picker = await renderScreen(React.createElement(modal.component, { ...modal.props, onClose: () => {} }));
        const option = 'team-credential-audience-pick-group:group-locked';
        await waitForTestId(picker, option);
        const title = 'artifacts.browser.locked.plainTitle';
        // The picker says it already, in the words the chosen row uses.
        await vi.waitFor(() => expect(picker.getTextContent()).toContain(title));
        expect(picker.getTextContent()).not.toContain('shareSheet.group');
        await picker.pressByTestIdAsync(option);
        await vi.waitFor(() => expect(screen.findAllByTestId('team-credential-create-audience-group:group-locked')[0]?.props.title)
            .toBe(title));
        const { ItemGroup } = await import('@/components/ui/lists/ItemGroup');
        const review = screen.findAllByType(ItemGroup).find(node => node.props.title === 'teams.credentials.create.reviewLabel');
        expect(review?.findAllByProps({ title }).length).toBeGreaterThan(0);
        await picker.unmount();

        await screen.pressByTestIdAsync('team-credential-create-limit-subject:team_group');
        const limitPickerIndex = shownModals.length;
        await screen.pressByTestIdAsync('team-credential-create-limit-group-choose');
        const limitPicker = shownModals[limitPickerIndex]?.props;
        expect(limitPicker?.allowedKinds).toEqual(['group']);
        await act(async () => {
            (limitPicker?.onChoose as (principal: { kind: 'group'; id: string; name: string }) => void)({
                kind: 'group', id: 'group-locked', name: 'shareSheet.group',
            });
        });
        expect(screen.findAllByTestId('team-credential-create-limit-group:group-locked')[0]?.props.title).toBe(title);
    });

    it('reaches audience principals through the canonical chooser rather than an inline roster', async () => {
        const serverId = await addHome();
        answerViewer(serverId, true);
        answerProviderConnections(providerOffer('pc_work', 'Work Provider'));
        harness.answer(serverId, SOURCES_PATH, {
            body: { candidates: [], supportedKinds: ['provider_connection'], brokerPresentation: emptyBrokerPresentation() },
        });

        const screen = await renderCreate(serverId);
        await waitForTestId(screen, 'team-credential-create-audience-add');
        await screen.pressByTestIdAsync('team-credential-create-audience-add');

        const picker = shownModals.find((modal) => modal.chrome?.testID === 'team-credential-audience-picker:modal');
        expect(picker).toBeDefined();
        await act(async () => {
            (picker?.props?.onChoose as (principal: { kind: 'group'; id: string; name: string }) => void)({
                kind: 'group', id: 'group-1', name: 'Developers',
            });
        });

        // The chosen principal becomes a row with its delivery chooser open;
        // the rest of the directory stays behind the search field.
        await waitForTestId(screen, 'team-credential-create-audience-group:group-1');
        expect(collectRenderedTestIds(screen.tree.toJSON()))
            .toContain('team-credential-audience-mode:group:group-1:brokered');
    });

    it('offers the Home’s own pinned source binding unchanged and lands on the created resource', async () => {
        const serverId = await addHome();
        answerViewer(serverId, true);
        const candidate = teamCredentialSourceCandidateFixture({});
        harness.answer(serverId, SOURCES_PATH, { body: {
            candidates: [candidate],
            supportedKinds: ['connected_pool'],
            brokerPresentation: {
                selectedTarget: null,
                eligibleTargets: [{ machineId: 'machine-broker', displayName: 'Office Mac', availability: 'offline' }],
                selectedPool: null,
                eligiblePools: [],
            },
        } });
        answerRequestPolicySupport(serverId, 'pool-model');

        const screen = await renderCreate(serverId);
        await waitForTestId(screen, 'team-credential-create-source');
        await vi.waitFor(() => expect(harness.requestsFor(SOURCES_PATH)).toHaveLength(1));

        await screen.pressByTestIdAsync('team-credential-create-source');
        const picker = shownModals.find((modal) => modal.chrome?.testID === 'team-credential-source-picker:modal');
        expect(picker).toBeDefined();
        const step = picker?.props?.rootStep as { sections: { options: { id: string }[] }[] };
        await act(async () => {
            (picker?.props?.onSelect as (id: string) => void)(step.sections[0]!.options[0]!.id);
        });

        selectBrokerMachine(screen, 'machine-broker');
        await screen.pressByTestIdAsync('team-credential-create-audience-everyone');
        await screen.pressByTestIdAsync('team-credential-audience-mode:everyone:brokered');
        await screen.pressByTestIdAsync('team-credential-create-use-policy:team_context_required');
        await screen.pressByTestIdAsync('team-credential-create-policy-protocol:openai_responses');
        act(() => screen.changeTextByTestId('team-credential-create-limit-maximum', '100'));
        await vi.waitFor(() => expect(screen.findByTestId('team-credential-create-submit')?.props.disabled).toBe(false));
        await screen.pressByTestIdAsync('team-credential-create-submit');
        await vi.waitFor(() => expect(harness.requestsFor(CREATE_PATH)).toHaveLength(1));

        const sent = harness.requestsFor(CREATE_PATH)[0]!.input as Record<string, unknown>;
        // The binding is forwarded byte for byte. A client that rebuilt it would
        // either drop the pinned Pool lifetime or carry a stale one, and the
        // offer would silently follow a Pool that had been recreated.
        expect(sent).toMatchObject({
            teamId: 'team-1',
            displayName: { content: { t: 'plain', v: candidate.label }, recipients: [] },
            deliveryPolicy: { preferredAllowedModes: ['brokered'] },
            source: candidate.source,
            sessionUsePolicy: 'team_context_required',
            brokerPlacement: { kind: 'machine', machineId: 'machine-broker' },
            requestPolicy: {
                allowedProtocolKinds: ['openai_responses'],
                allowedModelIds: null,
                reasoningEffort: null,
            },
            allMembersAllowedRoutes: ['brokered'],
            groupGrants: [],
            memberGrants: [],
            usageLimits: [{
                subjectKind: 'resource', subjectId: '', period: 'month',
                metric: 'inference_requests', maximum: '100', enabled: true,
            }],
        });
    });

    it('takes the only computer that is on, shows it, and lets it be changed', async () => {
        const serverId = await addHome();
        answerViewer(serverId, true);
        const candidate = teamCredentialSourceCandidateFixture({});
        harness.answer(serverId, SOURCES_PATH, { body: {
            candidates: [candidate],
            supportedKinds: ['connected_pool'],
            brokerPresentation: {
                selectedTarget: null,
                eligibleTargets: [
                    { machineId: 'machine-a', displayName: 'Old laptop', availability: 'offline' },
                    { machineId: 'machine-broker', displayName: 'Office Mac', availability: 'available' },
                ],
                selectedPool: null,
                eligiblePools: [],
            },
        } });
        answerRequestPolicySupport(serverId, 'pool-model');

        const screen = await renderCreate(serverId);
        await waitForTestId(screen, 'team-credential-create-review-broker');
        const reviewed = () => screen.findAllByTestId('team-credential-create-review-broker')[0]?.props.detail;
        const chosen = () => screen.findByType('MachineAdministrationTargetSelector').props.selection.selectedTarget?.machineId ?? null;
        await vi.waitFor(() => expect(chosen()).toBe('machine-broker'));
        const taken = reviewed();
        expect(taken).not.toBe('teams.credentials.detail.brokerNone');

        await vi.waitFor(() => expect(harness.requestsFor(SOURCES_PATH)).toHaveLength(1));
        await screen.pressByTestIdAsync('team-credential-create-source');
        const picker = shownModals.find((modal) => modal.chrome?.testID === 'team-credential-source-picker:modal');
        const step = picker?.props?.rootStep as { sections: { options: { id: string }[] }[] };
        await act(async () => {
            (picker?.props?.onSelect as (id: string) => void)(step.sections[0]!.options[0]!.id);
        });
        await screen.pressByTestIdAsync('team-credential-create-audience-everyone');
        await screen.pressByTestIdAsync('team-credential-audience-mode:everyone:brokered');
        await vi.waitFor(() => expect(screen.findByTestId('team-credential-create-submit')?.props.disabled).toBe(false));

        // Taking it back asks again instead of putting the same computer in once more.
        act(() => screen.findByType('MachineAdministrationTargetSelector').props.selection.clearTarget());
        expect(chosen()).toBeNull();
        expect(screen.findByTestId('team-credential-create-submit')?.props.disabled).toBe(true);

        selectBrokerMachine(screen, 'machine-a');
        expect(chosen()).toBe('machine-a');
        await screen.pressByTestIdAsync('team-credential-create-submit');
        await vi.waitFor(() => expect(harness.requestsFor(CREATE_PATH)).toHaveLength(1));
        expect(harness.requestsFor(CREATE_PATH)[0]!.input)
            .toMatchObject({ brokerPlacement: { kind: 'machine', machineId: 'machine-a' } });
    });

    it('resolves a named-member limit through the shared principal picker and submits the Account id', async () => {
        const serverId = await addHome();
        answerViewer(serverId, true);
        const candidate = teamCredentialSourceCandidateFixture({});
        harness.answer(serverId, SOURCES_PATH, { body: {
            candidates: [candidate],
            supportedKinds: ['connected_pool'],
            brokerPresentation: {
                selectedTarget: null,
                eligibleTargets: [{ machineId: 'machine-broker', displayName: 'Office Mac', availability: 'available' }],
                selectedPool: null,
                eligiblePools: [],
            },
        } });

        const screen = await renderCreate(serverId);
        await waitForTestId(screen, 'team-credential-create-source');
        await vi.waitFor(() => expect(harness.requestsFor(SOURCES_PATH)).toHaveLength(1));
        await vi.waitFor(() => expect(screen.findByTestId('team-credential-create-source')?.props.disabled).not.toBe(true));
        await screen.pressByTestIdAsync('team-credential-create-source');
        const sourcePicker = shownModals.find((modal) => modal.chrome?.testID === 'team-credential-source-picker:modal');
        const sourceStep = sourcePicker?.props?.rootStep as { sections: { options: { id: string }[] }[] };
        act(() => {
            (sourcePicker?.props?.onSelect as (id: string) => void)(sourceStep.sections[0]!.options[0]!.id);
        });
        selectBrokerMachine(screen, 'machine-broker');
        await screen.pressByTestIdAsync('team-credential-create-audience-everyone');
        await screen.pressByTestIdAsync('team-credential-audience-mode:everyone:brokered');
        await screen.pressByTestIdAsync('team-credential-create-limit-subject:team_member');
        await screen.pressByTestIdAsync('team-credential-create-limit-member-choose');
        const memberPicker = shownModals.find((modal) => modal.chrome?.testID === 'team-credential-audience-picker:modal');
        expect(memberPicker?.props?.allowedKinds).toEqual(['member']);
        act(() => {
            (memberPicker?.props?.onChoose as (principal: { kind: 'member'; id: string; accountId: string; name: string }) => void)({
                kind: 'member', id: 'membership-maya', accountId: 'account-maya', name: 'Maya',
            });
        });
        act(() => screen.changeTextByTestId('team-credential-create-limit-maximum', '10'));
        await vi.waitFor(() => expect(screen.findByTestId('team-credential-create-submit')?.props.disabled).toBe(false));
        await screen.pressByTestIdAsync('team-credential-create-submit');
        await vi.waitFor(() => expect(harness.requestsFor(CREATE_PATH)).toHaveLength(1));

        expect(harness.requestsFor(CREATE_PATH)[0]?.input).toMatchObject({
            usageLimits: [{ subjectKind: 'team_member', subjectId: 'account-maya' }],
        });
    });

    it('keeps the filled-in form while the Team is read again, and shares afterwards', async () => {
        const serverId = await addHome();
        answerViewer(serverId, true);
        harness.answer(serverId, SOURCES_PATH, { body: {
            candidates: [teamCredentialSourceCandidateFixture({ directExportSupport: 'supported' })],
            supportedKinds: ['connected_pool'], brokerPresentation: emptyBrokerPresentation(),
        } });
        const screen = await renderCreate(serverId);
        await chooseFirstSource(screen);
        await screen.pressByTestIdAsync('team-credential-create-ceiling:direct_allowed');
        await screen.pressByTestIdAsync('team-credential-create-audience-everyone');
        await screen.pressByTestIdAsync('team-credential-audience-mode:everyone:direct');
        act(() => screen.changeTextByTestId('team-credential-create-name', 'Half-typed'));
        await vi.waitFor(() => expect(screen.findByTestId('team-credential-create-submit')?.props.disabled).toBe(false));

        const { invalidateTeamSnapshot } = await import('@/sync/store/teams/teamsSnapshots');
        const { refreshTeam } = await import('@/sync/engine/teams/teamsDirectoryEngine');
        const scope = { serverId, accountId: 'account-ada' };
        const address = { serverId, teamId: 'team-1' };
        await act(async () => { invalidateTeamSnapshot(scope, address); });
        expect(screen.findByTestId('team-credential-create-forbidden')).toBeNull();
        expect(screen.findByTestId('team-credential-create-name')?.props).toMatchObject({ value: 'Half-typed', editable: true });
        expect(screen.findByTestId('team-credential-create-submit')?.props.disabled).toBe(true);

        await act(async () => { await refreshTeam(scope, address); });
        await vi.waitFor(() => expect(screen.findByTestId('team-credential-create-submit')?.props.disabled).toBe(false));
        expect(screen.findByTestId('team-credential-create-name')?.props.value).toBe('Half-typed');
        await screen.pressByTestIdAsync('team-credential-create-submit');
        await vi.waitFor(() => expect(harness.requestsFor(CREATE_PATH)).toHaveLength(1));
    });

    it.each([
        { title: 'finds the existing Team offer after the first reply is lost', firstReply: 'lost' },
        { title: 'seals the Team offer for the new member after a definite refusal', firstReply: 'refused' },
        { title: 'keeps one sealed Team offer when Broker preparation needs a retry', firstReply: 'broker' },
    ] as const)('$title', async ({ firstReply }) => {
        const accountId = 'account-ada';
        const credentials = { token: createAccountTokenForTests(accountId, { currentAccount: true }),
            secret: encodeBase64(new Uint8Array(32).fill(52), 'base64url') };
        const encryption = await createEncryptionFromAuthCredentials(credentials);
        if (!encryption) throw new Error('Expected the Home encryption fixture to open');
        const homeId = 'srv_team_offer_retry';
        const { serverId, currentness } = await addSealingAccountHomeForTests(harness, {
            name: 'Team offer Home', serverUrl: 'https://team-offer.example',
            accountId, serverIdentityId: homeId, credentials, currentAccount: true,
            teamsEnabled: true, credentialResourcesEnabled: true,
        });
        const broker = firstReply === 'broker';
        if (broker) {
            const appConfig = await import('@/sync/runtime/appConfig');
            vi.spyOn(appConfig, 'loadAppConfig').mockReturnValue({ happierCloudBrokerPin: {
                v: 1, brokerId: 'retry-broker', homeId, homeOrigin: 'https://team-offer.example',
                callbackUrl: 'https://broker.test/v1/broker/oauth/callback', appCallbackUrl: 'https://app.test/oauth/broker/callback',
                wrappingKey: { keyId: 'retry-key', publicKey: 'unused-before-enrollment' }, proofLifetimeMs: 55_000,
            } });
        }
        const kv = createAccountKvHttpFixture();
        for (const path of ['/v1/kv/bulk', '/v1/kv']) {
            harness.answer(serverId, path, { select: async (_input, request) => {
                const response = await kv.handleFetch(request.url, request.init);
                if (!response) throw new Error('Expected the Account record route');
                return { status: response.status, body: await response.json() };
            } });
        }
        await harness.selectHomes([serverId]);
        harness.answer(serverId, TEAM_GET_PATH, { body: teamSummaryFixture({ capabilities: teamCapabilitiesFixture({}) }) });
        answerViewer(serverId, true);
        const hostedSource = { v: 1, kind: 'connected_account', credentialIncarnation: 'hosted-account',
            target: { kind: 'account', account: { service: { pluginId: 'test.hosted', localId: 'directory' }, accountId: 'retry' } },
        } as const;
        harness.answer(serverId, SOURCES_PATH, { body: {
            candidates: [teamCredentialSourceCandidateFixture(broker
                ? { source: hostedSource, memberCount: null, directExportSupport: 'unsupported', secretLocation: 'broker' }
                : { directExportSupport: 'supported' })],
            supportedKinds: [broker ? 'connected_account' : 'connected_pool'], brokerPresentation: emptyBrokerPresentation(),
        } });
        harness.answer(serverId, '/v1/account/profile', { body: teamCredentialPoolProfileFixture({ id: accountId }) });
        const author = {
            account: { kind: 'account', accountId, firstName: null, lastName: null, username: null, avatarUrl: null },
            readiness: { status: 'available', contentPublicKey: encodeBase64(encryption.contentDataKey),
                contentPublicKeyFingerprint: computeContentPublicKeyFingerprint(encryption.contentDataKey) },
            envelopeStatus: 'missing', recipientEd25519Pk: currentness.recipientEd25519Pk,
            signedXWingRecipient: currentness.signedXWingRecipient,
        } as const;
        const newMemberId = 'account-grace';
        const newMemberSecret = new Uint8Array(32).fill(61);
        const newMemberEncryption = await createEncryptionFromAuthCredentials({
            token: createAccountTokenForTests(newMemberId),
            secret: encodeBase64(newMemberSecret, 'base64url'),
        });
        if (!newMemberEncryption) throw new Error('Expected the new member encryption fixture to open');
        const { projection: newMemberProjection } = await makeSignedAccountResourceRecipient({
            homeId, accountId: newMemberId, recoverySecret: newMemberSecret,
        });
        const newMember = {
            account: { ...author.account, accountId: newMemberId },
            readiness: { status: 'available', contentPublicKey: encodeBase64(newMemberEncryption.contentDataKey),
                contentPublicKeyFingerprint: computeContentPublicKeyFingerprint(newMemberEncryption.contentDataKey) },
            envelopeStatus: 'missing',
            ...newMemberProjection,
        } as const;
        let memberJoined = false;
        harness.answer(serverId, '/v1/account/private-labels/recipient-census', { select: () => ({ body:
            PrivateLabelRecipientCensusResponseV1Schema.parse({
                contentEncryptionMode: 'e2ee',
                recipients: memberJoined ? [author, newMember] : [author],
            }),
        }) });
        const materialProtocol = await import('@happier-dev/protocol/teams/credentials/directMaterialV1');
        let brokerPreparations = 0;
        let firstSubmission: ReturnType<typeof TeamCredentialResourceCreateInputV1Schema.parse> | null = null;
        harness.answer(serverId, CREATE_PATH, { select: input => {
            const submitted = TeamCredentialResourceCreateInputV1Schema.parse(input);
            if (submitted.teamId !== 'team-1') throw new Error('Expected the Team offer');
            if (!firstSubmission) {
                firstSubmission = submitted;
                if (firstReply === 'lost') return { dispatchThenFail: true };
                if (broker) {
                    const { teamCredentialDirectMaterialPathV1 } = materialProtocol;
                    harness.answer(serverId, teamCredentialDirectMaterialPathV1({ teamId: 'team-1', resourceId: submitted.resourceId }), {
                        select: () => ++brokerPreparations === 1
                            ? { status: 503, body: { error: 'broker_unavailable' } }
                            : { body: { resourceRevision: 1, sourceVersion: 'csr_123456789ABCDEFGHJKMNPQRST',
                                sourceMemberKey: 'retry-member', recipients: [], nextCursor: null } },
                    });
                } else memberJoined = true;
            }
            if (memberJoined && !submitted.displayName.recipients.some(recipient => recipient.accountId === newMemberId)) {
                return { status: 400, body: { error: 'invalid_resource_input' } };
            }
            if (submitted.resourceId !== firstSubmission.resourceId
                || (firstReply !== 'refused' && JSON.stringify(submitted.displayName) !== JSON.stringify(firstSubmission.displayName))) {
                return { status: 409, body: { error: 'resource_changed' } };
            }
            return { body: teamCredentialResourceFixture({
                id: submitted.resourceId, teamId: submitted.teamId, revision: 1, source: submitted.source,
                displayName: projectPrivateLabelForRecipientV1({ stored: submitted.displayName, recipientAccountId: accountId }),
                deliveryPolicy: submitted.deliveryPolicy, brokerPlacement: submitted.brokerPlacement,
            }) };
        } });

        const screen = await renderCreate(serverId);
        await chooseFirstSource(screen);
        if (!broker) await screen.pressByTestIdAsync('team-credential-create-ceiling:direct_allowed');
        await screen.pressByTestIdAsync('team-credential-create-audience-everyone');
        await screen.pressByTestIdAsync(`team-credential-audience-mode:everyone:${broker ? 'brokered' : 'direct'}`);
        const submit = 'team-credential-create-submit';
        await vi.waitFor(() => expect(screen.findByTestId(submit)?.props.disabled).toBe(false));
        await screen.pressByTestIdAsync(submit);
        await vi.waitFor(() => expect(harness.requestsFor(CREATE_PATH)).toHaveLength(1));
        if (broker) await vi.waitFor(() => expect(brokerPreparations).toBe(1));
        await vi.waitFor(() => expect(screen.findByTestId(submit)?.props.disabled).toBe(false));
        expect(routerReplace).not.toHaveBeenCalled();

        await screen.pressByTestIdAsync(submit);
        await vi.waitFor(() => expect(harness.requestsFor(CREATE_PATH)).toHaveLength(2));
        const [first, retry] = harness.requestsFor(CREATE_PATH).map(request =>
            TeamCredentialResourceCreateInputV1Schema.parse(request.input));
        expect(first!.displayName.recipients.map(recipient => recipient.accountId)).not.toContain(newMemberId);
        expect(retry!.resourceId).toBe(first!.resourceId);
        if (firstReply === 'refused') {
            expect(retry!.displayName.recipients.map(recipient => recipient.accountId)).toContain(newMemberId);
        } else {
            expect(JSON.stringify(retry!.displayName)).toBe(JSON.stringify(first!.displayName));
        }
        await vi.waitFor(() => expect(routerReplace).toHaveBeenCalledWith(expect.stringContaining(first!.resourceId)));
        if (broker) expect(brokerPreparations).toBe(2);
    });

    it('does not ask for sources a viewer the Home refuses to let offer', async () => {
        const serverId = await addHome();
        answerViewer(serverId, false);

        const screen = await renderCreate(serverId);
        await waitForTestId(screen, 'team-credential-create-forbidden');

        // The refusal is the Home's own projected decision, so the screen does
        // not open a read it already knows will be denied.
        expect(harness.requestsFor(SOURCES_PATH)).toHaveLength(0);
    });

    it('says under Share, with no checkbox, that sharing confirms the provider terms allow it and links the Team terms', async () => {
        const { requestOpenExternalUrl } = await import('@/utils/url/requestOpenExternalUrl');
        const serverId = await addHome();
        answerViewer(serverId, true);
        harness.answer(serverId, SOURCES_PATH, { body: { candidates: [teamCredentialSourceCandidateFixture({})], supportedKinds: ['connected_pool'], brokerPresentation: emptyBrokerPresentation() } });
        const screen = await renderCreate(serverId);
        // Share is on screen either way, so a missing notice fails here instead of waiting out the test.
        await waitForTestId(screen, 'team-credential-create-submit');
        expect(screen.findByTestId('team-credential-create-sharing-terms')).not.toBeNull();
        expect(screen.getTextContent()).toContain('teams.credentials.create.sharingTerms');
        // A notice, not a gate: Share's readiness never waits on accepting it.
        expect(screen.tree.root.findAll((node) => node.props.accessibilityRole === 'checkbox')).toHaveLength(0);
        await screen.pressByTestIdAsync('team-credential-create-sharing-terms-link');
        expect(requestOpenExternalUrl).toHaveBeenCalledWith('https://docs.happier.dev/legal/terms#610-teams');
    });

    it.each([true, false])('cancels the complete local draft without creating any resource (page before it: %s)', async (canGoBack) => {
        history.canGoBack = canGoBack;
        const serverId = await addHome();
        answerViewer(serverId, true);
        harness.answer(serverId, SOURCES_PATH, { body: { candidates: [teamCredentialSourceCandidateFixture({})], supportedKinds: ['connected_pool'], brokerPresentation: emptyBrokerPresentation() } });
        const screen = await renderCreate(serverId);
        await waitForTestId(screen, 'team-credential-create-cancel');
        await screen.pressByTestIdAsync('team-credential-create-cancel');
        expect(routerBack).toHaveBeenCalledTimes(canGoBack ? 1 : 0);
        expect(routerReplace.mock.calls).toEqual(canGoBack ? [] : [[`/settings/teams/${encodeURIComponent(serverId)}/team-1/credentials`]]);
        expect(harness.requestsFor(CREATE_PATH)).toHaveLength(0);
    });

    it('keeps a source this Team already offers visible and unselectable', async () => {
        const serverId = await addHome();
        harness.answer(serverId, LIST_PATH, {
            body: {
                resources: [teamCredentialResourceFixture({})],
                viewer: teamCredentialViewerFixture({ manageCredentials: true, offerOwnCredential: true }),
            },
        });
        harness.answer(serverId, SOURCES_PATH, {
            body: {
                candidates: [teamCredentialSourceCandidateFixture({ offeredByResourceId: 'resource-1' })],
                supportedKinds: ['connected_pool'],
                brokerPresentation: emptyBrokerPresentation(),
            },
        });

        const screen = await renderCreate(serverId);
        await waitForTestId(screen, 'team-credential-create-source');
        await vi.waitFor(() => expect(harness.requestsFor(SOURCES_PATH)).toHaveLength(1));

        await screen.pressByTestIdAsync('team-credential-create-source');
        const picker = shownModals.find((modal) => modal.chrome?.testID === 'team-credential-source-picker:modal');
        const step = picker?.props?.rootStep as { sections: { options: { id: string; disabled?: boolean }[] }[] };
        // Hiding it would leave someone hunting for a source that is right in
        // front of them; offering it again would give the Team two policies over
        // one credential with no rule for which wins.
        expect(step.sections[0]?.options[0]).toMatchObject({ disabled: true });

        await act(async () => {
            (picker?.props?.onSelect as (id: string) => void)('candidate-pool-1');
        });
        expect(collectRenderedTestIds(screen.tree.toJSON())).toContain('team-credential-create-submit');
        expect(harness.requestsFor(CREATE_PATH)).toHaveLength(0);
    });

    it('names the source families this Home cannot offer instead of implying you own none', async () => {
        const serverId = await addHome();
        answerViewer(serverId, true);
        harness.answer(serverId, SOURCES_PATH, {
            body: { candidates: [], supportedKinds: ['connected_pool'], brokerPresentation: emptyBrokerPresentation() },
        });

        const screen = await renderCreate(serverId);
        await waitForTestId(screen, 'team-credential-create-source');
        await vi.waitFor(() => expect(harness.requestsFor(SOURCES_PATH)).toHaveLength(1));

        // "You own none" and "this Home cannot offer connected accounts" imply
        // different next actions, so both are stated rather than collapsed.
        const rendered = JSON.stringify(screen.tree.toJSON());
        expect(rendered).toContain('teams.credentials.create.sourceEmpty');
        expect(rendered).toContain('teams.credentials.create.sourceUnsupported');
    });
});
