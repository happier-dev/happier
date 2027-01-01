import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';

import { Icon } from '@/components/ui/icons/Icon';
import { normalizeNodeForView } from '@/components/ui/rendering/normalizeNodeForView';
import type { SelectionListSectionDescriptor } from '@/components/ui/selectionList';
import { readProviderGatewayViewDeclarations } from '@/components/settings/providers/collection/providerCollectionModel';
import { openAddProviderForPicker, useAddProviderTargetForPicker } from '@/components/sessions/modelPicker/openAddProviderForPicker';
import { SessionModelSourceBrowseHandoffContext } from '@/components/sessions/modelPicker/SessionModelSourceBrowseHandoff';
import { ProviderIcon } from '@/providers/connection/ProviderIcon';
import { oneEndpointPerConnectedAccountModel, sessionModelConnectionTitle } from '@/components/sessions/modelPicker/buildSessionModelPickerSections';
import { useGatewaySlotTitle } from '@/components/sessions/modelPicker/useGatewaySlotTitle';
import { useProviderModelProjection, useProviderPickerMachineUsesAccountSources } from '@/providers/hooks/useProviderModelProjection';
import { useProviderConnections } from '@/providers/hooks/useProviderConnections';
import { buildSessionRouteSourceRows, presentSessionRouteSourceSubtitle, type SessionRouteSourceRow } from '@/providers/session/buildSessionRouteSourceRows';
import { t } from '@/text';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { DaemonProviderModelProjectionGroupV1 } from '@happier-dev/protocol/rpc';
import type { SessionRoute } from '@/providers/session/resolveSessionRoutePresentation';

/** What the "Runs through" popover needs to name an Agent's Gateways and Providers and browse one. */
export type SessionRouteSources = Readonly<{
    machineId: string | null;
    serverId: string | null;
    agentTargetKey: string;
    shownSources: readonly (DaemonProviderModelProjectionGroupV1 | Readonly<{ connectionId: string; rows: readonly unknown[]; connectedAccountTarget?: undefined }>)[];
    hiddenSources: readonly Readonly<{ connectionId: string; modelCount: number }>[];
    /** The model picker's own read for this Agent, repeated while the popover is open so both list the same sources. */
    pickerRead?: Pick<Parameters<typeof useProviderModelProjection>[0], 'connectedServices' | 'includeSavedConnections' | 'favoriteSelections' | 'currentSelection'>;
}>;

const NO_SERVICES: readonly string[] = [];
const NO_KEPT_KEYS: ReadonlySet<string> = new Set();

function RouteSourceIcon(props: Readonly<{ contributionKey: string | null; icon: string | null; dimmed: boolean }>) {
    const { theme } = useUnistyles();
    const color = props.dimmed ? theme.colors.text.tertiary : theme.colors.text.secondary;
    return normalizeNodeForView(<ProviderIcon contributionKey={props.contributionKey} icon={props.icon} size={20} color={color} />);
}

function AddSourceIcon() {
    const { theme } = useUnistyles();
    return normalizeNodeForView(<Icon name="plus" size={20} color={theme.colors.text.secondary} />);
}

/** Trailing mark of a row that opens a source to browse. */
export function RouteSourceChevron() {
    const { theme } = useUnistyles();
    return normalizeNodeForView(<Icon name="caret-right" size={16} color={theme.colors.text.tertiary} />);
}

/**
 * The popover's Gateways and Providers groups (RT1). Mounted only inside the open popover, so the
 * connection read is demanded by the person opening it. A row opens the engine pane on that source
 * through the composer's hand-off; picking a model there stays the only commit.
 */
export function useSessionRouteSourceSections(
    sources: SessionRouteSources | undefined,
    appliedRoute?: SessionRoute,
    listedServiceIds: readonly string[] = NO_SERVICES,
): Readonly<{ sources: readonly SelectionListSectionDescriptor[];
    /** "Add provider", the list's last line, once the sources it adds to are known. */
    add: readonly SelectionListSectionDescriptor[] }> {
    const handoff = React.useContext(SessionModelSourceBrowseHandoffContext);
    const browse = handoff?.browse;
    const useAccountSources = useProviderPickerMachineUsesAccountSources(sources?.serverId, sources?.machineId);
    const connections = useProviderConnections({
        enabled: sources !== undefined && browse !== undefined,
        machineId: useAccountSources ? null : sources?.machineId ?? null,
        serverId: sources?.serverId ?? null,
    });
    const views = connections.data?.connections;
    const agentTargetKey = sources?.agentTargetKey;
    const picker = useProviderModelProjection({
        enabled: sources?.pickerRead !== undefined && browse !== undefined && sources.machineId !== null,
        machineId: sources?.machineId ?? null, serverId: sources?.serverId ?? null,
        agentTargetKey: agentTargetKey ?? null, ...sources?.pickerRead,
    });
    // The whole list can miss the source in use, for example while its key cannot be read; what is already known of it stays.
    const { shownSources, hiddenSources } = React.useMemo(() => {
        const shown: SessionRouteSources['shownSources'] = picker.shownData?.groups ?? [];
        const hidden: SessionRouteSources['hiddenSources'] = picker.shownData?.hiddenSources ?? [];
        const listed = new Set([...shown, ...hidden].map(source => source.connectionId));
        const missed = (source: Readonly<{ connectionId: string }>) => !listed.has(source.connectionId);
        return { shownSources: [...shown, ...(sources?.shownSources ?? []).filter(missed)],
            hiddenSources: [...hidden, ...(sources?.hiddenSources ?? []).filter(missed)] };
    }, [picker.shownData, sources?.hiddenSources, sources?.shownSources]);
    const accountGroups = React.useMemo(() => oneEndpointPerConnectedAccountModel(
        shownSources.flatMap(source => source.connectedAccountTarget ? [source] : []),
        { keptKeys: NO_KEPT_KEYS }), [shownSources]);
    const slotTitle = useGatewaySlotTitle(accountGroups, sources?.serverId ?? null);
    const appliedAccounts = appliedRoute?.kind === 'provider' ? appliedRoute.connectedAccountBindings : undefined;
    const selectedConnectionId = appliedRoute?.kind === 'provider' ? appliedRoute.connectionId : null;

    const sections = React.useMemo(() => {
        if (!views || !agentTargetKey || !browse) return [];
        const rows = buildSessionRouteSourceRows({
            declarationContext: connections.declarationContext,
            agentTargetKey, views, shownSources, hiddenSources,
            accountSources: { groups: accountGroups, listedServiceIds,
                title: group => sessionModelConnectionTitle(group, account => slotTitle?.({ target: account.connectedAccountTarget! }) ?? null) },
            isGateway: view => (readProviderGatewayViewDeclarations(view, connections.declarationContext)?.length ?? 0) > 0,
        });
        const section = (id: 'gateways' | 'providers', title: string, group: readonly SessionRouteSourceRow[]): SelectionListSectionDescriptor[] => (
            group.length === 0 ? [] : [{
                kind: 'static',
                id: `route-sources:${id}`,
                title,
                options: group.map(row => ({
                    id: `route-source:${row.connectionId}`,
                    label: row.label,
                    subtitle: presentSessionRouteSourceSubtitle(row),
                    icon: <RouteSourceIcon contributionKey={row.contributionKey}
                        icon={row.icon} dimmed={row.worksWith !== null} />,
                    selected: row.connectedAccountTarget
                        ? appliedAccounts?.some(binding => sameStrictJsonValue(binding.target, row.connectedAccountTarget)) === true
                        : row.connectionId === selectedConnectionId,
                    ...(row.worksWith ? { disabled: true } : {
                        rightAccessory: <RouteSourceChevron />,
                        accessibilityLabel: t('agentInput.model.browseSource', { source: row.label }),
                        onSelect: () => browse(agentTargetKey, { connectionId: row.connectionId, label: row.label,
                            ...(row.connectedAccountTarget ? { connectedAccount: true } : {}) }),
                    }),
                })),
            }]
        );
        return [
            ...section('gateways', t('settingsProvidersCollection.gateway.railGroup'), rows.gateways),
            ...section('providers', t('settingsProviders.title'), rows.providers),
        ];
    }, [accountGroups, appliedAccounts, connections.declarationContext, agentTargetKey, browse, hiddenSources, listedServiceIds,
        selectedConnectionId, shownSources, slotTitle, views]);
    const addTarget = useAddProviderTargetForPicker(sources?.serverId, sources?.machineId);
    const known = views !== undefined;
    const add = React.useMemo((): readonly SelectionListSectionDescriptor[] => !known || !agentTargetKey || !browse || !addTarget ? [] : [{
        kind: 'static',
        id: 'route-sources:add',
        options: [{
            id: 'route-source-add',
            label: t('settingsProvidersCollection.addProvider'),
            icon: <AddSourceIcon />,
            onSelect: () => openAddProviderForPicker({ target: addTarget, onAdded: scope => browse(agentTargetKey, scope) }),
        }],
    }], [addTarget, agentTargetKey, browse, known]);
    return React.useMemo(() => ({ sources: sections, add }), [add, sections]);
}
