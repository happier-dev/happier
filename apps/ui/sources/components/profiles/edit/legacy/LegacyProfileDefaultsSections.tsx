import * as React from 'react';
import { View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';

import type { ResolvedBackendCatalogEntry } from '@/agents/backendCatalog/getResolvedBackendCatalogEntries';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { getPermissionModeLabelForAgentType, getPermissionModeOptionsForAuthoring, normalizePermissionModeForAgentType } from '@/sync/domains/permissions/permissionModeOptions';
import type { PermissionMode } from '@/sync/domains/permissions/permissionTypes';
import type { SessionTranscriptStorageMode } from '@/sync/domains/session/transcriptStorageDefaults';
import { t } from '@/text';

import { resolveProfileBackendTargetKeyForEntry } from '../profileBackendEntryStorage';
import { Icon } from '@/components/ui/icons/Icon';
import { DisclosureCaret } from '@/components/ui/lists/DisclosureCaret';

export function LegacyProfileDefaultsSections(props: Readonly<{
    resolvedBackendEntries: readonly ResolvedBackendCatalogEntry[];
    supportedDirectBackendEntries: readonly ResolvedBackendCatalogEntry[];
    compatibilityByTargetKey: Readonly<Record<string, boolean>>;
    defaultPermissionModesByTargetKey: Readonly<Record<string, PermissionMode | null>>;
    sessionDefaultPermissionModeByTargetKey: Readonly<Record<string, PermissionMode | undefined>>;
    accountDefaultPermissionModes: Readonly<Record<string, PermissionMode>>;
    defaultTranscriptStorageModesByTargetKey: Readonly<Record<string, SessionTranscriptStorageMode | null>>;
    accountTranscriptStorageDefaults: Readonly<{
        byTargetKey: Readonly<Partial<Record<string, SessionTranscriptStorageMode>>>;
        globalDefault: SessionTranscriptStorageMode;
    }>;
    externalSessionsEnabled: boolean;
    openPermissionTargetKey: string | null;
    setOpenPermissionTargetKey: (targetKey: string | null) => void;
    openStorageTargetKey: string | null;
    setOpenStorageTargetKey: (targetKey: string | null) => void;
    popoverBoundaryRef: React.RefObject<unknown>;
    getPermissionAgentId: (entry: ResolvedBackendCatalogEntry) => string;
    getDisplayAgentIconName: (entry: ResolvedBackendCatalogEntry) => string;
    getPermissionIconName: (agentId: string, mode: PermissionMode) => string;
    setDefaultPermissionMode: (targetKey: string, mode: PermissionMode | null) => void;
    setDefaultTranscriptStorageMode: (targetKey: string, mode: SessionTranscriptStorageMode | null) => void;
}>) {
    const { theme } = useUnistyles();
    const compatibleEntries = props.resolvedBackendEntries.flatMap((entry) => {
        const targetKey = resolveProfileBackendTargetKeyForEntry(entry);
        if (props.compatibilityByTargetKey[targetKey] !== true) return [];
        const agentId = props.getPermissionAgentId(entry);
        const options = getPermissionModeOptionsForAuthoring(agentId, entry.kind === 'configuredBackend');
        return options.length > 0 ? [{ entry, targetKey, agentId, options }] : [];
    });
    const compatibleDirectEntries = props.supportedDirectBackendEntries.filter((entry) =>
        props.compatibilityByTargetKey[resolveProfileBackendTargetKeyForEntry(entry)] === true);

    return <>
        {compatibleEntries.length > 0 ? <ItemGroup title={t('profiles.defaultPermissions.title')} description={t('profiles.defaultPermissions.footer')}>
            {compatibleEntries.map(({ entry, targetKey, agentId, options }, index) => {
                const override = props.defaultPermissionModesByTargetKey[targetKey];
                const accountDefault = normalizePermissionModeForAgentType(
                    props.sessionDefaultPermissionModeByTargetKey[targetKey]
                        ?? props.accountDefaultPermissionModes[agentId]
                        ?? 'default',
                    agentId,
                );
                const effectiveMode = override ?? accountDefault;
                return <DropdownMenu
                    key={entry.backendTargetKey}
                    open={props.openPermissionTargetKey === entry.backendTargetKey}
                    onOpenChange={(open) => props.setOpenPermissionTargetKey(open ? entry.backendTargetKey : null)}
                    popoverBoundaryRef={props.popoverBoundaryRef}
                    variant="selectable"
                    search={false}
                    showCategoryTitles={false}
                    matchTriggerWidth
                    connectToTrigger
                    rowKind="item"
                    selectedId={override ?? '__account__'}
                    trigger={({ open, toggle }) => <Item
                        selected={false}
                        title={entry.title}
                        subtitle={override
                            ? getPermissionModeLabelForAgentType(agentId, override)
                            : t('profiles.defaultPermissions.accountDefaultSubtitle', {
                                label: getPermissionModeLabelForAgentType(agentId, accountDefault),
                            })}
                        icon={<Icon name={props.getDisplayAgentIconName(entry) as never} size={29} color={theme.colors.text.secondary} />}
                        rightElement={<View style={{ flexDirection: 'row', alignItems: 'center', gap: theme.space.s8 }}>
                            <Icon name={props.getPermissionIconName(agentId, effectiveMode) as never} size={20} color={theme.colors.text.secondary} />
                            <DisclosureCaret expanded={open} size={20} />
                        </View>}
                        showChevron={false}
                        onPress={toggle}
                        showDivider={index < compatibleEntries.length - 1}
                    />}
                    items={[
                        {
                            id: '__account__',
                            title: t('profiles.defaultPermissions.useAccountDefault'),
                            subtitle: t('profiles.defaultPermissions.currently', {
                                label: getPermissionModeLabelForAgentType(agentId, accountDefault),
                            }),
                            icon: <View style={{ width: 32, height: 32, alignItems: 'center', justifyContent: 'center' }}>
                                <Icon name="sliders-horizontal" size={20} color={theme.colors.text.secondary} />
                            </View>,
                        },
                        ...options.map((option) => ({
                            id: option.value,
                            title: option.label,
                            subtitle: option.description,
                            icon: <View style={{ width: 32, height: 32, alignItems: 'center', justifyContent: 'center' }}>
                                <Icon name={option.icon as never} size={20} color={theme.colors.text.secondary} />
                            </View>,
                        })),
                    ]}
                    onSelect={(id) => {
                        props.setDefaultPermissionMode(targetKey, id === '__account__' ? null : id as PermissionMode);
                        props.setOpenPermissionTargetKey(null);
                    }}
                />;
            })}
        </ItemGroup> : null}

        {props.externalSessionsEnabled && compatibleDirectEntries.length > 0 ? <ItemGroup
            title={t('profiles.defaultStorage.title')}
            description={t('profiles.defaultStorage.footer')}
        >
            {compatibleDirectEntries.map((entry, index) => {
                const targetKey = resolveProfileBackendTargetKeyForEntry(entry);
                const override = props.defaultTranscriptStorageModesByTargetKey[targetKey];
                const accountDefault = props.accountTranscriptStorageDefaults.byTargetKey[entry.backendTargetKey]
                    ?? props.accountTranscriptStorageDefaults.globalDefault;
                const effectiveMode = override ?? accountDefault;
                return <DropdownMenu
                    key={`storage-${entry.backendTargetKey}`}
                    open={props.openStorageTargetKey === entry.backendTargetKey}
                    onOpenChange={(open) => props.setOpenStorageTargetKey(open ? entry.backendTargetKey : null)}
                    popoverBoundaryRef={props.popoverBoundaryRef}
                    variant="selectable"
                    search={false}
                    showCategoryTitles={false}
                    matchTriggerWidth
                    connectToTrigger
                    rowKind="item"
                    selectedId={override ?? '__account__'}
                    trigger={({ open, toggle }) => <Item
                        selected={false}
                        title={entry.title}
                        subtitle={override
                            ? t(`sessionsList.storage${override === 'direct' ? 'Direct' : 'Persisted'}Tab`)
                            : t('profiles.defaultStorage.accountDefaultSubtitle', {
                                label: t(`sessionsList.storage${accountDefault === 'direct' ? 'Direct' : 'Persisted'}Tab`),
                            })}
                        icon={<Icon name={props.getDisplayAgentIconName(entry) as never} size={29} color={theme.colors.text.secondary} />}
                        rightElement={<View style={{ flexDirection: 'row', alignItems: 'center', gap: theme.space.s8 }}>
                            <Icon name={effectiveMode === 'direct' ? 'radio' : 'floppy-disk'} size={20} color={theme.colors.text.secondary} />
                            <DisclosureCaret expanded={open} size={20} />
                        </View>}
                        showChevron={false}
                        onPress={toggle}
                        showDivider={index < compatibleDirectEntries.length - 1}
                    />}
                    items={[
                        {
                            id: '__account__',
                            title: t('profiles.defaultStorage.useAccountDefault'),
                            subtitle: t('profiles.defaultStorage.currently', {
                                label: t(`sessionsList.storage${accountDefault === 'direct' ? 'Direct' : 'Persisted'}Tab`),
                            }),
                            icon: <View style={{ width: 32, height: 32, alignItems: 'center', justifyContent: 'center' }}>
                                <Icon name="sliders-horizontal" size={20} color={theme.colors.text.secondary} />
                            </View>,
                        },
                        {
                            id: 'persisted',
                            title: t('sessionsList.storagePersistedTab'),
                            subtitle: t('settingsSession.defaultStorage.persistedSubtitle'),
                            icon: <View style={{ width: 32, height: 32, alignItems: 'center', justifyContent: 'center' }}>
                                <Icon name="floppy-disk" size={20} color={theme.colors.text.secondary} />
                            </View>,
                        },
                        {
                            id: 'direct',
                            title: t('sessionsList.storageDirectTab'),
                            subtitle: t('settingsSession.defaultStorage.directSubtitle'),
                            icon: <View style={{ width: 32, height: 32, alignItems: 'center', justifyContent: 'center' }}>
                                <Icon name="radio" size={20} color={theme.colors.text.secondary} />
                            </View>,
                        },
                    ]}
                    onSelect={(id) => {
                        props.setDefaultTranscriptStorageMode(
                            targetKey,
                            id === '__account__' ? null : id as SessionTranscriptStorageMode,
                        );
                        props.setOpenStorageTargetKey(null);
                    }}
                />;
            })}
        </ItemGroup> : null}
    </>;
}
