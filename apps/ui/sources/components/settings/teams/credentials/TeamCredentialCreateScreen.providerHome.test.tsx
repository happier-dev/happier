import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { TeamCredentialSourceBindingV1Schema, teamCredentialSourceCandidateIdV1 } from '@happier-dev/protocol/teams';
import { ProviderConnectionIdSchema } from '@happier-dev/protocol/providers/ids';
import { ProviderConnectionSecurityFingerprintV1Schema } from '@happier-dev/protocol/providers/fingerprints';

import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { renderHook, renderScreen, standardCleanup, teamCapabilitiesFixture, teamCredentialSourceCandidateFixture, teamCredentialViewerFixture, teamSummaryFixture } from '@/dev/testkit';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createProviderConnectionViewFixture, createProviderConnectionsDescribeFixture, createProviderSettingsAccountHarness, createProviderSettingsHarness, installProviderSettingsRpcBoundary } from '@/dev/testkit/harness/providerSettingsHarness';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installSettingsViewCommonModuleMocks } from '../../settingsViewTestHelpers';

const shownModals = vi.hoisted(() => [] as { chrome?: { testID?: string }; props?: Record<string, unknown> }[]);
// Only native navigation/modal ports, HTTP and daemon RPC are replaced. The
// Machine inventory, target selection, Home identity and source owners are real.
installSettingsViewCommonModuleMocks({
    storage: 'real',
    router: async () => ({
        useRouter: () => ({ push: vi.fn(), back: vi.fn(), replace: vi.fn() }),
        useNavigation: () => ({ setOptions: vi.fn() }),
        useLocalSearchParams: () => ({}),
    }),
    modal: async () => {
        const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
        return createModalModuleMock({ spies: { show: config => {
            shownModals.push(config as (typeof shownModals)[number]);
            return 'modal-id';
        } } }).module;
    },
});

const daemon = createProviderSettingsHarness();
installProviderSettingsRpcBoundary(daemon);
const account = createProviderSettingsAccountHarness();
// Load the real screen graph before the case deadline, as the adjacent Team
// suites do; module transformation is not part of the user-flow assertion.
const { TeamCredentialCreateScreen } = await import('./TeamCredentialCreateScreen');
const { useProviderSettingsTarget } = await import('@/providers/hooks/targetMachine');

afterEach(async () => {
    standardCleanup();
    daemon.reset();
    shownModals.length = 0;
    await account.reset();
});

it('reads the selected source Machine, then offers the peer’s exact Provider inside the Team’s portable Home', async () => {
    const serverIdentityId = 'srv_team_provider_home_alias';
    const { serverId } = await account.restore({
        serverIdentityId,
        machines: [
            createMachineFixture({ id: 'machine-provider', activeAt: Date.now() }),
            createMachineFixture({ id: 'machine-peer', activeAt: Date.now() }),
        ],
        features: createRootLayoutFeaturesResponse({
            capabilities: { serverIdentity: { serverIdentityId } },
            features: {
                providers: { enabled: true },
                teams: { enabled: true, credentialResources: { enabled: true, externalApi: { enabled: false } } },
            },
        }),
    });
    expect(serverId).not.toBe(serverIdentityId);
    await account.selectMachine(serverId, 'machine-provider');
    const target = await renderHook(() => useProviderSettingsTarget());
    await waitForHomeGovernance(() => {
        expect(target.getCurrent().selectedTargetServerMatchesActiveAccount).toBe(true);
        expect(target.getCurrent().machineRows).toHaveLength(1);
    });
    account.home.answer(serverId, '/v1/teams/get', { body: teamSummaryFixture({ capabilities: teamCapabilitiesFixture({}) }) });
    account.home.answer(serverId, '/v1/teams/credential-resources/list', { body: {
        resources: [], viewer: teamCredentialViewerFixture({ offerOwnCredential: true, manageCredentials: true }),
    } });
    const heldSource = TeamCredentialSourceBindingV1Schema.parse({
        v: 1, kind: 'provider_connection', connectionId: 'pc_owned', credentialSlotId: 'apiKey',
        connectionSecurityFingerprint: 'connection-security:v1:machine-provider',
    });
    account.home.answer(serverId, '/v1/teams/credential-resources/sources/list', { body: {
        candidates: [teamCredentialSourceCandidateFixture(), teamCredentialSourceCandidateFixture({
            source: heldSource, candidateId: teamCredentialSourceCandidateIdV1(heldSource), memberCount: null,
            label: 'Provider connection', offeredByResourceId: 'resource-held', directExportSupport: 'unsupported',
        })], supportedKinds: ['connected_pool', 'provider_connection'],
        brokerPresentation: { selectedTarget: null, eligibleTargets: [], selectedPool: null, eligiblePools: [] },
    } });
    const policySupportPath = '/v1/teams/credential-resources/request-policy-support/get';
    account.home.answer(serverId, policySupportPath, { body: { status: 'unavailable', reason: 'model_catalog_unavailable' } });
    daemon.intercept(RPC_METHODS.DAEMON_PROVIDERS_CONNECTIONS_DESCRIBE, async request => {
        const { machineId } = request.payload as { machineId: string };
        return createProviderConnectionsDescribeFixture({
            connections: [createProviderConnectionViewFixture({
                connectionId: 'pc_owned',
                teamCredentialSourceOffer: {
                    connectionId: ProviderConnectionIdSchema.parse('pc_owned'),
                    connectionSecurityFingerprint: ProviderConnectionSecurityFingerprintV1Schema.parse('connection-security:v1:' + machineId),
                    credentialSlotId: 'apiKey',
                    label: machineId === 'machine-peer' ? 'Studio Provider' : 'Laptop Provider',
                },
            })],
        });
    });

    const screen = await renderScreen(<TeamCredentialCreateScreen serverId={serverIdentityId} teamId="team-1" />);
    await waitForHomeGovernance(() => {
        expect(screen.findByTestId('team-credential-create-source')).toBeTruthy();
        expect(screen.findByTestId('team-credential-create-source')?.props.disabled).not.toBe(true);
    });
    const describedMachines = () => daemon.state.requests
        .filter(request => request.method === RPC_METHODS.DAEMON_PROVIDERS_CONNECTIONS_DESCRIBE)
        .map(request => request.machineId);
    expect(describedMachines()).toEqual(['machine-provider']);
    const picker = () => shownModals.find(modal => modal.chrome?.testID === 'team-credential-source-picker:modal');
    const options = () => {
        const step = picker()?.props?.rootStep as { sections: { options: { id: string; label: string; disabled: boolean }[] }[] } | undefined;
        return step?.sections.flatMap(section => section.options) ?? [];
    };
    await screen.pressByTestIdAsync('team-credential-create-source');
    expect(options().find(row => row.label === 'Laptop Provider')).toMatchObject({ disabled: true });
    shownModals.length = 0;

    const machinePicker = screen.findAllByType(DropdownMenu)
        .find(menu => menu.props.testID === 'team-credential-source-machine');
    expect(machinePicker?.props.items.map((row: { id: string }) => row.id))
        .toEqual(expect.arrayContaining(['machine-provider', 'machine-peer']));
    await act(async () => { machinePicker!.props.onSelect('machine-peer'); });
    await waitForHomeGovernance(() => {
        expect(describedMachines()).toEqual(['machine-provider', 'machine-peer']);
        expect(screen.findByTestId('team-credential-create-source')?.props.disabled).not.toBe(true);
    });
    await screen.pressByTestIdAsync('team-credential-create-source');
    const studioOffer = options().find(row => row.label === 'Studio Provider');
    expect(studioOffer).toMatchObject({ disabled: false });
    await act(async () => { (picker()?.props?.onSelect as (id: string) => void)(studioOffer!.id); });
    await waitForHomeGovernance(() => expect(account.home.requestsFor(policySupportPath).at(-1)?.input).toMatchObject({
        scope: 'source_draft',
        source: {
            kind: 'provider_connection',
            connectionId: 'pc_owned',
            connectionSecurityFingerprint: 'connection-security:v1:machine-peer',
        },
    }));
});
