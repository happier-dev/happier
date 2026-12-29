import type { PrivateLabelReadV1 } from '@happier-dev/protocol/crypto/privateLabelV1';
import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';

import { SelectionList } from '@/components/ui/selectionList';
import type { SessionRoute } from '@/providers/session/resolveSessionRoutePresentation';
import { renderScreen } from '@/dev/testkit';

import { createConnectedServiceGroupOptionId, createConnectedServiceOptionId, createTeamResourceServiceOptionId } from './buildNewSessionConnectedServicesSelectionListModel';
import { installNewSessionComponentsCommonModuleMocks } from './newSessionComponentsTestHelpers';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const NO_QUOTA_BADGES = vi.hoisted(() => ({}));

installNewSessionComponentsCommonModuleMocks({
    reactNative: async () => {
        const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
        return createReactNativeWebMock({ Platform: { OS: 'ios' } });
    },
    icons: () => ({
        Ionicons: (props: Record<string, unknown>) => React.createElement('Ionicons', props),
    }),
    text: async () => {
        const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
        return createTextModuleMock();
    },
});

vi.mock('@/components/ui/rendering/normalizeNodeForView', () => ({
    normalizeNodeForView: (node: React.ReactNode) => node,
}));

const EMPTY_QUOTA_SNAPSHOTS = vi.hoisted(() => ({}));

vi.mock('@/hooks/server/connectedServices/useConnectedServiceQuotaBadges', () => ({
    useConnectedServiceQuotaBadgeState: () => ({ badgesByKey: NO_QUOTA_BADGES, snapshotsByKey: EMPTY_QUOTA_SNAPSHOTS, errorsByKey: EMPTY_QUOTA_SNAPSHOTS, usageRecordIdsByKey: EMPTY_QUOTA_SNAPSHOTS }),
}));

const SERVICE = { pluginId: 'happier.agent.codex', localId: 'openai-codex' } as const;
const SERVICE_ID = 'happier.agent.codex/openai-codex';
const SELECTION = { source: 'team_resource' as const, resourceId: 'resource-1', deliveryMode: 'brokered' as const };
const { NewSessionConnectedServicesSelectionContent } = await import('./NewSessionConnectedServicesSelectionContent');

describe('NewSessionConnectedServicesSelectionContent on a Team route', () => {
    async function renderRoute(appliedRoute: SessionRoute, bound: boolean) {
        const screen = await renderScreen(
            <NewSessionConnectedServicesSelectionContent
                supportedServiceIds={[SERVICE_ID]}
                profileOptionsByServiceId={{}}
                groupOptionsByServiceId={{}}
                bindingsByServiceId={bound ? { [SERVICE_ID]: SELECTION } : {}}
                nativeAgentTargetKey="agent:happier.agent.codex/codex"
                appliedRoute={appliedRoute}
                teamCredentialResources={[{
                    id: 'resource-1', teamId: 'team-1', displayName: { content: { t: 'plain', v: 'QA43 Leeroy brokered' }, recipientEnvelope: null, legacyPlaintext: true } satisfies PrivateLabelReadV1, sourceOwnerDisplayName: null, resourceRevision: 1,
                    readiness: { kind: 'available' }, recoveryAction: null,
                    mayBroker: true, mayReceiveDirect: false, directMaterialState: 'never_delivered',
                    sessionUsePolicy: 'personal_allowed', providerModels: [],
                    sourcePresentation: { kind: 'connected_service', service: SERVICE },
                    connectedServiceSelections: [SELECTION],
                }]}
                setBindingForService={() => {}}
                onOpenSettings={() => {}}
                maxHeight={420}
            />,
        );
        return screen.findByType(SelectionList).props;
    }

    const TEAM_ROUTE: SessionRoute = {
        kind: 'team', teamId: 'team-1', resourceId: 'resource-1', deliveryMode: 'brokered',
        sourceLabel: 'QA43 Leeroy brokered', modelId: 'gpt-5.6-luna',
    };

    // A Session's route follows its model selection, so it can name a Team source while the Session carries
    // no connected-service binding: the applied route is what the chip says, and the row must agree with it.
    it('checks the Team row the applied route names, with or without a binding on the session', async () => {
        const expected = createTeamResourceServiceOptionId(SELECTION);
        expect((await renderRoute(TEAM_ROUTE, false)).selectedOptionId).toBe(expected);
        expect((await renderRoute(TEAM_ROUTE, true)).selectedOptionId).toBe(expected);
    });

    it('checks nothing rather than its own sign-in when the applied Team source is not in the catalog', async () => {
        const list = await renderRoute({ ...TEAM_ROUTE, resourceId: 'resource-gone' }, false);
        expect(list.selectedOptionId).toBeNull();
    });

    it('shows the identities of pool members and keeps the selected account after reordering', async () => {
        const accounts = ['a', 'b'].map(profileId => ({
            profileId, status: 'connected' as const, label: 'Work', providerEmail: `${profileId}@example.com`,
        }));
        const a = accounts[0]!;
        const b = accounts[1]!;
        const resource = {
            id: SELECTION.resourceId, teamId: 'team-1', displayName: null, sourceOwnerDisplayName: 'Avery', resourceRevision: 1,
            readiness: { kind: 'available' as const }, recoveryAction: null, mayBroker: true, mayReceiveDirect: false,
            directMaterialState: 'never_delivered' as const, sessionUsePolicy: 'personal_allowed' as const, providerModels: [],
            sourcePresentation: { kind: 'connected_service' as const, service: SERVICE }, connectedServiceSelections: [SELECTION],
        };
        const setBindingForService = vi.fn();
        const render = (members: typeof accounts, selectedProfileId: string) => (
            <NewSessionConnectedServicesSelectionContent
                supportedServiceIds={[SERVICE_ID]}
                profileOptionsByServiceId={{ [SERVICE_ID]: members }}
                groupOptionsByServiceId={{ [SERVICE_ID]: [
                    { groupId: 'own', label: 'Own pool', activeProfileId: b.profileId, memberProfileIds: members.map(member => member.profileId),
                        enabledMemberCount: 2, autoSwitch: true, status: 'ready' },
                    { groupId: 'team', label: 'Team pool', activeProfileId: null,
                        activeSharedSource: { teamId: 'team-1', resourceId: resource.id }, enabledMemberCount: 1, autoSwitch: true, status: 'ready' },
                ] }}
                bindingsByServiceId={{ [SERVICE_ID]: { source: 'connected', selection: 'profile', profileId: selectedProfileId } }}
                teamCredentialResources={[resource]}
                teamCredentialDisplayNames={{ [resource.id]: 'Borrowed work' }}
                setBindingForService={setBindingForService}
                onOpenSettings={() => {}}
                maxHeight={420}
            />
        );
        const screen = await renderScreen(render([a, b], a.profileId));
        const prefix = 'new-session.connected-services.selection-list:new-session-connected-services-root';
        const row = (id: string) => screen.findByTestId(`${prefix}:option:${id}`)!;
        const idA = createConnectedServiceOptionId(SERVICE_ID, a.profileId);
        const idB = createConnectedServiceOptionId(SERVICE_ID, b.profileId);
        const selected = (id: string) => screen.findByTestId(`${prefix}:option-selected-mark:${id}`);
        expect(screen.getTextContent(row(idA))).toContain(a.providerEmail);
        expect(screen.getTextContent(row(idB))).toContain(b.providerEmail);
        expect(selected(idA)).not.toBeNull();

        await screen.pressByTestIdAsync(`${prefix}:option:${idB}`);
        expect(setBindingForService).toHaveBeenCalledWith(SERVICE_ID, { source: 'connected', selection: 'profile', profileId: b.profileId });
        await screen.update(render([b, a], b.profileId));
        expect(selected(idB)).not.toBeNull();
        expect(selected(idA)).toBeNull();
        expect(screen.getTextContent(row(createConnectedServiceGroupOptionId(SERVICE_ID, 'own')))).toContain(b.providerEmail);
        expect(screen.getTextContent(row(createConnectedServiceGroupOptionId(SERVICE_ID, 'team')))).toContain('Avery');
    });

    it('keeps the selected direct member when a shared pool changes order', async () => {
        const members = ['first', 'second'].map(accountId => ({
            source: 'team_resource' as const, resourceId: 'shared-pool', deliveryMode: 'direct' as const,
            disclosedMember: { service: SERVICE, accountId },
        }));
        const a = members[0]!;
        const b = members[1]!;
        const render = (connectedServiceSelections: typeof members, bound = true) => (
            <NewSessionConnectedServicesSelectionContent
                supportedServiceIds={[SERVICE_ID]}
                profileOptionsByServiceId={{}}
                groupOptionsByServiceId={{}}
                bindingsByServiceId={bound ? { [SERVICE_ID]: b } : {}}
                appliedRoute={{ ...TEAM_ROUTE, resourceId: b.resourceId, deliveryMode: 'direct' }}
                teamCredentialResources={[{
                    id: b.resourceId, teamId: 'team-1', displayName: null, sourceOwnerDisplayName: 'Avery', resourceRevision: 1,
                    readiness: { kind: 'available' }, recoveryAction: null, mayBroker: false, mayReceiveDirect: true,
                    directMaterialState: 'current', sessionUsePolicy: 'team_visibility_required', providerModels: [],
                    sourcePresentation: { kind: 'connected_service', service: SERVICE }, connectedServiceSelections,
                }]}
                teamCredentialDisplayNames={{ [b.resourceId]: 'Shared pool' }}
                setBindingForService={() => {}}
                onOpenSettings={() => {}}
                maxHeight={420}
            />
        );
        const screen = await renderScreen(render([a, b]));
        const prefix = 'new-session.connected-services.selection-list:new-session-connected-services-root';
        const selected = (member: typeof a) =>
            screen.findByTestId(`${prefix}:option-selected-mark:${createTeamResourceServiceOptionId(member)}`);
        expect(selected(b)).not.toBeNull();
        expect(selected(a)).toBeNull();
        await screen.update(render([b, a]));
        expect(selected(b)).not.toBeNull();
        expect(selected(a)).toBeNull();
        await screen.update(render([b, a], false));
        expect(selected(b)).toBeNull();
        expect(selected(a)).toBeNull();
    });
});
