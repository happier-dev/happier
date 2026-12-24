import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { TeamCredentialResourceCatalogEntryV1Schema } from '@happier-dev/protocol/teams';
import { ConnectedAccountPurposeTargetChooser } from '@happier-dev/plugin-ui/components';
import { PluginUiHostPresentationScope } from '@happier-dev/plugin-ui/advanced';
import { projectHappierUiEnvironment } from '@happier-dev/plugin-ui/environment';
import { createSurfaceContextFixture } from '@happier-dev/plugin-sdk/testing';
import { renderScreen, standardCleanup, teamSummaryFixture } from '@/dev/testkit';
import { teamCredentialDisplayNameFixture } from '@/dev/testkit/fixtures/teamFixtures';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { DropdownMenu, type DropdownMenuItem } from '@/components/ui/forms/dropdown/DropdownMenu';

const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home);
const { ModalProvider } = await import('@/modal');
const { createPluginUiPrivatePresentationHost } = await import('./pluginUiPrivatePresentationHost');
afterEach(async () => { standardCleanup(); await home.reset(); });

it('offers and selects the entitled Team resource through the public chooser in its explicit execution scope', async () => {
    const serverId = await home.addHome({ name: 'Review Home', serverUrl: 'https://public-review-team.example.test',
        accountId: 'recipient', teamsEnabled: true, credentialResourcesEnabled: true });
    const service = { pluginId: 'com.acme.review', localId: 'account' };
    const resource = TeamCredentialResourceCatalogEntryV1Schema.parse({ id: 'shared-review', teamId: 'team-review',
        displayName: teamCredentialDisplayNameFixture('Shared review account'), resourceRevision: 1,
        readiness: { kind: 'available' }, recoveryAction: null, mayBroker: true, mayReceiveDirect: false,
        directMaterialState: 'never_delivered', sessionUsePolicy: 'personal_allowed', providerModels: [],
        connectedServiceSelections: [{ source: 'team_resource', resourceId: 'shared-review', deliveryMode: 'brokered' }],
        sourcePresentation: { kind: 'connected_service', service } });
    home.answer(serverId, '/v1/teams/list', { body: { items: [teamSummaryFixture({ id: 'team-review' })], nextCursor: null } });
    home.answer(serverId, '/v1/teams/credential-resources/entitled/discover', { body: { resources: [resource], nextCursor: null, failures: [] } });
    const onChange = vi.fn();
    const screen = await renderScreen(<ModalProvider><PluginUiHostPresentationScope
        environment={projectHappierUiEnvironment(createSurfaceContextFixture())}
        presentationHost={createPluginUiPrivatePresentationHost(undefined)}>
        <ConnectedAccountPurposeTargetChooser testID="public-team-account" localizedTextPluginId="com.acme.review"
            declaration={{ purpose: 'review', service }} value={null} onChange={onChange}
            teamCredentialScope={{ serverId }} teamResourcesOnly />
    </PluginUiHostPresentationScope></ModalProvider>);
    // The chooser is loaded when a plugin first draws it; its place holds until then.
    await waitForHomeGovernance(() => expect(screen.findByType(DropdownMenu)).toBeTruthy());
    await screen.pressByTestIdAsync('public-team-account');
    // The chooser's anchored menu lists the choice; pressing its row selects through the menu's own path.
    const choice = () => (screen.findAllByType(DropdownMenu).find((node) => node.props.open === true)?.props.items as
        ReadonlyArray<DropdownMenuItem> | undefined)?.find((item) => item.title === 'Shared review account');
    await waitForHomeGovernance(() => expect(choice()?.testID).toBeTruthy());
    await screen.pressByTestIdAsync(choice()!.testID!);
    // The menu commits a pressed row on the next frame, after it closes.
    await waitForHomeGovernance(() => expect(onChange).toHaveBeenCalledWith(null, { teamId: 'team-review',
        selection: { source: 'team_resource', resourceId: 'shared-review', deliveryMode: 'brokered' } }));
});
