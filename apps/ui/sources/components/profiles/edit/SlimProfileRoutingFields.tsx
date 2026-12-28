import { canStartDirectSessionV1 } from '@happier-dev/protocol/sessions/creation/resolveSessionStartV1';
import * as React from 'react';
import { backendTargetKeysMatch } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import type { LaunchProfileV2 } from '@happier-dev/protocol/profiles/v2/schema';

import type { ResolvedBackendCatalogEntry } from '@/agents/backendCatalog/getResolvedBackendCatalogEntries';
import { AgentIcon } from '@/agents/registry/AgentIcon';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { CountedDisclosureItem } from '@/components/ui/lists/CountedDisclosureItem';
import { getPermissionModeLabelForAgentType, getPermissionModeOptionsForAuthoring, getPermissionModesWithinCeiling, restrictPermissionModeOptions } from '@/sync/domains/permissions/permissionModeOptions';
import type { PermissionMode } from '@/sync/domains/permissions/permissionTypes';
import { t } from '@/text';
import { resolveProfileBackendTargetKeyForEntry } from './profileBackendEntryStorage';

type Entry = ResolvedBackendCatalogEntry;

/** A per-agent default's one line: which agents differ from the account default, if any. */
function summarizeChanged(agentTitles: readonly string[]): string {
    return agentTitles.length > 0
        ? t('profiles.agentDefaults.changedFor', { agents: agentTitles.join(', ') })
        : t('profiles.agentDefaults.allAccountDefault');
}

/**
 * What the Preset sets for each Agent it doesn't name: they apply once a person switches Agent in the composer. The
 * chosen Agent's own permission is the Permission row.
 */
export function SlimProfileAgentDefaultsFields(props: Readonly<{
    entries: readonly Entry[];
    chosenAgentTargetKey?: string;
    permissionCeiling?: PermissionMode;
    defaultPermissionModeByTargetKey: LaunchProfileV2['defaultPermissionModeByTargetKey'];
    defaultPersistenceModeByTargetKey: LaunchProfileV2['defaultPersistenceModeByTargetKey'];
    onPermissionDefaultsChange: (value: LaunchProfileV2['defaultPermissionModeByTargetKey']) => void;
    onPersistenceDefaultsChange: (value: LaunchProfileV2['defaultPersistenceModeByTargetKey']) => void;
}>) {
    const [openPermissionTarget, setOpenPermissionTarget] = React.useState<string | null>(null);
    const [openPersistenceTarget, setOpenPersistenceTarget] = React.useState<string | null>(null);
    const { permissionCeiling } = props;
    const permissionEntries = React.useMemo(() => {
        const allowed = getPermissionModesWithinCeiling(permissionCeiling);
        return props.entries.flatMap((entry) => {
            if (props.chosenAgentTargetKey && backendTargetKeysMatch(resolveProfileBackendTargetKeyForEntry(entry), props.chosenAgentTargetKey)) return [];
            const agentId = entry.builtInAgentId ?? entry.catalogAgentId ?? entry.agentId;
            const options = restrictPermissionModeOptions(
                getPermissionModeOptionsForAuthoring(agentId, entry.kind === 'configuredBackend'), allowed,
            );
            return options.length > 0 ? [{ entry, agentId, options }] : [];
        });
    }, [permissionCeiling, props.chosenAgentTargetKey, props.entries]);
    const permissionSubtitle = summarizeChanged(permissionEntries
        .filter(({ entry }) => props.defaultPermissionModeByTargetKey[resolveProfileBackendTargetKeyForEntry(entry)] != null)
        .map(({ entry }) => entry.title));

    return <>
        {permissionEntries.length > 0 ? (
            <CountedDisclosureItem
                testID="profile-routing.permissions"
                title={t('profiles.defaultPermissions.title')}
                subtitle={permissionSubtitle}
                showDivider
            >
            {permissionEntries.map(({ entry, agentId, options }) => {
                const targetKey = resolveProfileBackendTargetKeyForEntry(entry);
                const selected = props.defaultPermissionModeByTargetKey[targetKey];
                return <DropdownMenu
                    key={`permission:${targetKey}`}
                    open={openPermissionTarget === targetKey}
                    onOpenChange={(open) => setOpenPermissionTarget(open ? targetKey : null)}
                    variant="selectable"
                    search={false}
                    showCategoryTitles={false}
                    rowKind="item"
                    selectedId={selected ?? '__account__'}
                    itemTrigger={{
                        title: entry.title,
                        icon: <AgentIcon agentId={agentId} size={22} />,
                        subtitle: selected ? getPermissionModeLabelForAgentType(agentId, selected as PermissionMode) : t('profiles.defaultPermissions.useAccountDefault'),
                        showSelectedDetail: false,
                        showSelectedSubtitle: false,
                    }}
                    items={[
                        { id: '__account__', title: t('profiles.defaultPermissions.useAccountDefault') },
                        ...options.map((option) => ({
                            id: option.value,
                            title: option.label,
                            subtitle: option.description,
                        })),
                    ]}
                    onSelect={(id) => {
                        const next = { ...props.defaultPermissionModeByTargetKey };
                        if (id === '__account__') delete next[targetKey];
                        else next[targetKey] = id as PermissionMode;
                        props.onPermissionDefaultsChange(next);
                    }}
                />;
            })}
            </CountedDisclosureItem>
        ) : null}
            <CountedDisclosureItem
                testID="profile-routing.storage"
                title={t('profiles.defaultStorage.title')}
                subtitle={summarizeChanged(props.entries
                    .filter((entry) => props.defaultPersistenceModeByTargetKey[resolveProfileBackendTargetKeyForEntry(entry)] != null)
                    .map((entry) => entry.title))}
            >
            {props.entries.map((entry) => {
                const targetKey = resolveProfileBackendTargetKeyForEntry(entry);
                const selected = props.defaultPersistenceModeByTargetKey[targetKey];
                return <DropdownMenu
                    key={`storage:${targetKey}`}
                    open={openPersistenceTarget === targetKey}
                    onOpenChange={(open) => setOpenPersistenceTarget(open ? targetKey : null)}
                    variant="selectable"
                    search={false}
                    showCategoryTitles={false}
                    rowKind="item"
                    selectedId={selected ?? '__account__'}
                    itemTrigger={{
                        title: entry.title,
                        icon: <AgentIcon agentId={entry.builtInAgentId ?? entry.catalogAgentId ?? entry.agentId} size={22} />,
                        subtitle: selected ? t(`sessionsList.storage${selected === 'direct' ? 'Direct' : 'Persisted'}Tab`) : t('profiles.defaultStorage.useAccountDefault'),
                        showSelectedDetail: false,
                        showSelectedSubtitle: false,
                    }}
                    items={[
                        { id: '__account__', title: t('profiles.defaultStorage.useAccountDefault') },
                        { id: 'persisted', title: t('sessionsList.storagePersistedTab') },
                        { id: 'direct', title: t('sessionsList.storageDirectTab'), ...(canStartDirectSessionV1(entry.builtInAgentId ?? entry.catalogAgentId ?? entry.agentId) ? {} : {
                            disabled: true, subtitle: t('settingsSession.defaultStorage.directUnavailable') }) },
                    ]}
                    onSelect={(id) => {
                        const next = { ...props.defaultPersistenceModeByTargetKey };
                        if (id === '__account__') delete next[targetKey];
                        else next[targetKey] = id as 'persisted' | 'direct';
                        props.onPersistenceDefaultsChange(next);
                    }}
                />;
            })}
            </CountedDisclosureItem>
    </>;
}
