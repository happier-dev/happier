import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { ProviderConnectionIdSchema } from '@happier-dev/protocol/providers/ids';
import { ProviderConnectionSecurityFingerprintV1Schema } from '@happier-dev/protocol/providers/fingerprints';
import { PROVIDER_BROKER_OPEN_HTTP_PATH_V1 } from '@happier-dev/protocol/providers/brokerRouteGrantV1';
import { TEAM_CREDENTIAL_EXTERNAL_PROVIDER_PROTOCOLS_V1 } from '@happier-dev/protocol/teams/credentials/externalProviderApiV1';
import { MachinePoolPrivateLabelProjectionV1Schema } from '@happier-dev/protocol/machines/pools/v1';
import { TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1, TeamCredentialResourceEntitledPageV1Schema } from '@happier-dev/protocol/teams';

import { collectRenderedTestIds } from '@/dev/testkit/render/collectRenderedTestIds';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { flushHookEffects } from '@/dev/testkit/hooks/flushHookEffects';
import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import {
    teamCapabilitiesFixture,
    teamCredentialDisplayNameFixture,
    teamCredentialResourceFixture,
    teamCredentialViewerFixture,
    teamSummaryFixture,
} from '@/dev/testkit/fixtures/teamFixtures';

import { installSettingsViewCommonModuleMocks } from '../../settingsViewTestHelpers';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ENTITLED_PATH = '/v1/teams/credential-resources/entitled/list';
const modalConfirm = vi.hoisted(() => vi.fn(async () => true));
const routerPush = vi.hoisted(() => vi.fn());

installSettingsViewCommonModuleMocks({
    router: async () => ({
        useRouter: () => ({ push: routerPush, back: vi.fn(), replace: vi.fn() }),
        useNavigation: () => ({ setOptions: vi.fn() }),
        useLocalSearchParams: () => ({}),
    }),
    modal: async () => {
        const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
        return createModalModuleMock({ spies: { confirm: modalConfirm } }).module;
    },
});

const harness = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(harness);
// Resolve the real Action and review graphs before per-case interaction deadlines.
const restoreActionExecutorLoader = await (await import('@/dev/testkit/harness/actionHomesHttpHarness')).installRealActionExecutorModuleLoader();
await import('@/components/approvals/ActionConfirmationReview');
afterAll(restoreActionExecutorLoader);
vi.doUnmock('@/sync/domains/state/storage');
const { resetTeamsSnapshotsForTests } = await import('@/sync/store/teams/teamsSnapshots');
const { resetTeamsDirectoryEngineForTests } = await import('@/sync/engine/teams/teamsDirectoryEngine');
const { resetTeamActionClientForTests } = await import('@/sync/ops/teams/teamActionClient');
// Keep cold module transformation outside the interaction timeout on a saturated host.
const { TeamCredentialDetailScreen } = await import('./TeamCredentialDetailScreen');

const TEAM_GET_PATH = '/v1/teams/get';
const LIST_PATH = '/v1/teams/credential-resources/list';
const GET_PATH = '/v1/teams/credential-resources/get';
const UPDATE_PATH = '/v1/teams/credential-resources/update';
const DELETE_PATH = '/v1/teams/credential-resources/delete';
const PREPARATION_READ_PATH = '/v2/teams/team-1/credential-resources/resource-1/direct-material?view=readiness';
const ARTIFACT_CREATE_PATH = '/v1/artifacts';

beforeEach(async () => {
    resetTeamsSnapshotsForTests();
    resetTeamsDirectoryEngineForTests();
    resetTeamActionClientForTests();
    await harness.reset();
    await harness.selectHomes([]);
    modalConfirm.mockReset();
    modalConfirm.mockResolvedValue(true);
    routerPush.mockReset();
});

afterEach(standardCleanup);

describe('TeamCredentialDetailScreen', () => {
    it.each([
        { approved: false, withFailureDetail: false }, { approved: true, withFailureDetail: false },
        { approved: false, withFailureDetail: true }, { approved: true, withFailureDetail: true },
    ])('keeps the typed Test cause and request ID in Details ($approved, detail=$withFailureDetail)', async ({ approved, withFailureDetail }) => {
        const serverId = await harness.addHome({
            name: 'Home A', serverUrl: 'https://home-a.example', accountId: 'account-ada',
            teamsEnabled: true, credentialResourcesEnabled: true,
        });
        await harness.selectHomes([serverId]);
        harness.answer(serverId, TEAM_GET_PATH, { body: teamSummaryFixture({ capabilities: teamCapabilitiesFixture({}) }) });
        harness.answer(serverId, GET_PATH, { body: teamCredentialResourceFixture() });
        harness.answer(serverId, '/v1/teams/credential-resources/test', { body: {
            result: 'needs_attention', code: withFailureDetail ? 'upstream_unavailable' : 'connected_service_credential_reconnect_required', requestId: 'test-request-1106',
            readiness: withFailureDetail ? { kind: 'source_unavailable' } : { kind: 'source_unavailable', reason: 'connected_service_credential_reconnect_required' },
            recovery: 'Reconnect the shared account and try again.',
            ...(withFailureDetail ? { failureDetail: { code: 'source_invalid', stage: 'application_response', httpStatus: 403 } } : {}),
        } });
        if (approved) await harness.requireUiApproval(serverId, 'teams.credentials.test');
        const { SurfaceStateCard } = await import('@/components/ui/surfaces/SurfaceStateCard');
        const screen = await renderScreen(<TeamCredentialDetailScreen serverId={serverId} teamId="team-1" resourceId="resource-1" />);
        await vi.waitFor(() => expect(collectRenderedTestIds(screen.tree.toJSON())).toContain('team-credential-test'));
        await screen.pressByTestIdAsync('team-credential-test');
        expect(harness.artifacts(serverId).list()).toHaveLength(0);
        expect(modalConfirm).toHaveBeenCalledTimes(approved ? 1 : 0);
        await vi.waitFor(() => {
            const details = screen.findAllByType(SurfaceStateCard).find(row => row.props.testID === 'team-credential-test-result');
            expect(details?.props.diagnosticCode).toBe(withFailureDetail ? 'source_invalid' : 'connected_service_credential_reconnect_required');
            expect(details?.props.diagnosticDetail).toContain('test-request-1106');
            if (withFailureDetail) {
                expect(details?.props.diagnosticDetail).toContain('application_response');
                expect(details?.props.diagnosticDetail).toContain('403');
            }
        });
        expect(screen.getTextContent()).not.toContain('test-request-1106');
        expect(screen.getTextContent()).not.toContain('connected_service_credential_reconnect_required');
        expect(screen.getTextContent()).not.toContain('application_response');
        await screen.pressByTestIdAsync('team-credential-test-result-details-toggle');
        expect(screen.getTextContent()).toContain('test-request-1106');
        expect(screen.getTextContent()).toContain(withFailureDetail ? 'source_invalid' : 'connected_service_credential_reconnect_required');
        if (withFailureDetail) {
            expect(screen.getTextContent()).toContain('application_response');
            expect(screen.getTextContent()).toContain('403');
        }
    });

    it('says that this Account cannot open the name of an encrypted share', async () => {
        const serverId = await harness.addHome({
            name: 'Home A', serverUrl: 'https://home-a.example', accountId: 'account-ada',
            teamsEnabled: true, credentialResourcesEnabled: true,
        });
        await harness.selectHomes([serverId]);
        harness.answer(serverId, TEAM_GET_PATH, { body: teamSummaryFixture({ capabilities: teamCapabilitiesFixture({}) }) });
        harness.answer(serverId, GET_PATH, { body: teamCredentialResourceFixture({
            custodianAccountId: 'account-grace', sourceOwnerDisplayName: 'Grace Hopper', source: null, sourcePresentation: null, readiness: { kind: 'broker_unavailable', reason: 'projection_unavailable' },
            displayName: { content: { t: 'encrypted', c: encodeBase64(new Uint8Array(64).fill(1)) }, recipientEnvelope: null },
        }) });
        const screen = await renderScreen(<TeamCredentialDetailScreen serverId={serverId} teamId="team-1" resourceId="resource-1" />);
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('artifacts.browser.locked.plainTitle'));
        expect(screen.getTextContent()).toContain('artifacts.browser.locked.plainHint');
        expect(screen.getTextContent()).toContain('session.sharing.sharedBy(name=Grace Hopper)');
    });

    it('renders a deep-linked administration resource that is absent from the first list page', async () => {
        const serverId = await harness.addHome({
            name: 'Home A', serverUrl: 'https://home-a.example', accountId: 'account-ada',
            teamsEnabled: true, credentialResourcesEnabled: true,
        });
        await harness.selectHomes([serverId]);
        harness.answer(serverId, TEAM_GET_PATH, {
            body: teamSummaryFixture({ capabilities: teamCapabilitiesFixture({}) }),
        });
        harness.answer(serverId, LIST_PATH, {
            body: {
                resources: Array.from({ length: 50 }, (_, index) => teamCredentialResourceFixture({
                    id: `resource-${index + 1}`,
                    displayName: `Credential ${index + 1}`,
                })),
                nextCursor: 'page-2',
                viewer: teamCredentialViewerFixture({ manageCredentials: true }),
            },
        });
        harness.answer(serverId, GET_PATH, {
            body: teamCredentialResourceFixture({ id: 'resource-51', displayName: 'Deep-linked credential' }),
        });

        const { TeamCredentialDetailScreen } = await import('./TeamCredentialDetailScreen');
        const screen = await renderScreen(
            <TeamCredentialDetailScreen serverId={serverId} teamId="team-1" resourceId="resource-51" />,
        );
        await vi.waitFor(() => expect(screen.findByTestId('team-credential-state')).not.toBeNull());

        expect(screen.getTextContent()).toContain('Deep-linked credential');
        expect(harness.requestsFor(LIST_PATH)).toHaveLength(0);
        expect(harness.requestsFor(GET_PATH)).toHaveLength(1);
    });

    it.each([
        {
            name: 'disabled',
            home: { credentialResourcesExternalApiEnabled: false },
        },
        {
            name: 'missing its deployment capability',
            home: { credentialResourcesExternalApiEnabled: true },
        },
    ])('does not offer External API navigation when the capability is $name', async ({ home }) => {
        const serverId = await harness.addHome({
            name: 'Home A', serverUrl: 'https://home-a.example', accountId: 'account-ada',
            teamsEnabled: true, credentialResourcesEnabled: true,
            ...home,
        });
        await harness.selectHomes([serverId]);
        harness.answer(serverId, TEAM_GET_PATH, {
            body: teamSummaryFixture({ capabilities: teamCapabilitiesFixture({}) }),
        });
        harness.answer(serverId, GET_PATH, {
            body: teamCredentialResourceFixture({ id: 'resource-1' }),
        });

        const { TeamCredentialDetailScreen } = await import('./TeamCredentialDetailScreen');
        const screen = await renderScreen(
            <TeamCredentialDetailScreen serverId={serverId} teamId="team-1" resourceId="resource-1" />,
        );
        await vi.waitFor(() => expect(screen.findByTestId('team-credential-state')).not.toBeNull());

        expect(screen.findByTestId('team-credential-open-external-api')).toBeNull();
    });

    it.each([
        { name: 'offers', readOwnExternalApiKeys: true as const, available: true, shown: true },
        { name: 'does not offer', readOwnExternalApiKeys: undefined, available: true, shown: false },
        { name: 'does not offer deployment recovery in place of', readOwnExternalApiKeys: true as const, available: false, shown: false },
    ])('$name the External API page to the member who shared the credential (use: $readOwnExternalApiKeys, available: $available)', async ({ readOwnExternalApiKeys, available, shown }) => {
        const serverId = await harness.addHome({
            name: 'Home A', serverUrl: 'https://home-a.example', accountId: 'account-ada',
            teamsEnabled: true, credentialResourcesEnabled: true,
            credentialResourcesExternalApiEnabled: true,
            credentialResourcesExternalApiAvailability: available
                ? { available: true, baseUrl: 'https://home-a.example/api/provider-broker/v1', protocols: [...TEAM_CREDENTIAL_EXTERNAL_PROVIDER_PROTOCOLS_V1] }
                : { available: false, reason: 'home_not_public_https' },
        });
        await harness.selectHomes([serverId]);
        harness.answer(serverId, TEAM_GET_PATH, {
            body: teamSummaryFixture({ viewerRole: 'member', capabilities: teamCapabilitiesFixture({}) }),
        });
        harness.answer(serverId, GET_PATH, { body: teamCredentialResourceFixture({
            capabilities: {
                manageAudience: false, managePolicy: false, manageLimits: false,
                updateBrokerPlacement: true, narrowDisclosure: false, widenDisclosure: false,
                refreshDirectMaterial: false, disable: true, enable: false, delete: true,
                ...(readOwnExternalApiKeys ? { readOwnExternalApiKeys } : {}),
            },
        }) });

        const { TeamCredentialDetailScreen } = await import('./TeamCredentialDetailScreen');
        const screen = await renderScreen(
            <TeamCredentialDetailScreen serverId={serverId} teamId="team-1" resourceId="resource-1" />,
        );
        await vi.waitFor(() => expect(screen.findByTestId('team-credential-state')).not.toBeNull());

        if (!shown) {
            expect(screen.findByTestId('team-credential-open-external-api')).toBeNull();
            return;
        }
        await vi.waitFor(() => expect(screen.findByTestId('team-credential-open-external-api')).not.toBeNull());
        await screen.pressByTestIdAsync('team-credential-open-external-api');
        expect(routerPush).toHaveBeenCalledWith(`/settings/teams/${serverId}/team-1/credentials/resource-1/external-api`);
    });

    it('keeps the External API recovery destination visible when only public HTTPS is unavailable', async () => {
        const serverId = await harness.addHome({
            name: 'Home A', serverUrl: 'https://home-a.example', accountId: 'account-ada',
            teamsEnabled: true, credentialResourcesEnabled: true,
            credentialResourcesExternalApiEnabled: true,
            credentialResourcesExternalApiAvailability: {
                available: false,
                reason: 'home_not_public_https',
            },
        });
        await harness.selectHomes([serverId]);
        harness.answer(serverId, TEAM_GET_PATH, {
            body: teamSummaryFixture({ capabilities: teamCapabilitiesFixture({}) }),
        });
        harness.answer(serverId, GET_PATH, {
            body: teamCredentialResourceFixture({ id: 'resource-1' }),
        });

        const { TeamCredentialDetailScreen } = await import('./TeamCredentialDetailScreen');
        const screen = await renderScreen(
            <TeamCredentialDetailScreen serverId={serverId} teamId="team-1" resourceId="resource-1" />,
        );
        await vi.waitFor(() => expect(screen.findByTestId('team-credential-open-external-api')).not.toBeNull());

        // The reason is a sentence: it is the row's description, never a truncated value beside the label.
        const { Item } = await import('@/components/ui/lists/Item');
        const externalApi = screen.findAllByType(Item).find(row => row.props.testID === 'team-credential-open-external-api');
        expect(externalApi?.props.subtitle).toBe('teams.credentials.externalApi.publicHttpsRequired');
        expect(externalApi?.props.detail).toBeUndefined();
        screen.pressByTestId('team-credential-open-external-api');
        expect(routerPush).toHaveBeenCalledWith(
            `/settings/teams/${serverId}/team-1/credentials/resource-1/external-api`,
        );
    });

    it('makes saved Pool broker connection semantics visible to assistive technology', async () => {
        const serverId = await harness.addHome({
            name: 'Home A', serverUrl: 'https://home-a.example', accountId: 'account-ada',
            teamsEnabled: true, credentialResourcesEnabled: true,
        });
        await harness.selectHomes([serverId]);
        harness.answer(serverId, TEAM_GET_PATH, {
            body: teamSummaryFixture({ capabilities: teamCapabilitiesFixture({}) }),
        });
        harness.answer(serverId, GET_PATH, {
            body: teamCredentialResourceFixture({
                    brokerPlacement: { kind: 'machine_pool', poolId: 'pool-development' },
                    brokerPresentation: {
                        selectedTarget: null,
                        eligibleTargets: [],
                        selectedPool: {
                            poolId: 'pool-development',
                            displayName: MachinePoolPrivateLabelProjectionV1Schema.parse({
                                kind: 'available', label: { content: { t: 'plain', v: 'Development' }, recipientEnvelope: null },
                            }),
                            availability: 'available',
                            availableMachineCount: 2,
                        },
                        eligiblePools: [],
                    },
                }),
        });

        const { TeamCredentialDetailScreen } = await import('./TeamCredentialDetailScreen');
        const screen = await renderScreen(
            <TeamCredentialDetailScreen serverId={serverId} teamId="team-1" resourceId="resource-1" />,
        );
        await vi.waitFor(() => expect(collectRenderedTestIds(screen.tree.toJSON())).toContain('team-credential-broker'));

        const brokerRow = screen.findAllByTestId('team-credential-broker')[0];
        // Beside the owner's broker action, the chosen Pool and its semantics are the row's description.
        expect(brokerRow?.props.subtitle).toContain('machinePools.connectionSemantics');
        expect(brokerRow?.props.accessibilityLabel).toContain('machinePools.connectionSemantics');
    });

    it.each([
        ['quota_hidden', 'teams.credentials.remainingQuota.hidden'],
        ['resource_forbidden', 'teams.credentials.forbidden'],
    ] as const)('clears the recipient figures and presents %s on the next read', async (reasonCode, message) => {
        const serverId = await harness.addHome({
            name: 'Home A', serverUrl: 'https://home-a.example', accountId: 'account-maya',
            teamsEnabled: true, credentialResourcesEnabled: true,
        });
        await harness.selectHomes([serverId]);
        harness.answer(serverId, TEAM_GET_PATH, { body: teamSummaryFixture({ capabilities: teamCapabilitiesFixture({}) }) });
        harness.answer(serverId, GET_PATH, { status: 404, body: { error: 'not_found_or_not_visible' } });
        harness.answer(serverId, ENTITLED_PATH, { body: TeamCredentialResourceEntitledPageV1Schema.parse({
            nextCursor: null, resources: [{
                id: 'resource-1', teamId: 'team-1', displayName: teamCredentialDisplayNameFixture('Shared subscription'),
                resourceRevision: 7, readiness: { kind: 'available' }, recoveryAction: null, mayBroker: true,
                mayReceiveDirect: false, directMaterialState: 'never_delivered', sessionUsePolicy: 'personal_allowed',
                providerModels: [], connectedServiceSelections: [], sourcePresentation: {
                    kind: 'connected_service', service: { pluginId: 'test.connected-account', localId: 'subscription' },
                },
            }],
        }) });
        let readable = true;
        harness.answer(serverId, PROVIDER_BROKER_OPEN_HTTP_PATH_V1, { select: () => readable
            ? { body: { ok: true, routes: [], plainWindows: [{ meterId: 'rolling', label: 'Rolling quota',
                windowDurationMs: 300_000, remainingPct: 43.271, resetsAt: null, observations: 1 }] } }
            : { status: 403, body: { ok: false, reasonCode } } });
        const screen = await renderScreen(<TeamCredentialDetailScreen serverId={serverId} teamId="team-1" resourceId="resource-1" />);
        await vi.waitFor(() => expect(screen.findByTestId('team-credential-remaining-quota')).not.toBeNull());
        // Before it is read the row offers the read; a bare title looks like an empty section.
        expect(screen.getTextContent()).toContain('connectedServicesCollection.checkUsageResetOutcome');
        await screen.pressByTestIdAsync('team-credential-remaining-quota');
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('Rolling quota'));
        expect(screen.getTextContent()).toContain('43%');
        readable = false;
        await screen.pressByTestIdAsync('team-credential-remaining-quota');
        await vi.waitFor(() => expect(harness.requestsFor(PROVIDER_BROKER_OPEN_HTTP_PATH_V1)).toHaveLength(2));
        expect(screen.getTextContent()).not.toContain('43%');
        const { Item } = await import('@/components/ui/lists/Item');
        const { t } = await import('@/text');
        await vi.waitFor(() => expect(screen.findAllByType(Item).find(row => row.props.testID === 'team-credential-remaining-quota')?.props.subtitle)
            .toBe(t(message)));
        expect(harness.requestsFor(PROVIDER_BROKER_OPEN_HTTP_PATH_V1).map(request => request.input)).toEqual([
            { v: 4, resourceId: 'resource-1', consumer: { kind: 'quota_read' } },
            { v: 4, resourceId: 'resource-1', consumer: { kind: 'quota_read' } },
        ]);
    });

    it.each([false, true])('renders an entitled recipient from the least-privilege catalog and opens exact-Home usage and external keys (broker unavailable=%s)', async (brokerUnavailable) => {
        const serverId = await harness.addHome({
            name: 'Home A', serverUrl: 'https://home-a.example', accountId: 'account-maya',
            teamsEnabled: true, credentialResourcesEnabled: true,
            credentialResourcesExternalApiEnabled: true,
            credentialResourcesExternalApiAvailability: { available: true, baseUrl: 'https://home-a.example/api/provider-broker/v1', protocols: [...TEAM_CREDENTIAL_EXTERNAL_PROVIDER_PROTOCOLS_V1] },
        });
        await harness.selectHomes([serverId]);
        harness.answer(serverId, TEAM_GET_PATH, {
            body: teamSummaryFixture({ name: 'Acme', capabilities: teamCapabilitiesFixture({}) }),
        });
        harness.answer(serverId, LIST_PATH, {
            body: { resources: [], viewer: teamCredentialViewerFixture({ manageCredentials: false }) },
        });
        harness.answer(serverId, ENTITLED_PATH, {
            body: TeamCredentialResourceEntitledPageV1Schema.parse({
                nextCursor: null,
                resources: [{
                    id: 'resource-1', teamId: 'team-1', displayName: teamCredentialDisplayNameFixture('Acme Provider'), resourceRevision: 7,
                    ...(brokerUnavailable ? { sourceOwnerDisplayName: 'Rina Okafor' } : {}),
                    readiness: brokerUnavailable ? { kind: 'broker_unavailable' } : { kind: 'available' },
                    recoveryAction: brokerUnavailable ? 'source_owner_action' : null,
                    mayBroker: true, mayReceiveDirect: true, directMaterialState: 'stale',
                    sessionUsePolicy: 'personal_allowed', providerModels: [], connectedServiceSelections: [],
                    sourcePresentation: {
                        kind: 'provider',
                        provider: {
                            identity: { pluginId: 'happier.provider.openrouter', localId: 'openrouter' },
                            definitionRevision: 1,
                        },
                    },
                }],
            }),
        });
        harness.answer(serverId, GET_PATH, { status: 404, body: { error: 'not_found_or_not_visible' } });

        const { TeamCredentialDetailScreen } = await import('./TeamCredentialDetailScreen');
        const screen = await renderScreen(
            <TeamCredentialDetailScreen serverId={serverId} teamId="team-1" resourceId="resource-1" />,
        );
        await vi.waitFor(() => expect(collectRenderedTestIds(screen.tree.toJSON()))
            .toContain('team-credential-recipient-source'));

        expect(harness.requestsFor(GET_PATH)).toHaveLength(1);
        expect(harness.requestsFor(TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1)).toHaveLength(0);
        expect(harness.requestsFor(ENTITLED_PATH).map(request => request.input)).toEqual([
            { teamId: 'team-1', resourceId: 'resource-1', limit: 50 },
        ]);
        expect(screen.getTextContent()).toContain('Acme Provider');
        expect(screen.getTextContent()).toContain('teams.credentials.directReadiness.state.sourceChanged');
        if (brokerUnavailable) {
            const { Item } = await import('@/components/ui/lists/Item');
            const { t } = await import('@/text');
            expect(screen.findAllByType(Item).find(item => item.props.testID === 'team-credential-recipient-state')?.props.subtitle)
                .toBe(t('teams.credentials.recovery.brokerUnavailableNamed', { name: 'Rina Okafor' }));
            expect(screen.getTextContent()).toContain('session.sharing.sharedBy(name=Rina Okafor)');
        }
        expect(collectRenderedTestIds(screen.tree.toJSON())).not.toContain('team-credential-open-edit');
        screen.pressByTestId('team-credential-recipient-open-usage');
        expect(routerPush).toHaveBeenCalledWith(`/settings/teams/${serverId}/team-1/credentials/resource-1/usage`);
        await vi.waitFor(() => expect(screen.findByTestId('team-credential-open-external-api')).not.toBeNull());
        await screen.pressByTestIdAsync('team-credential-open-external-api');
        expect(routerPush).toHaveBeenCalledWith(`/settings/teams/${serverId}/team-1/credentials/resource-1/external-api`);
    });

    it.each([
        { error: 'team_authentication_required', status: 403, message: 'teams.credentials.errors.teamAuthenticationRequired', action: 'sign-in' },
        { error: 'team_authentication_policy_unavailable', status: 503, message: 'teams.credentials.externalApi.authenticationUnavailable' },
        { error: 'feature_disabled', status: 503, message: 'teams.credentials.errors.featureDisabled' },
        { error: 'invalid_resource_input', status: 400, message: 'teams.credentials.errors.invalidResourceRead' },
        { error: 'resource_corrupt', status: 400, message: 'teams.credentials.errors.resourceUnreadable' },
        { error: null, status: 503, message: 'teams.errors.loadFailed', action: 'retry' },
    ])('keeps the exact-resource refusal $error and only its recovery', async ({ error, status, message, action }) => {
        const serverId = await harness.addHome({
            name: 'Home A', serverUrl: 'https://home-a.example', accountId: 'account-maya',
            teamsEnabled: true, credentialResourcesEnabled: true,
        });
        await harness.selectHomes([serverId]);
        harness.answer(serverId, TEAM_GET_PATH, { body: teamSummaryFixture({ capabilities: teamCapabilitiesFixture({}) }) });
        harness.answer(serverId, ENTITLED_PATH, { body: { resources: [], nextCursor: null } });
        harness.answer(serverId, GET_PATH, { status, body: error === null ? {} : { error } });

        const screen = await renderScreen(<TeamCredentialDetailScreen serverId={serverId} teamId="team-1" resourceId="resource-1" />);
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(message));
        const ids = collectRenderedTestIds(screen.tree.toJSON());
        expect(ids.includes('team-credential-retry')).toBe(action === 'retry');
        expect(ids.includes('team-credential-sign-in')).toBe(action === 'sign-in');
        if (action === 'sign-in') {
            await screen.pressByTestIdAsync('team-credential-sign-in');
            expect(routerPush).toHaveBeenCalledWith(expect.stringContaining(`/teams/team-1/sign-in?serverId=${serverId}`));
        }
    });

    it('treats an absent resource as revoked only after the recipient catalog is current', async () => {
        const serverId = await harness.addHome({
            name: 'Home A', serverUrl: 'https://home-a.example', accountId: 'account-maya',
            teamsEnabled: true, credentialResourcesEnabled: true,
        });
        await harness.selectHomes([serverId]);
        harness.answer(serverId, TEAM_GET_PATH, { body: teamSummaryFixture({ capabilities: teamCapabilitiesFixture({}) }) });
        harness.answer(serverId, LIST_PATH, {
            body: { resources: [], viewer: teamCredentialViewerFixture({ manageCredentials: false }) },
        });
        harness.answer(serverId, ENTITLED_PATH, { body: TeamCredentialResourceEntitledPageV1Schema.parse({ resources: [], nextCursor: null }) });
        harness.answer(serverId, GET_PATH, { status: 404, body: { error: 'not_found_or_not_visible' } });

        const { TeamCredentialDetailScreen } = await import('./TeamCredentialDetailScreen');
        const screen = await renderScreen(
            <TeamCredentialDetailScreen serverId={serverId} teamId="team-1" resourceId="resource-revoked" />,
        );
        await vi.waitFor(() => expect(collectRenderedTestIds(screen.tree.toJSON()))
            .toContain('team-credential-not-found'));
        expect(screen.getTextContent()).toContain('teams.credentials.detail.notFound');
        // The Team itself is still there.
        expect(screen.getTextContent()).not.toContain('teams.errors.notFound');
    });
    it.each([
        { viewer: 'source owner', recoveryAction: 'retry' as const, rowAction: 'team-credential-test' },
        { viewer: 'source owner', recoveryAction: 'source_owner_action' as const, rowAction: 'team-credential-recovery' },
        { viewer: 'Team manager', recoveryAction: 'select_broker' as const, rowAction: 'team-credential-test' },
    ])('says the state once with the one action the $viewer can take ($recoveryAction)', async ({ viewer, recoveryAction, rowAction }) => {
        const serverId = await harness.addHome({
            name: 'Home A', serverUrl: 'https://home-a.example', accountId: 'account-ada',
            teamsEnabled: true, credentialResourcesEnabled: true,
        });
        await harness.selectHomes([serverId]);
        harness.answer(serverId, TEAM_GET_PATH, { body: teamSummaryFixture({ capabilities: teamCapabilitiesFixture({}) }) });
        const owner = viewer === 'source owner';
        harness.answer(serverId, GET_PATH, { body: teamCredentialResourceFixture({
            custodianAccountId: owner ? 'account-ada' : 'account-other',
            readiness: { kind: 'source_unavailable' }, recoveryAction,
            ...(owner ? {} : { capabilities: {
                manageAudience: true, managePolicy: true, manageLimits: true,
                updateBrokerPlacement: false, narrowDisclosure: false, widenDisclosure: false,
                refreshDirectMaterial: false, disable: true, enable: true, delete: true,
            } }),
        }) });
        const { Item } = await import('@/components/ui/lists/Item');
        const { t } = await import('@/text');
        const screen = await renderScreen(<TeamCredentialDetailScreen serverId={serverId} teamId="team-1" resourceId="resource-1" />);
        await vi.waitFor(() => expect(collectRenderedTestIds(screen.tree.toJSON())).toContain('team-credential-state'));
        const ids = collectRenderedTestIds(screen.tree.toJSON());
        // Test is the retry and the broker row holds the broker choice, so no banner repeats either.
        expect(ids).not.toContain('team-credential-recovery-notice');
        expect(ids.includes('team-credential-choose-broker')).toBe(owner);
        expect(ids).toContain(rowAction);
        const state = screen.findAllByType(Item).find(row => row.props.testID === 'team-credential-state');
        // A short label; the state is the description, and its action moves beneath it on a phone.
        expect(state?.props.title).toBe(t('teams.authentication.detail.status'));
        expect(state?.props.accessoryLayout).toBe('adaptive');
        const lines = String(state?.props.subtitle).split('\n');
        expect(lines[0]).toBe(t('teams.credentials.errors.sourceMissing'));
        if (owner) expect(lines).not.toContain(t('teams.credentials.recovery.ownerHandoff'));
        else expect(lines[1]).toBe(t('teams.credentials.recovery.ownerHandoffNamed', { name: 'Ada Lovelace' }));
    });

    it('shows a shared connection at once and its state when its owner’s computer has answered', async () => {
        const serverId = await harness.addHome({
            name: 'Home A', serverUrl: 'https://home-a.example', accountId: 'account-maya',
            teamsEnabled: true, credentialResourcesEnabled: true,
        });
        await harness.selectHomes([serverId]);
        harness.answer(serverId, TEAM_GET_PATH, { body: teamSummaryFixture({ capabilities: teamCapabilitiesFixture({}) }) });
        harness.answer(serverId, GET_PATH, { status: 404, body: { error: 'not_found_or_not_visible' } });
        const page = (observed: object) => ({ body: TeamCredentialResourceEntitledPageV1Schema.parse({ nextCursor: null, resources: [{
            id: 'resource-1', teamId: 'team-1', displayName: teamCredentialDisplayNameFixture('Team gateway'), resourceRevision: 3,
            mayBroker: true, mayReceiveDirect: false, directMaterialState: 'never_delivered', allowedRoutes: ['brokered'],
            sessionUsePolicy: 'personal_allowed', providerModels: [], connectedServiceSelections: [], ...observed,
        }] }) });
        const answered = createDeferred<void>();
        harness.answer(serverId, ENTITLED_PATH, { select: async input => {
            if (!(input as { observeSource?: boolean }).observeSource) return page({ sourcePresentation: null, recoveryAction: 'retry',
                readiness: { kind: 'broker_unavailable', reason: 'projection_unavailable' } });
            await answered.promise;
            return page({ sourcePresentation: { kind: 'provider', provider: null }, recoveryAction: null, readiness: { kind: 'available' } });
        } });
        const { Item } = await import('@/components/ui/lists/Item');
        const { t } = await import('@/text');
        const screen = await renderScreen(<TeamCredentialDetailScreen serverId={serverId} teamId="team-1" resourceId="resource-1" />);
        const row = (testID: string) => screen.findAllByType(Item).find(item => item.props.testID === testID)?.props;
        await vi.waitFor(() => expect(row('team-credential-recipient-state')?.subtitle).toBe(t('teams.credentials.state.checking')));
        expect(screen.getTextContent()).toContain('Team gateway');
        expect(row('team-credential-recipient-source')?.detail).toBe(t('teams.credentials.source.providerConnection'));
        expect(screen.findByTestId('team-credential-recipient-retry')).toBeNull();
        await act(async () => answered.resolve());
        await vi.waitFor(() => expect(row('team-credential-recipient-state')?.subtitle).toBe(t('teams.credentials.state.available')));
        expect(harness.requestsFor(ENTITLED_PATH).map(request => request.input)).toEqual([
            { teamId: 'team-1', resourceId: 'resource-1', limit: 50 },
            { teamId: 'team-1', resourceId: 'resource-1', limit: 50, observeSource: true },
        ]);
    });

    it('opens the connection itself for the owner of a share whose connection is turned off', async () => {
        const serverId = await harness.addHome({
            name: 'Home A', serverUrl: 'https://home-a.example', accountId: 'account-ada',
            teamsEnabled: true, credentialResourcesEnabled: true,
        });
        await harness.selectHomes([serverId]);
        harness.answer(serverId, TEAM_GET_PATH, { body: teamSummaryFixture({ capabilities: teamCapabilitiesFixture({}) }) });
        harness.answer(serverId, GET_PATH, { body: teamCredentialResourceFixture({
            custodianAccountId: 'account-ada', sourcePresentation: { kind: 'provider', provider: null },
            source: { v: 1, kind: 'provider_connection', connectionId: ProviderConnectionIdSchema.parse('pc_team-gateway'), credentialSlotId: 'apiKey',
                connectionSecurityFingerprint: ProviderConnectionSecurityFingerprintV1Schema.parse(`connection-security:v1:${'c'.repeat(43)}`) },
            readiness: { kind: 'source_unavailable', reason: 'shared_connection_off' }, recoveryAction: 'source_owner_action',
        }) });
        const screen = await renderScreen(<TeamCredentialDetailScreen serverId={serverId} teamId="team-1" resourceId="resource-1" />);
        await vi.waitFor(() => expect(screen.findByTestId('team-credential-recovery')).not.toBeNull());
        await screen.pressByTestIdAsync('team-credential-recovery');
        expect(routerPush).toHaveBeenCalledWith(`/(app)/settings/providers/pc_team-gateway?serverId=${encodeURIComponent(serverId)}`);
    });

    it.each([
        { custodian: true, missing: false }, { custodian: false, missing: false }, { custodian: true, missing: true },
    ])('keeps broker guidance role-specific (custodian=$custodian, no placement=$missing)', async ({ custodian, missing }) => {
        const serverId = await harness.addHome({
            name: 'Home A', serverUrl: `https://broker-${custodian ? 'custodian' : 'member'}.example`, accountId: 'account-ada',
            serverIdentityId: `srv_broker_location_${custodian ? 'custodian' : 'member'}`,
            teamsEnabled: true, credentialResourcesEnabled: true,
        });
        await harness.selectHomes([serverId]);
        harness.answer(serverId, TEAM_GET_PATH, { body: teamSummaryFixture({ capabilities: teamCapabilitiesFixture({}) }) });
        const base = teamCredentialResourceFixture();
        harness.answer(serverId, GET_PATH, { body: teamCredentialResourceFixture({
            custodianAccountId: custodian ? 'account-ada' : 'account-rina',
            sourceOwnerDisplayName: 'Rina Okafor',
            readiness: { kind: 'broker_unavailable' }, recoveryAction: 'select_broker',
            brokerPlacement: missing ? null : { kind: 'machine', machineId: 'e298-machine' },
            brokerPresentation: { selectedTarget: null, selectedPool: null, eligiblePools: [],
                eligibleTargets: [{ machineId: 'e298-machine', displayName: null, availability: 'offline' }] },
            allMembersAllowedRoutes: ['brokered'],
            ...(custodian ? {} : { source: null, capabilities: { ...base.capabilities,
                updateBrokerPlacement: false, narrowDisclosure: false, refreshDirectMaterial: false,
            } }),
        }) });
        const { storage } = await import('@/sync/domains/state/storage');
        const { getServerProfileById } = await import('@/sync/domains/server/serverProfiles');
        const scopeServerId = getServerProfileById(serverId)?.serverIdentityId ?? serverId;
        const machines = ['e298-machine', 'abcd-machine'].map(id => createMachineFixture({ id,
            metadata: { ...createMachineFixture().metadata!, displayName: 'Studio', host: 'studio.local' },
        }));
        await act(async () => storage.setState({
            machineListByServerId: { [scopeServerId]: machines },
            machineListStatusByServerId: { [scopeServerId]: 'idle' },
        }));
        const { Item } = await import('@/components/ui/lists/Item');
        const { t } = await import('@/text');
        const screen = await renderScreen(<TeamCredentialDetailScreen serverId={scopeServerId} teamId="team-1" resourceId="resource-1" />);
        await vi.waitFor(() => expect(screen.findByTestId('team-credential-state'), JSON.stringify({
            text: screen.getTextContent(), requests: harness.requests.map(request => request.path),
        })).not.toBeNull());
        const row = () => screen.findAllByType(Item).find(item => item.props.testID === 'team-credential-state');
        expect(row()?.props.subtitle).toBe(missing ? t('teams.credentials.recovery.brokerPlacementMissing') : custodian
            ? t('teams.credentials.recovery.brokerUnavailableOwner')
            : t('teams.credentials.recovery.brokerUnavailableNamed', { name: 'Rina Okafor' }));
        if (custodian) {
            if (!missing) await vi.waitFor(() => expect(screen.findAllByType(Item).find(item => item.props.testID === 'team-credential-broker')?.props.subtitle).toBe('Studio · e298'));
            await screen.pressByTestIdAsync('team-credential-choose-broker');
            expect(routerPush).toHaveBeenCalledWith(`/settings/teams/${scopeServerId}/team-1/credentials/resource-1/edit`);
        } else {
            expect(screen.findByTestId('team-credential-choose-broker')).toBeNull();
            expect(screen.getTextContent()).not.toContain('Studio');
        }
    });

    it('tells a recipient whom to ask on the one state row, with no owner-only action and no second banner', async () => {
        const serverId = await harness.addHome({
            name: 'Home A', serverUrl: 'https://home-a.example', accountId: 'account-maya',
            teamsEnabled: true, credentialResourcesEnabled: true,
        });
        await harness.selectHomes([serverId]);
        harness.answer(serverId, TEAM_GET_PATH, { body: teamSummaryFixture({ capabilities: teamCapabilitiesFixture({}) }) });
        harness.answer(serverId, LIST_PATH, {
            body: { resources: [], viewer: teamCredentialViewerFixture({ manageCredentials: false }) },
        });
        harness.answer(serverId, ENTITLED_PATH, {
            body: TeamCredentialResourceEntitledPageV1Schema.parse({
                nextCursor: null,
                resources: [{
                    id: 'resource-1', teamId: 'team-1', displayName: teamCredentialDisplayNameFixture('Shared Claude'), resourceRevision: 3,
                    readiness: { kind: 'broker_unavailable' }, recoveryAction: 'select_broker',
                    mayBroker: true, mayReceiveDirect: false, directMaterialState: 'never_delivered',
                    sessionUsePolicy: 'personal_allowed', providerModels: [], connectedServiceSelections: [],
                    sourcePresentation: null,
                }],
            }),
        });
        harness.answer(serverId, GET_PATH, { status: 404, body: { error: 'not_found_or_not_visible' } });
        const { TeamCredentialDetailScreen } = await import('./TeamCredentialDetailScreen');
        const { Item } = await import('@/components/ui/lists/Item');
        const { t } = await import('@/text');
        const screen = await renderScreen(<TeamCredentialDetailScreen serverId={serverId} teamId="team-1" resourceId="resource-1" />);
        await vi.waitFor(() => expect(collectRenderedTestIds(screen.tree.toJSON())).toContain('team-credential-recipient-state'));
        const ids = collectRenderedTestIds(screen.tree.toJSON());
        expect(ids).not.toContain('team-credential-recovery-notice');
        expect(ids).not.toContain('team-credential-recovery');
        const state = screen.findAllByType(Item).find(row => row.props.testID === 'team-credential-recipient-state');
        expect(state?.props.title).toBe(t('teams.authentication.detail.status'));
        expect(state?.props.subtitle).toBe(t('teams.credentials.recovery.brokerUnavailableMember'));
    });

    it('shows the preparation refresh only to the source owner when direct delivery needs preparation', async () => {
        const serverId = await harness.addHome({
            name: 'Home A', serverUrl: 'https://home-a.example', accountId: 'account-ada',
            teamsEnabled: true, credentialResourcesEnabled: true,
        });
        await harness.selectHomes([serverId]);
        harness.answer(serverId, TEAM_GET_PATH, {
            body: teamSummaryFixture({ capabilities: teamCapabilitiesFixture({}) }),
        });
        harness.answer(serverId, GET_PATH, {
            body: teamCredentialResourceFixture({
                    custodianAccountId: 'account-ada',
                    deliveryPolicy: { preferredAllowedModes: ['brokered', 'direct'] },
                    allMembersAllowedRoutes: ['direct'],
                    readiness: { kind: 'source_unavailable' },
                    recoveryAction: 'source_owner_action',
                }),
        });

        const { TeamCredentialDetailScreen } = await import('./TeamCredentialDetailScreen');
        const screen = await renderScreen(
            <TeamCredentialDetailScreen serverId={serverId} teamId="team-1" resourceId="resource-1" />,
        );
        await vi.waitFor(() => expect(collectRenderedTestIds(screen.tree.toJSON()))
            .toContain('team-credential-preparation-refresh'));

        harness.answer(serverId, GET_PATH, {
            body: teamCredentialResourceFixture({
                    custodianAccountId: 'account-other', source: null,
                    deliveryPolicy: { preferredAllowedModes: ['brokered', 'direct'] }, allMembersAllowedRoutes: ['direct'],
                    readiness: { kind: 'source_unavailable' }, recoveryAction: 'source_owner_action',
                    capabilities: {
                        manageAudience: true, managePolicy: true, manageLimits: true,
                        updateBrokerPlacement: false, narrowDisclosure: false, widenDisclosure: false,
                        refreshDirectMaterial: false, disable: true, enable: true, delete: true,
                    },
                }),
        });
        const { refreshTeamCredentialResource } = await import('@/sync/engine/teams/teamsDirectoryEngine');
        await refreshTeamCredentialResource(
            { serverId, accountId: 'account-ada' }, { serverId, teamId: 'team-1' }, 'resource-1',
        );
        await vi.waitFor(() => expect(collectRenderedTestIds(screen.tree.toJSON()))
            .not.toContain('team-credential-preparation-refresh'));
    });

    it('uses source operation capabilities when manager-only audience and policy fields are masked', async () => {
        const serverId = await harness.addHome({
            name: 'Home A', serverUrl: 'https://home-a.example', accountId: 'account-ada',
            teamsEnabled: true, credentialResourcesEnabled: true,
        });
        await harness.selectHomes([serverId]);
        harness.answer(serverId, TEAM_GET_PATH, {
            body: teamSummaryFixture({ capabilities: teamCapabilitiesFixture({}) }),
        });
        harness.answer(serverId, GET_PATH, {
            body: teamCredentialResourceFixture({
                    allMembersAllowedRoutes: null,
                    groupGrants: [],
                    memberGrants: [],
                    requestPolicy: null,
                    capabilities: {
                        manageAudience: false, managePolicy: false, manageLimits: false,
                        updateBrokerPlacement: true, narrowDisclosure: true, widenDisclosure: false,
                        refreshDirectMaterial: true, disable: true, enable: false, delete: true,
                    },
                }),
        });

        const { TeamCredentialDetailScreen } = await import('./TeamCredentialDetailScreen');
        const screen = await renderScreen(
            <TeamCredentialDetailScreen serverId={serverId} teamId="team-1" resourceId="resource-1" />,
        );
        await vi.waitFor(() => expect(collectRenderedTestIds(screen.tree.toJSON()))
            .toContain('team-credential-open-edit'));

        const ids = collectRenderedTestIds(screen.tree.toJSON());
        expect(ids).toContain('team-credential-preparation-refresh');
        expect(ids).not.toContain('team-credential-use-policy');
        expect(ids).not.toContain('team-credential-open-request-policy');
    });

    it('does not offer Edit when the Team lifecycle makes the destination read-only', async () => {
        const serverId = await harness.addHome({
            name: 'Home A', serverUrl: 'https://home-a.example', accountId: 'account-ada',
            teamsEnabled: true, credentialResourcesEnabled: true,
        });
        await harness.selectHomes([serverId]);
        harness.answer(serverId, TEAM_GET_PATH, {
            body: teamSummaryFixture({ archivedAt: 1, capabilities: teamCapabilitiesFixture({}) }),
        });
        harness.answer(serverId, GET_PATH, {
            body: teamCredentialResourceFixture({
                    capabilities: {
                        manageAudience: false, managePolicy: false, manageLimits: false,
                        updateBrokerPlacement: true, narrowDisclosure: true, widenDisclosure: false,
                        refreshDirectMaterial: false, disable: false, enable: false, delete: false,
                    },
                }),
        });

        const { TeamCredentialDetailScreen } = await import('./TeamCredentialDetailScreen');
        const screen = await renderScreen(
            <TeamCredentialDetailScreen serverId={serverId} teamId="team-1" resourceId="resource-1" />,
        );
        await vi.waitFor(() => expect(collectRenderedTestIds(screen.tree.toJSON()))
            .toContain('team-credential-state'));

        expect(collectRenderedTestIds(screen.tree.toJSON())).not.toContain('team-credential-open-edit');
    });

    it('checks material-safe source-owner readiness through the gated resource read', async () => {
        const serverId = await harness.addHome({
            name: 'Home A', serverUrl: 'https://home-a.example', accountId: 'account-ada',
            teamsEnabled: true, credentialResourcesEnabled: true,
        });
        await harness.selectHomes([serverId]);
        harness.answer(serverId, TEAM_GET_PATH, {
            body: teamSummaryFixture({ capabilities: teamCapabilitiesFixture({}) }),
        });
        harness.answer(serverId, GET_PATH, {
            body: teamCredentialResourceFixture({
                    deliveryPolicy: { preferredAllowedModes: ['brokered', 'direct'] }, allMembersAllowedRoutes: ['direct'],
                }),
        });
        harness.answer(serverId, PREPARATION_READ_PATH, {
            body: {
                status: 'not_ready', reason: 'preparation_pending', counts: { pending: 1 },
            },
        });

        const { TeamCredentialDetailScreen } = await import('./TeamCredentialDetailScreen');
        const screen = await renderScreen(
            <TeamCredentialDetailScreen serverId={serverId} teamId="team-1" resourceId="resource-1" />,
        );
        await vi.waitFor(() => expect(collectRenderedTestIds(screen.tree.toJSON()))
            .toContain('team-credential-preparation-refresh'));
        await screen.pressByTestIdAsync('team-credential-preparation-refresh');

        await vi.waitFor(() => expect(harness.requestsFor(PREPARATION_READ_PATH)).toHaveLength(1));
        // The catalog mounts these strings at `session.access.*`; the old `sessionAccess.*`
        // spelling resolved to nothing and rendered the raw key to the admin.
        expect(JSON.stringify(screen.tree.toJSON())).toContain('session.access.preparationPending(count=1)');
    });

    it('does not apply a late confirmation to a different resource target', async () => {
        const serverId = await harness.addHome({
            name: 'Home A', serverUrl: 'https://home-a.example', accountId: 'account-ada',
            teamsEnabled: true, credentialResourcesEnabled: true,
        });
        await harness.selectHomes([serverId]);
        harness.answer(serverId, TEAM_GET_PATH, {
            body: teamSummaryFixture({ capabilities: teamCapabilitiesFixture({}) }),
        });
        harness.answer(serverId, GET_PATH, {
            body: teamCredentialResourceFixture({ id: 'resource-1', enabled: true }),
        });
        harness.answer(serverId, DELETE_PATH, { body: { resourceId: 'resource-1', revision: 2 } });
        const confirmation = createDeferred<boolean>();
        modalConfirm.mockImplementationOnce(() => confirmation.promise);

        const { TeamCredentialDetailScreen } = await import('./TeamCredentialDetailScreen');
        const screen = await renderScreen(
            <TeamCredentialDetailScreen serverId={serverId} teamId="team-1" resourceId="resource-1" />,
        );
        await vi.waitFor(() => expect(screen.findByTestId('team-credential-delete')).toBeTruthy());
        screen.pressByTestId('team-credential-delete');
        await vi.waitFor(() => expect(modalConfirm).toHaveBeenCalledOnce());
        harness.answer(serverId, GET_PATH, {
            body: teamCredentialResourceFixture({ id: 'resource-2', enabled: true }),
        });
        await screen.update(
            <TeamCredentialDetailScreen serverId={serverId} teamId="team-1" resourceId="resource-2" />,
        );
        confirmation.resolve(true);
        await flushHookEffects();

        expect(harness.requestsFor(DELETE_PATH)).toHaveLength(0);
    });

    it('disables a resource directly through the reversible Action default', async () => {
        const serverId = await harness.addHome({
            name: 'Home A',
            serverUrl: 'https://home-a.example',
            accountId: 'account-ada',
            teamsEnabled: true,
            credentialResourcesEnabled: true,
        });
        await harness.selectHomes([serverId]);
        harness.answer(serverId, TEAM_GET_PATH, {
            body: teamSummaryFixture({ capabilities: teamCapabilitiesFixture({}) }),
        });
        harness.answer(serverId, GET_PATH, {
            body: teamCredentialResourceFixture({ enabled: true }),
        });
        harness.answer(serverId, UPDATE_PATH, { body: { resourceId: 'resource-1', revision: 2 } });
        modalConfirm.mockResolvedValueOnce(false);

        const { TeamCredentialDetailScreen } = await import('./TeamCredentialDetailScreen');
        const screen = await renderScreen(
            <TeamCredentialDetailScreen serverId={serverId} teamId="team-1" resourceId="resource-1" />,
        );
        await vi.waitFor(() => {
            expect(collectRenderedTestIds(screen.tree.toJSON())).toContain('team-credential-toggle-enabled');
        });
        await screen.pressByTestIdAsync('team-credential-toggle-enabled');

        await vi.waitFor(() => expect(harness.requestsFor(UPDATE_PATH)).toHaveLength(1));
        expect(modalConfirm).not.toHaveBeenCalled();
    });

    it.each([false, true])('holds Test during its inline confirmation and settles the decision (%s)', async (confirmed) => {
        const serverId = await harness.addHome({
            name: 'Home A',
            serverUrl: 'https://home-a.example',
            accountId: 'account-ada',
            teamsEnabled: true,
            credentialResourcesEnabled: true,
        });
        await harness.selectHomes([serverId]);
        harness.answer(serverId, TEAM_GET_PATH, {
            body: teamSummaryFixture({ capabilities: teamCapabilitiesFixture({}) }),
        });
        harness.answer(serverId, GET_PATH, {
            body: teamCredentialResourceFixture({ enabled: true }),
        });
        await harness.requireUiApproval(serverId, 'teams.credentials.test');
        harness.answer(serverId, '/v1/teams/credential-resources/test', { body: {
            result: 'needs_attention', code: 'connected_service_credential_reconnect_required',
            requestId: 'test-confirmation', readiness: { kind: 'source_unavailable', reason: 'connected_service_credential_reconnect_required' },
            recovery: 'Reconnect the shared account and try again.',
        } });
        const confirmation = createDeferred<boolean>();
        modalConfirm.mockImplementationOnce(() => confirmation.promise);

        const { TeamCredentialDetailScreen } = await import('./TeamCredentialDetailScreen');
        const screen = await renderScreen(
            <TeamCredentialDetailScreen serverId={serverId} teamId="team-1" resourceId="resource-1" />,
        );
        await vi.waitFor(() => {
            expect(collectRenderedTestIds(screen.tree.toJSON())).toContain('team-credential-test');
        });
        act(() => screen.pressByTestId('team-credential-test'));
        await vi.waitFor(() => expect(modalConfirm).toHaveBeenCalledOnce());
        expect(harness.requestsFor('/v1/teams/credential-resources/test')).toHaveLength(0);
        expect(screen.findByTestId('team-credential-test')?.props.accessibilityState?.disabled).toBe(true);
        await screen.pressByTestIdAsync('team-credential-test');
        expect(modalConfirm).toHaveBeenCalledOnce();
        await act(async () => { confirmation.resolve(confirmed); });
        await vi.waitFor(() => expect(screen.findByTestId('team-credential-test')?.props.accessibilityState?.disabled).toBe(false));
        expect(harness.requestsFor('/v1/teams/credential-resources/test')).toHaveLength(confirmed ? 1 : 0);
        expect(harness.requestsFor(ARTIFACT_CREATE_PATH)).toHaveLength(0);
    });

    it.each([
        { approved: false, refreshFails: false },
        { approved: false, refreshFails: true },
        { approved: true, refreshFails: false },
        { approved: true, refreshFails: true },
    ])('settles disable with retained detail read-only (approved=$approved, refreshFails=$refreshFails)', async ({ approved, refreshFails }) => {
        const serverId = await harness.addHome({
            name: 'Home A',
            serverUrl: 'https://home-a.example',
            accountId: 'account-ada',
            teamsEnabled: true,
            credentialResourcesEnabled: true,
        });
        await harness.selectHomes([serverId]);
        harness.answer(serverId, TEAM_GET_PATH, {
            body: teamSummaryFixture({ capabilities: teamCapabilitiesFixture({}) }),
        });
        const resource = teamCredentialResourceFixture({ enabled: true });
        harness.answer(serverId, GET_PATH, { body: resource });
        harness.answer(serverId, UPDATE_PATH, { body: { resourceId: resource.id, revision: 4 } });
        if (approved) await harness.requireUiApproval(serverId, 'teams.credentials.update');

        const { TeamCredentialDetailScreen } = await import('./TeamCredentialDetailScreen');
        const screen = await renderScreen(
            <TeamCredentialDetailScreen serverId={serverId} teamId="team-1" resourceId="resource-1" />,
        );
        await vi.waitFor(() => {
            expect(collectRenderedTestIds(screen.tree.toJSON())).toContain('team-credential-toggle-enabled');
        });
        const refresh = createDeferred<void>();
        harness.answer(serverId, GET_PATH, {
            ...(refreshFails ? { status: 503 } : { body: { ...resource, enabled: false, revision: 4 } }),
            respondAfter: refresh.promise,
        });
        let settled = false;
        const { RoundButton } = await import('@/components/ui/buttons/RoundButton');
        const toggle = screen.findAllByType(RoundButton).find((node) => node.props.testID === 'team-credential-toggle-enabled');
        act(() => { void toggle?.props.onPress().then(() => { settled = true; }); });
        try {
            await vi.waitFor(() => expect(harness.requestsFor(UPDATE_PATH)).toHaveLength(1));
            await vi.waitFor(() => expect(harness.requestsFor(GET_PATH)).toHaveLength(2));
            await vi.waitFor(() => {
                const control = screen.findByTestId('team-credential-toggle-enabled');
                expect(control).not.toBeNull();
                expect(Boolean(control?.props.disabled)).toBe(true);
                expect(settled).toBe(true);
            });
            await screen.pressByTestIdAsync('team-credential-toggle-enabled');
            expect(harness.requestsFor(UPDATE_PATH)).toHaveLength(1);
            expect(harness.requestsFor(UPDATE_PATH)[0]?.input).toMatchObject({
                resourceId: 'resource-1', expectedRevision: 3, enabled: false,
            });
            expect(modalConfirm).toHaveBeenCalledTimes(approved ? 1 : 0);
            expect(harness.requestsFor(ARTIFACT_CREATE_PATH)).toHaveLength(0);
        } finally {
            await act(async () => { refresh.resolve(); });
        }
        if (refreshFails) {
            expect(screen.findByTestId('team-credential-toggle-enabled')?.props.disabled).toBe(true);
            await screen.pressByTestIdAsync('team-credential-toggle-enabled');
            expect(harness.requestsFor(UPDATE_PATH)).toHaveLength(1);
        } else {
            await vi.waitFor(() => expect(screen.findByTestId('team-credential-toggle-enabled')?.props.disabled).toBe(false));
            await screen.pressByTestIdAsync('team-credential-toggle-enabled');
            await vi.waitFor(() => expect(harness.requestsFor(UPDATE_PATH)).toHaveLength(2));
            expect(harness.requestsFor(UPDATE_PATH)[1]?.input).toMatchObject({ expectedRevision: 4, enabled: true });
            expect(modalConfirm).toHaveBeenCalledTimes(approved ? 2 : 0);
            expect(harness.requestsFor(ARTIFACT_CREATE_PATH)).toHaveLength(0);
        }
    });
});
