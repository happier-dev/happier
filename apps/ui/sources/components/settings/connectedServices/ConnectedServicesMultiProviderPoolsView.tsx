import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';
import type { MultiProviderPoolLegV1, MultiProviderPoolModelV1, MultiProviderPoolV1 } from '@happier-dev/protocol/connect/multiProviderPoolV1';
import type { QualifiedConnectedAccountGroupRef } from '@happier-dev/protocol/connect/qualifiedConnectedAccountProjectionsV4';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { PROVIDER_REASONING_EFFORT_OPTION_ID } from '@happier-dev/protocol/providers/catalog/reasoningEffort';
import { buildAcpConfigOptionOverridesV1 } from '@happier-dev/protocol/sessions/metadata/overrides';
import type { WorkflowStepExecutionSelection } from '@happier-dev/protocol/workflows/workflowV1';

import { Redirect, useLocalSearchParams, useRouter } from '@/components/appShell/workspace/destinationRoute';
import { SessionAuthoringControls } from '@/components/sessions/authoring/controls/SessionAuthoringControls';
import type { SessionAuthoringControlFacts } from '@/components/sessions/authoring/controls/sessionAuthoringFieldControls';
import { useSessionAuthoringControlFacts } from '@/components/sessions/authoring/controls/useSessionAuthoringControlFacts';
import { buildSessionModelSelectionForAgentTarget } from '@/components/sessions/authoring/sessionModelSelectionValue';
import { SettingAnchor, SettingRow, useRequestedSettingAnchor } from '@/components/settings/shell/SettingRow';
import { SettingsPageHeader } from '@/components/settings/shell/SettingsPageHeader';
import { useSettingActionFeedback } from '@/components/settings/shell/useSettingActionFeedback';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import type { DropdownMenuItem } from '@/components/ui/forms/dropdown/DropdownMenu';
import { Switch } from '@/components/ui/forms/Switch';
import { Icon } from '@/components/ui/icons/Icon';
import { PageHeaderMarkIcon } from '@/components/ui/layout/PageHeaderMarkSlot';
import { PageLeaveActions } from '@/components/ui/layout/PageLeaveActions';
import { CollectionAddMenu } from '@/components/ui/lists/collection/CollectionAddMenu';
import { useCollectionDraftTitle } from '@/components/ui/lists/collection/CollectionDraftTitle';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemList } from '@/components/ui/lists/ItemList';
import { ItemRowActions } from '@/components/ui/lists/ItemRowActions';
import { SectionContentRow } from '@/components/ui/lists/SectionContentRow';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { StatusPill } from '@/components/ui/status/StatusPill';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { useConnectedServiceQuotaSnapshots } from '@/hooks/server/connectedServices/useConnectedServiceQuotaSnapshots';
import { selectConnectedMetadataLabels, useConnectedMetadataCatalog } from '@/hooks/server/connectedServices/useConnectedMetadataCatalog';
import { useConnectedAccountIdentityPrivacy } from '@/hooks/ui/useConnectedAccountIdentityPrivacy';
import { Modal } from '@/modal';
import { randomUUID } from '@/platform/randomUUID';
import { buildNewConnectedAccountPoolRoute } from '@/sync/domains/connectedServices/connectedAccountSettingsRoute';
import { getStorage } from '@/sync/domains/state/storageStore';
import { areSnapshotProjectionsEquivalent, retainDeep } from '@/sync/domains/state/structuralSharing';
import { useActiveServerAccountScope } from '@/sync/store/hooks';
import { useSettingsReady, useSettingsValues } from '@/sync/store/settingsReadHooks';
import { t } from '@/text';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { formatAsOfTime } from '@/utils/time/formatAsOfTime';
import { ConnectedServiceMark } from './ConnectedServiceMark';
import { buildMultiProviderPoolSettingsRoute, CONNECTED_SERVICES_COLLECTION_ROUTE } from './collection/connectedServicesCollectionRoutes';
import { selectNewPoolServices } from './collection/NewPoolMenu';
import { useConnectedServicesIndex } from './model/useConnectedServicesIndex';
import { projectMultiProviderPoolLegUsage, replaceMultiProviderPoolLegs, type MultiProviderPoolLegUsage } from './multiProviderPoolEditorModel';
import { PoolMemberRow } from './pools/PoolMemberRow';
import type { PoolMemberQuota } from './pools/QualifiedPoolDetailView';
import { presentConnectedServicesIndexAccount } from './model/presentConnectedServicesIndexAccount';
import type { ConnectedServicesIndexSheet } from './model/buildConnectedServicesIndexModel';
import { MULTI_PROVIDER_POOL_SETTINGS } from './multiProviderPoolSettings';

const SETTINGS_KEYS = ['multiProviderPoolsV1', 'defaultMultiProviderPoolIdV1'] as const;
const ENGINE_FIELDS = ['agentTarget'] as const;
const NO_LEG_USAGE: Readonly<Record<string, MultiProviderPoolLegUsage>> = Object.freeze({});
const NO_MEMBER_ACTIONS: readonly never[] = Object.freeze([]);
/** A model column keeps room for its Agent mark and a model's name; a narrower table stacks each row's fields. */
const MODEL_COLUMN_MIN_WIDTH_PX = 180;
/** The row's end: its remove control, or the same space on the fallback row. */
const MODEL_ROW_END_WIDTH_PX = 36;
const cellAddress = (row: number | 'fallback', column: number) => ({ row, column });
const newGroupItemId = (serviceKey: string) => `new:${serviceKey}`;

/**
 * Each account pool's members and state from the quota snapshots already held for this Account: `cache_only`
 * reads what Credentials and the pool pages fetched and starts no request or timer of its own.
 */
function useMultiProviderPoolLegUsage(
    sheets: readonly ConnectedServicesIndexSheet[],
    legs: readonly MultiProviderPoolLegV1[] | undefined,
): Readonly<Record<string, MultiProviderPoolLegUsage>> {
    const legPools = React.useMemo(() => {
        if (!legs?.length) return [];
        const legKeys = new Set(legs.map(leg => groupKey(leg.group)));
        return sheets.flatMap(sheet => sheet.pools.flatMap(pool => {
            const key = groupKey(pool.ref);
            return legKeys.has(key) ? [{ key, sheet, pool }] : [];
        }));
    }, [legs, sheets]);
    const refs = React.useMemo(() => legPools.flatMap(({ pool }) => pool.members.flatMap(member =>
        'connectedAccountId' in member ? [{ ref: { service: pool.ref.service, accountId: member.connectedAccountId } }] : [])), [legPools]);
    const labelsByKey = useConnectedMetadataCatalog(undefined, selectConnectedMetadataLabels, { enabled: refs.length > 0 });
    const { present } = useConnectedAccountIdentityPrivacy();
    const quotas = useConnectedServiceQuotaSnapshots(refs, { fetchPolicy: 'cache_only' });
    const retained = React.useRef(NO_LEG_USAGE);
    return React.useMemo(() => {
        const quotaByAccount = new Map<string, PoolMemberQuota>();
        for (const profile of quotas.profiles) {
            if (profile.kind !== 'qualified') continue;
            quotaByAccount.set(JSON.stringify([buildQualifiedPluginContributionKey(profile.ref.service), profile.ref.accountId]), {
                snapshot: quotas.snapshotsByKey[profile.key] ?? null,
                loading: quotas.loadingByKey[profile.key] === true,
                failed: quotas.errorsByKey[profile.key] != null,
            });
        }
        const now = Date.now();
        const byGroup: Record<string, MultiProviderPoolLegUsage> = {};
        for (const { key, sheet, pool } of legPools) {
            byGroup[key] = projectMultiProviderPoolLegUsage({
                activeAccountId: pool.activeConnectedAccountId,
                quotaLimitSelection: pool.policy.quotaLimitSelection,
                now,
                members: pool.members.flatMap(member => {
                    if (!('connectedAccountId' in member)) return [];
                    const account = sheet.accounts.find(candidate => candidate.accountId === member.connectedAccountId);
                    const shown = account ? presentConnectedServicesIndexAccount(sheet, account, labelsByKey, present) : null;
                    return [{
                        accountId: member.connectedAccountId,
                        title: shown?.title ?? member.connectedAccountId,
                        identityLabel: shown?.identityLabel ?? null,
                        enabled: member.enabled,
                        credentialStatus: account?.status,
                        ...(account?.kind === 'qualified' ? { signedOutAccount: { ref: account.profile.ref, authenticationModeId: account.profile.authenticationModeId } } : {}),
                        quota: quotaByAccount.get(JSON.stringify([buildQualifiedPluginContributionKey(pool.ref.service), member.connectedAccountId])),
                    }];
                }),
            });
        }
        retained.current = retainDeep(retained.current, byGroup);
        return retained.current;
    }, [labelsByKey, legPools, present, quotas.errorsByKey, quotas.loadingByKey, quotas.profiles, quotas.snapshotsByKey]);
}

type GroupChoice = Readonly<{ id: string; title: string; service: string; group: QualifiedConnectedAccountGroupRef; legacyServiceId: string | null }>;
type Cell = Readonly<{ column: number; row: number | 'fallback' }>;

function groupKey(group: QualifiedConnectedAccountGroupRef): string {
    return JSON.stringify([buildQualifiedPluginContributionKey(group.service), group.groupId]);
}

/** One cell of the model table: the shared engine picker, offering only Agents this provider can sign in. */
const PoolModelCell = React.memo(function PoolModelCell(props: Readonly<{
    testID: string;
    facts: SessionAuthoringControlFacts;
    group: QualifiedConnectedAccountGroupRef;
    model: MultiProviderPoolModelV1 | null;
    address: Cell;
    disabled: boolean;
    onChoose(address: Cell, model: MultiProviderPoolModelV1 | null): void;
}>) {
    const { facts, group, model, address, onChoose } = props;
    const serviceKey = buildQualifiedPluginContributionKey(group.service);
    const legFacts = React.useMemo(() => {
        const matchesLeg = (target: NonNullable<typeof facts.agentTargets>[number]) =>
            target.connectedAccounts?.some(account => buildQualifiedPluginContributionKey(account.service) === serviceKey) === true;
        return {
            ...facts,
            agentTargets: facts.agentTargets?.filter(matchesLeg),
            retainedAgentTargets: facts.retainedAgentTargets?.filter(matchesLeg),
        };
    }, [facts, serviceKey]);
    const values = React.useMemo<WorkflowStepExecutionSelection>(() => ({
        agentTarget: model?.agentTarget,
        modelSelection: model ? buildSessionModelSelectionForAgentTarget({ agentTarget: model.agentTarget, modelId: model.modelId, updatedAt: 0 }) ?? undefined : undefined,
        sessionConfigOptionOverrides: model?.effort ? buildAcpConfigOptionOverridesV1({
            updatedAt: 0, overrides: { [model.effort.optionId]: { value: model.effort.valueId, updatedAt: 0 } },
        }) : undefined,
        connectedServices: { v: 2, bindingsByServiceId: {
            [serviceKey]: { source: 'connected', selection: 'group', groupId: group.groupId },
        } },
    }), [model, serviceKey, group.groupId]);
    return <SessionAuthoringControls
        testIDPrefix={props.testID}
        presentation="selects"
        fields={ENGINE_FIELDS}
        facts={legFacts}
        values={values}
        disabled={props.disabled}
        // A chosen cell's picker leads with the way back to none.
        overriddenFields={model ? 'all' : undefined}
        resetOverride={{ label: t('multiProviderPools.none'), onResetField: () => onChoose(address, null) }}
        onChangeField={() => {}}
        onChangeFields={(selection) => {
            const agentTarget = selection.agentTarget;
            const modelId = selection.modelSelection?.ref.modelId ?? 'default';
            if (!agentTarget) return;
            const overrides = Object.entries(selection.sessionConfigOptionOverrides?.overrides ?? {});
            const effortEntry = overrides.find(([id]) => id === PROVIDER_REASONING_EFFORT_OPTION_ID)
                ?? (overrides.length === 1 ? overrides[0] : undefined);
            const effort = effortEntry && typeof effortEntry[1].value === 'string'
                ? { optionId: effortEntry[0], valueId: effortEntry[1].value } : undefined;
            onChoose(address, { agentTarget, modelId, ...(effort ? { effort } : {}) });
        }}
    />;
});

/**
 * One multi-provider pool as one page (lab `multipool`): its name, its providers in priority order with
 * each one's accounts and what they have left, and the models that stand in for each other across them.
 * Credentials' Pools group lists the pools, so without one named in the route this opens the default pool,
 * or the new pool's draft while there is none.
 */
export function ConnectedServicesMultiProviderPoolsView() {
    const router = useRouter();
    const params = useLocalSearchParams<{ poolId?: string | string[]; add?: string | string[] }>();
    const routePoolId = Array.isArray(params.poolId) ? params.poolId[0] : params.poolId;
    const adding = (Array.isArray(params.add) ? params.add[0] : params.add) === '1';
    const requestedSetting = useRequestedSettingAnchor();
    const scope = useActiveServerAccountScope();
    const index = useConnectedServicesIndex({ agents: 'load' });
    const { multiProviderPoolsV1: pools, defaultMultiProviderPoolIdV1: defaultId } = useSettingsValues(SETTINGS_KEYS);
    const settingsReady = useSettingsReady();
    const { ready, setSetting } = useSettingActionFeedback();
    const groups = React.useMemo(() => index.indexModel.sheets.flatMap(sheet => sheet.pools.map(pool => ({
        id: groupKey(pool.ref), title: pool.displayName ?? pool.ref.groupId, service: sheet.label, group: pool.ref,
        legacyServiceId: sheet.legacyServiceId,
    }))) satisfies GroupChoice[], [index.indexModel.sheets]);
    const scopeKey = JSON.stringify([scope?.serverId, scope?.accountId]);
    const selected = routePoolId ? pools.find(pool => pool.id === routePoolId) : undefined;
    const landing = routePoolId || adding ? undefined : pools.find(pool => pool.id === defaultId) ?? pools[0];
    const catalogMachine = index.targetSelection.selectedTargetServerMatchesActiveAccount && index.targetSelection.canExecute
        ? index.targetSelection.selectedTarget : null;
    if (landing) return <Redirect href={buildMultiProviderPoolSettingsRoute(landing.id, requestedSetting) as never} />;
    if (!adding && !selected && !settingsReady) return (
        <ItemList testID="multi-provider-pools" pageColumn="wide">
            <SettingsPageHeader title={t('multiProviderPools.title')} alwaysShowTitle leading={<PageHeaderMarkIcon name="stack" />} />
            <SurfaceStateCard size="line" kind="loading" title={t('common.loading')} />
        </ItemList>
    );
    return <LivePoolEditor
        key={`${scopeKey}:${routePoolId ?? ''}`}
        missing={Boolean(routePoolId && !selected)}
        selected={selected}
        groups={groups}
        sheets={index.indexModel.sheets}
        newGroupServices={selectNewPoolServices(index.indexModel)}
        machineId={catalogMachine?.machineId ?? index.appShellProjection.machineId ?? null}
        serverId={scope?.serverId ?? null}
        isDefault={selected !== undefined && selected.id === defaultId}
        ready={ready && (routePoolId != null || settingsReady)}
        registryReadFailure={index.registryReadFailure}
        setSetting={setSetting}
        openPool={id => router.replace((id ? buildMultiProviderPoolSettingsRoute(id) : CONNECTED_SERVICES_COLLECTION_ROUTE) as never)}
        createGroup={service => {
            const route = buildNewConnectedAccountPoolRoute(service);
            if (route) router.push(route);
        }}
    />;
}

type PoolEditorProps = Readonly<{
    /** The saved pool; absent for a new one. */
    selected?: MultiProviderPoolV1;
    missing: boolean;
    groups: readonly GroupChoice[];
    /** Each account pool's members with their held limits, keyed like a leg; absent while nothing is known. */
    legUsageByGroupKey?: Readonly<Record<string, MultiProviderPoolLegUsage>>;
    newGroupServices: ReturnType<typeof selectNewPoolServices>;
    machineId: string | null;
    serverId: string | null;
    isDefault: boolean;
    ready: boolean;
    registryReadFailure: ReturnType<typeof useConnectedServicesIndex>['registryReadFailure'];
    setSetting: ReturnType<typeof useSettingActionFeedback>['setSetting'];
    /** The saved pool after Create; null leaves the page (Discard, Delete). */
    openPool(id: string | null): void;
    createGroup(service: GroupChoice['group']['service']): void;
}>;

/** The specimen renders the same editor with fixture usage. */
export function PoolEditor(props: PoolEditorProps) {
    return <PoolEditorBody {...props} {...usePoolEditorDraft(props.selected)} />;
}

function LivePoolEditor({ sheets, ...props }: Omit<PoolEditorProps, 'legUsageByGroupKey'> & Readonly<{
    sheets: readonly ConnectedServicesIndexSheet[];
}>) {
    const state = usePoolEditorDraft(props.selected);
    const legUsageByGroupKey = useMultiProviderPoolLegUsage(sheets, state.draft.legs);
    return <PoolEditorBody {...props} {...state} legUsageByGroupKey={legUsageByGroupKey} />;
}

function usePoolEditorDraft(selected?: MultiProviderPoolV1) {
    const [blank] = React.useState((): MultiProviderPoolV1 => ({ id: randomUUID(), label: '', legs: [], models: [] }));
    const [edited, setDraft] = React.useState<{
        value: MultiProviderPoolV1;
        base?: { pool: MultiProviderPoolV1; settingsVersion: number };
    } | null>(null);
    const setEdited = (value: MultiProviderPoolV1 | null) => {
        if (value === null) {
            setDraft(null);
            return;
        }
        const settingsVersion = selected ? getStorage().getState().settingsVersion : null;
        const base = selected && settingsVersion !== null ? { pool: selected, settingsVersion } : undefined;
        setDraft(current => ({ value, base: current ? current.base : base }));
    };
    return { draft: edited?.value ?? selected ?? blank, dirty: edited !== null, base: edited?.base, setEdited };
}

function PoolEditorBody({ draft, dirty, base, setEdited, ...props }: PoolEditorProps & ReturnType<typeof usePoolEditorDraft>) {
    const { selected } = props;
    const { theme } = useUnistyles();
    const addGlyph = <Icon name="plus" size={14} color={theme.colors.text.primary} />;
    const [busy, setBusy] = React.useState(false);
    const [tableWidth, setTableWidth] = React.useState<number | null>(null);
    const facts = useSessionAuthoringControlFacts({ serverId: props.serverId, machineId: props.machineId, profilesDemanded: false });
    const { publish: publishDraftTitle } = useCollectionDraftTitle();
    const draftTitle = selected ? '' : draft.label.trim();
    React.useEffect(() => { publishDraftTitle(draftTitle); }, [draftTitle, publishDraftTitle]);
    React.useEffect(() => () => publishDraftTitle(''), [publishDraftTitle]);
    const groupsByKey = React.useMemo(() => new Map(props.groups.map(group => [group.id, group])), [props.groups]);
    const updateLegs = (legs: MultiProviderPoolLegV1[]) => setEdited(replaceMultiProviderPoolLegs(draft, legs));
    const updateModel = useEventCallback(({ row, column }: Cell, model: MultiProviderPoolModelV1 | null) => {
        setEdited(row === 'fallback' ? {
            ...draft, legs: draft.legs.map(({ group, fallback }, index) => index === column
                ? { group, ...(model ? { fallback: model } : {}) }
                : { group, ...(fallback ? { fallback } : {}) }),
        } : {
            ...draft, models: draft.models.map((values, index) => index === row
                ? values.map((value, legIndex) => legIndex === column ? model : value) : values),
        });
    });
    const move = (column: number, direction: -1 | 1) => {
        const legs = [...draft.legs];
        const [leg] = legs.splice(column, 1);
        legs.splice(column + direction, 0, leg!);
        updateLegs(legs);
    };
    const persist = async (value: MultiProviderPoolV1 | null) => {
        const { settings, settingsVersion } = getStorage().getState();
        if (busy) return;
        setBusy(true);
        try {
            const previous = settings.multiProviderPoolsV1;
            const currentPool = base && previous.find(pool => pool.id === base.pool.id);
            // Keep the draft's write precondition when this pool changed or disappeared.
            const expectedSettingsVersion = value !== null && base && !areSnapshotProjectionsEquivalent(base.pool, currentPool)
                ? base.settingsVersion
                : settingsVersion ?? undefined;
            const next = value === null
                ? previous.filter(pool => pool.id !== draft.id)
                : previous.some(pool => pool.id === value.id)
                    ? previous.map(pool => pool.id === value.id ? value : pool)
                    : [...previous, value];
            if (await props.setSetting(MULTI_PROVIDER_POOL_SETTINGS.settings.multiProviderPools, next, {
                confirmed: true, expectedSettingsVersion,
            })) {
                setEdited(null);
                if (selected?.id !== value?.id) props.openPool(value?.id ?? null);
            }
        } finally {
            setBusy(false);
        }
    };

    if (props.missing && !dirty) return (
        <ItemList testID="multi-provider-pools" pageColumn="wide">
            <SettingsPageHeader title={t('multiProviderPools.missingPool')} alwaysShowTitle leading={<PageHeaderMarkIcon name="stack" />} />
        </ItemList>
    );

    const legs = draft.legs.map((leg, column) => {
        const key = groupKey(leg.group);
        const group = groupsByKey.get(key);
        return { key, column, leg, group, usage: props.legUsageByGroupKey?.[key],
            provider: group?.service ?? t('multiProviderPools.missingGroup') };
    });
    const usedKeys = new Set(legs.map(leg => leg.key));
    const legItems: DropdownMenuItem[] = [
        ...props.groups.filter(group => !usedKeys.has(group.id)).map((group): DropdownMenuItem => ({
            id: group.id, title: group.title, subtitle: group.service,
            icon: <ConnectedServiceMark legacyServiceId={group.legacyServiceId} service={group.group.service} size="inline" />,
        })),
        ...props.newGroupServices.map((sheet): DropdownMenuItem => ({
            id: newGroupItemId(sheet.serviceKey), title: t('connectedServicesCollection.newPoolDraft', { service: sheet.label }),
            icon: <Icon name="plus" size={16} color={theme.colors.text.secondary} />,
        })),
    ];
    const addLeg = (renderTrigger: (toggle: () => void) => React.ReactNode) => <CollectionAddMenu
        testID="multi-provider-pool:add-leg-menu"
        items={legItems}
        label={t('multiProviderPools.addLeg')}
        searchPlaceholder={t('common.search')}
        onSelect={id => {
            const entry = groupsByKey.get(id);
            if (entry) { updateLegs([...draft.legs, { group: entry.group }]); return; }
            const sheet = props.newGroupServices.find(candidate => newGroupItemId(candidate.serviceKey) === id);
            if (sheet) props.createGroup(sheet.service);
        }}
        renderTrigger={renderTrigger}
    />;
    // Each column keeps room for a model's name beside its Agent mark; with less the row's fields stack.
    const tableStacked = tableWidth !== null && tableWidth < legs.length * MODEL_COLUMN_MIN_WIDTH_PX;
    const modelRow = (row: Cell['row'], models: readonly (MultiProviderPoolModelV1 | null)[], end: React.ReactNode) => (
        <View style={styles.modelRow}>
            <View style={[styles.modelCells, tableStacked ? styles.modelCellsStacked : null]}>
                {legs.map(({ key, column, leg, group, provider }) => (
                    <View key={key} style={tableStacked ? styles.modelCellStacked : styles.modelCell}>
                        {tableStacked ? <PoolProviderLabel group={group} provider={provider} /> : null}
                        <PoolModelCell testID={`multi-provider-pool:cell:${row}:${column}`} facts={facts} group={leg.group}
                            model={models[column] ?? null} address={cellAddress(row, column)} disabled={busy} onChoose={updateModel} />
                    </View>
                ))}
            </View>
            <View style={styles.modelEnd}>{end}</View>
        </View>
    );
    return <ItemList testID="multi-provider-pools" pageColumn="wide" keyboardShouldPersistTaps="handled">
        <SettingsPageHeader
            title={draft.label.trim() || t('multiProviderPools.create')}
            alwaysShowTitle
            leading={<PageHeaderMarkIcon name="stack" />}
            titleEditor={{
                testID: 'multi-provider-pool:name', value: draft.label, placeholder: t('multiProviderPools.name'),
                accessibilityLabel: t('multiProviderPools.name'), editable: !busy,
                onChangeText: label => setEdited({ ...draft, label }),
            }}
            description={t('multiProviderPools.description')}
            // A saved pool is quiet until it is changed; a new one always offers its way out.
            cancelAction={dirty || !selected ? {
                testID: 'multi-provider-pool:cancel', title: t('common.cancel'),
                onPress: () => { setEdited(null); if (!selected && !props.missing) props.openPool(null); },
            } : undefined}
            primaryAction={dirty || !selected ? {
                testID: 'multi-provider-pool:save', title: selected || props.missing ? t('common.save') : t('connectedServicesPool.create'), loading: busy,
                disabled: !props.ready || busy || !draft.label.trim() || draft.legs.length === 0,
                disabledReason: !props.ready ? t('common.loading') : undefined,
                onPress: () => fireAndForget(persist({ ...draft, label: draft.label.trim() }), { tag: 'multiProviderPool.save' }),
            } : undefined}
        />
        {props.registryReadFailure && <SurfaceStateCard
            testID="multi-provider-pool:registry-unavailable"
            size="line"
            kind="warning"
            title={t('connectedServicesSettings.projectionErrorTitle')}
            reason={props.registryReadFailure.reason}
            action={{ label: t('common.retry'), onPress: props.registryReadFailure.retry }}
        />}
        <SettingAnchor setting={MULTI_PROVIDER_POOL_SETTINGS.settings.multiProviderPools}>
            {legs.length === 0 ? <ItemGroup>
                {addLeg(toggle => <SurfaceStateCard
                    testID="multi-provider-pool:no-legs"
                    kind="empty"
                    size="details"
                    icon={<Icon name="stack" size={28} color={theme.colors.text.secondary} />}
                    title={t('connectedServicesPool.multiEmptyTitle')}
                    reason={t('connectedServicesPool.multiEmptyReason')}
                    // With no account pool to add yet, the way forward is connecting the accounts a pool holds.
                    action={legItems.length > 0 ? { label: t('multiProviderPools.addLeg'), onPress: toggle, disabled: busy }
                        : { label: t('connectedServicesCollection.connectService'), onPress: () => props.openPool(null) }}
                />)}
            </ItemGroup> : <ItemGroup
                title={t('multiProviderPools.legs')}
                description={t('connectedServicesPool.multiOrderDescription')}
                action={legItems.length > 0 ? addLeg(toggle => <RoundButton testID="multi-provider-pool:add-leg" size="small" display="secondary"
                    title={t('multiProviderPools.addLeg')} leading={addGlyph} disabled={busy} onPress={toggle} />) : undefined}
            >
                {legs.flatMap(({ key, column, leg, group, provider, usage }) => [
                    <Item key={key} testID={`multi-provider-pool:leg:${column}`}
                        leftElement={<View style={styles.legLead}>
                            <Text style={styles.legNumber}>{column + 1}</Text>
                            <ConnectedServiceMark legacyServiceId={group?.legacyServiceId ?? null} service={leg.group.service} size="inline" />
                        </View>}
                        title={provider}
                        subtitle={[group?.title, usage ? joinHappierFacts(
                            t('connectedServicesSettings.accountCount', { count: usage.members.length }),
                            usage.freshness.isStale && usage.freshness.asOf !== null
                                ? t('settingsOverview.asOf', { time: formatAsOfTime(usage.freshness.asOf) })
                                : null,
                        ) : null].filter(Boolean).join(' · ') || undefined}
                        rightElement={<View style={styles.legEnd}>
                            {usage?.quotaReached ? <StatusPill testID={`multi-provider-pool:leg:${column}:quota-reached`} variant="warning"
                                hideDot label={t('multiProviderPools.quotaReached')} /> : null}
                            <ItemRowActions title={provider} overflowOnly compactActionIds={[]}
                                overflowTriggerTestID={`multi-provider-pool:leg:${column}:more`}
                                actions={[
                                    { id: 'up', title: t('multiProviderPools.moveUp'), icon: 'arrow-up', disabled: busy || column === 0, onPress: () => move(column, -1) },
                                    { id: 'down', title: t('multiProviderPools.moveDown'), icon: 'arrow-down', disabled: busy || column === legs.length - 1, onPress: () => move(column, 1) },
                                    { id: 'remove', title: t('common.remove'), icon: 'minus-circle', destructive: true, disabled: busy, onPress: () => updateLegs(draft.legs.filter((_, at) => at !== column)) },
                                ]} />
                        </View>}
                        rightElementOutsidePressable
                        showChevron={false}
                        accessoryLayout="inline" />,
                    // Who works first inside this provider, with what each has left.
                    ...(usage?.members ?? []).map(member => <PoolMemberRow key={`${key}:${member.accountId}`}
                        testID={`multi-provider-pool:leg:${column}:account:${member.accountId}`}
                        title={member.title} identityLabel={member.identityLabel} active={member.active} enabled={member.enabled}
                        note={null} usage={member.usage} onMakeActive={null} onEnabledChange={null} onOpen={null} actions={NO_MEMBER_ACTIONS}
                        // Not reorderable here: the empty lead keeps the accounts on their provider's text edge.
                        reorderHandle={<View style={styles.legLead} />} />),
                ])}
            </ItemGroup>}
        </SettingAnchor>
        {/* Models only stand in for each other between two providers. */}
        {legs.length > 1 ? <ItemGroup
            title={t('multiProviderPools.mapping')}
            description={t('connectedServicesPool.multiMappingDescription')}
            action={<RoundButton testID="multi-provider-pool:add-mapping" size="small" display="secondary"
                title={t('multiProviderPools.addMapping')} leading={addGlyph} disabled={busy}
                onPress={() => setEdited({ ...draft, models: [...draft.models, draft.legs.map(() => null)] })} />}
        >
            <SectionContentRow>
                <View testID="multi-provider-pool:models" onLayout={event => {
                    const { width } = event.nativeEvent.layout;
                    if (width > 0) setTableWidth(width - MODEL_ROW_END_WIDTH_PX);
                }} style={styles.table}>
                    {tableStacked ? null : <View style={styles.modelRow}>
                        <View style={styles.modelCells}>
                            {legs.map(({ key, group, provider }) => <View key={key} style={styles.modelCell}>
                                <PoolProviderLabel group={group} provider={provider} />
                            </View>)}
                        </View>
                        <View style={styles.modelEnd} />
                    </View>}
                    {draft.models.map((models, row) => <React.Fragment key={row}>
                        {modelRow(row, models, <IconButton testID={`multi-provider-pool:mapping:${row}:remove`} iconName="x" variant="plain"
                            accessibilityLabel={t('common.remove')} tooltip={t('common.remove')} disabled={busy}
                            onPress={() => setEdited({ ...draft, models: draft.models.filter((_, at) => at !== row) })} />)}
                    </React.Fragment>)}
                </View>
            </SectionContentRow>
            <SectionContentRow>
                <View style={styles.table}>
                    <View>
                        <Text style={styles.fallbackTitle}>{t('multiProviderPools.fallback')}</Text>
                        <Text style={styles.fallbackDescription}>{t('connectedServicesPool.multiFallbackDescription')}</Text>
                    </View>
                    {modelRow('fallback', draft.legs.map(leg => leg.fallback ?? null), null)}
                </View>
            </SectionContentRow>
        </ItemGroup> : null}
        {selected ? <ItemGroup>
            <SettingRow setting={MULTI_PROVIDER_POOL_SETTINGS.settings.defaultMultiProviderPool}
                testID="multi-provider-pool:default"
                subtitle={t('multiProviderPools.defaultDescription')}
                rightElement={<Switch testID="multi-provider-pool:default-switch" compact value={props.isDefault} disabled={!props.ready || busy}
                    accessibilityLabel={t('multiProviderPools.defaultTitle')}
                    onValueChange={next => fireAndForget(props.setSetting(MULTI_PROVIDER_POOL_SETTINGS.settings.defaultMultiProviderPool,
                        next ? selected.id : null, { confirmed: true }), { tag: 'multiProviderPool.default' })} />} />
        </ItemGroup> : null}
        {selected ? <PageLeaveActions actions={[{
            testID: 'multi-provider-pool:delete', label: t('common.delete'), display: 'destructive', icon: 'trash',
            disabled: busy || !props.ready,
            onPress: () => fireAndForget((async () => {
                if (await Modal.confirm(t('common.delete'), draft.label, { destructive: true })) await persist(null);
            })(), { tag: 'multiProviderPool.delete' }),
        }]} /> : null}
    </ItemList>;
}

/** A provider named over its column of models (or over its field once a narrow page stacks them). */
function PoolProviderLabel(props: Readonly<{ group: GroupChoice | undefined; provider: string }>) {
    return <View style={styles.providerLabel}>
        <ConnectedServiceMark legacyServiceId={props.group?.legacyServiceId ?? null} service={props.group?.group.service} size="inline" />
        <Text style={styles.providerName} numberOfLines={1}>{props.provider}</Text>
    </View>;
}

const styles = StyleSheet.create((theme) => ({
    /** Every row of the order starts its text on one edge: the number and mark, or the same space under them. */
    legLead: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s10, width: 44 },
    legNumber: { ...Typography.variant('meta', 'medium'), color: theme.colors.text.secondary, fontVariant: ['tabular-nums'], minWidth: 10, textAlign: 'center' },
    legEnd: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8 },
    table: { gap: theme.space.s10 },
    modelRow: { flexDirection: 'row', alignItems: 'center' },
    modelCells: { flex: 1, minWidth: 0, flexDirection: 'row', gap: theme.space.s12 },
    modelCellsStacked: { flexDirection: 'column', gap: theme.space.s8 },
    modelCell: { flex: 1, minWidth: 0 },
    modelCellStacked: { gap: theme.space.s4 },
    modelEnd: { width: MODEL_ROW_END_WIDTH_PX, alignItems: 'flex-end' },
    providerLabel: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s6, minWidth: 0 },
    providerName: { ...Typography.variant('meta', 'medium'), color: theme.colors.text.secondary, flexShrink: 1 },
    fallbackTitle: { ...Typography.variant('label'), color: theme.colors.text.primary },
    fallbackDescription: { ...Typography.variant('body'), color: theme.colors.text.secondary },
}));
