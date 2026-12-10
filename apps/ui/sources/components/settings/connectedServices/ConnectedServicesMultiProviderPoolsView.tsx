import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import type { MultiProviderPoolLegV1, MultiProviderPoolModelV1, MultiProviderPoolV1 } from '@happier-dev/protocol/connect/multiProviderPoolV1';
import type { QualifiedConnectedAccountGroupRef } from '@happier-dev/protocol/connect/qualifiedConnectedAccountProjectionsV4';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { PROVIDER_REASONING_EFFORT_OPTION_ID } from '@happier-dev/protocol/providers/catalog/reasoningEffort';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { buildAcpConfigOptionOverridesV1 } from '@happier-dev/protocol/sessions/metadata/overrides';
import type { WorkflowStepExecutionSelection } from '@happier-dev/protocol/workflows/workflowV1';

import { normalizeAgentCatalogId } from '@/agents/backendCatalog/agentCatalogProjection';
import { useLocalSearchParams, useRouter } from '@/components/appShell/workspace/destinationRoute';
import { SessionAuthoringControls } from '@/components/sessions/authoring/controls/SessionAuthoringControls';
import { useSessionAuthoringControlFacts } from '@/components/sessions/authoring/controls/useSessionAuthoringControlFacts';
import { buildSessionModelSelectionForAgentTarget } from '@/components/sessions/authoring/sessionModelSelectionValue';
import { SettingRow, SettingSection } from '@/components/settings/shell/SettingRow';
import { SettingsPageHeader } from '@/components/settings/shell/SettingsPageHeader';
import { useSettingActionFeedback } from '@/components/settings/shell/useSettingActionFeedback';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { ValueFieldSelect } from '@/components/ui/forms/ValueFieldSelect';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { PageLeaveActions } from '@/components/ui/layout/PageLeaveActions';
import { VirtualizedList } from '@/components/ui/lists/virtualized/VirtualizedList';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { StatusPill } from '@/components/ui/status/StatusPill';
import { useConnectedServiceQuotaSnapshots } from '@/hooks/server/connectedServices/useConnectedServiceQuotaSnapshots';
import { selectConnectedMetadataLabels, useConnectedMetadataCatalog } from '@/hooks/server/connectedServices/useConnectedMetadataCatalog';
import { useConnectedAccountIdentityPrivacy } from '@/hooks/ui/useConnectedAccountIdentityPrivacy';
import { Modal } from '@/modal';
import { randomUUID } from '@/platform/randomUUID';
import { buildNewConnectedAccountPoolRoute } from '@/sync/domains/connectedServices/connectedAccountSettingsRoute';
import { getStorage } from '@/sync/domains/state/storageStore';
import { retainDeep } from '@/sync/domains/state/structuralSharing';
import { useActiveServerAccountScope } from '@/sync/store/hooks';
import { useSettingsValues } from '@/sync/store/settingsReadHooks';
import { t } from '@/text';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { buildMultiProviderPoolSettingsRoute } from './collection/connectedServicesCollectionRoutes';
import { selectNewPoolServices } from './collection/NewPoolMenu';
import { useConnectedServicesIndex } from './model/useConnectedServicesIndex';
import { formatMultiProviderPoolModelLabel, projectMultiProviderPoolLegUsage, replaceMultiProviderPoolLegs, type MultiProviderPoolLegUsage } from './multiProviderPoolEditorModel';
import { PoolMemberRow } from './pools/PoolMemberRow';
import type { PoolMemberQuota } from './pools/QualifiedPoolDetailView';
import { presentConnectedServicesIndexAccount } from './model/presentConnectedServicesIndexAccount';
import type { ConnectedServicesIndexSheet } from './model/buildConnectedServicesIndexModel';
import { MULTI_PROVIDER_POOL_SETTINGS } from './multiProviderPoolSettings';

const SETTINGS_KEYS = ['multiProviderPoolsV1', 'defaultMultiProviderPoolIdV1'] as const;
const ENGINE_FIELDS = ['agentTarget'] as const;
const NONE = 'none:';
const LIST_STYLE = { flex: 1 } as const;
const NO_LEG_USAGE: Readonly<Record<string, MultiProviderPoolLegUsage>> = Object.freeze({});
const NO_MEMBER_ACTIONS: readonly never[] = Object.freeze([]);
const editorRowKey = (row: EditorRow) => row.key;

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
                        quota: quotaByAccount.get(JSON.stringify([buildQualifiedPluginContributionKey(pool.ref.service), member.connectedAccountId])),
                    }];
                }),
            });
        }
        retained.current = retainDeep(retained.current, byGroup);
        return retained.current;
    }, [labelsByKey, legPools, present, quotas.errorsByKey, quotas.loadingByKey, quotas.profiles, quotas.snapshotsByKey]);
}

/** A chosen model through the pool's one label owner, by the Agent the cell's target names. */
function describePoolModel(model: MultiProviderPoolModelV1): string {
    return formatMultiProviderPoolModelLabel(normalizeAgentCatalogId(buildBackendTargetKeyV2(model.agentTarget)), model.modelId, model.effort?.valueId);
}

type GroupChoice = Readonly<{ id: string; title: string; subtitle: string; group: QualifiedConnectedAccountGroupRef }>;
type Cell = Readonly<{ column: number; row: number | 'fallback' }>;
type EditorRow =
    | Readonly<{ kind: 'leg'; key: string; column: number }>
    | Readonly<{ kind: 'mapping'; key: string; row: number }>;

function groupKey(group: QualifiedConnectedAccountGroupRef): string {
    return JSON.stringify([buildQualifiedPluginContributionKey(group.service), group.groupId]);
}

function poolOptionId(id: string): string {
    return `pool:${id}`;
}

/** One mounted engine picker serves the selected mapping cell or leg fallback. */
function PoolModelPicker(props: Readonly<{
    testID: string;
    serverId: string | null;
    machineId: string | null;
    leg: MultiProviderPoolLegV1;
    model: MultiProviderPoolModelV1 | null;
    onChoose(model: MultiProviderPoolModelV1): void;
}>) {
    const facts = useSessionAuthoringControlFacts({ serverId: props.serverId, machineId: props.machineId, profilesDemanded: false });
    const serviceKey = buildQualifiedPluginContributionKey(props.leg.group.service);
    const legFacts = React.useMemo(() => {
        const matchesLeg = (target: NonNullable<typeof facts.agentTargets>[number]) =>
            target.connectedAccounts?.some(account => buildQualifiedPluginContributionKey(account.service) === serviceKey) === true;
        return {
            ...facts,
            agentTargets: facts.agentTargets?.filter(matchesLeg),
            retainedAgentTargets: facts.retainedAgentTargets?.filter(matchesLeg),
        };
    }, [facts, serviceKey]);
    const { model, leg: { group: { groupId } } } = props;
    const values = React.useMemo<WorkflowStepExecutionSelection>(() => ({
        agentTarget: model?.agentTarget,
        modelSelection: model ? buildSessionModelSelectionForAgentTarget({ agentTarget: model.agentTarget, modelId: model.modelId, updatedAt: 0 }) ?? undefined : undefined,
        sessionConfigOptionOverrides: model?.effort ? buildAcpConfigOptionOverridesV1({
            updatedAt: 0, overrides: { [model.effort.optionId]: { value: model.effort.valueId, updatedAt: 0 } },
        }) : undefined,
        connectedServices: { v: 2, bindingsByServiceId: {
            [serviceKey]: { source: 'connected', selection: 'group', groupId },
        } },
    }), [model, serviceKey, groupId]);
    return <SessionAuthoringControls
        testIDPrefix={props.testID}
        presentation="fields"
        fields={ENGINE_FIELDS}
        facts={legFacts}
        values={values}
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
            props.onChoose({ agentTarget, modelId, ...(effort ? { effort } : {}) });
        }}
    />;
}

/** Functional pool editor. IDs on leg actions, mapping cells and Save are shared with viewport QA. */
export function ConnectedServicesMultiProviderPoolsView() {
    const router = useRouter();
    const params = useLocalSearchParams<{ poolId?: string | string[] }>();
    const routePoolId = Array.isArray(params.poolId) ? params.poolId[0] : params.poolId;
    const scope = useActiveServerAccountScope();
    const index = useConnectedServicesIndex({ agents: 'load' });
    const { multiProviderPoolsV1: pools, defaultMultiProviderPoolIdV1: defaultId } = useSettingsValues(SETTINGS_KEYS);
    const { ready, setSetting } = useSettingActionFeedback();
    const groups = React.useMemo(() => index.indexModel.sheets.flatMap(sheet => sheet.pools.map(pool => ({
        id: groupKey(pool.ref), title: pool.displayName ?? pool.ref.groupId, subtitle: sheet.label, group: pool.ref,
    }))) satisfies GroupChoice[], [index.indexModel.sheets]);
    const scopeKey = JSON.stringify([scope?.serverId, scope?.accountId]);
    const selected = routePoolId ? pools.find(pool => pool.id === routePoolId) : undefined;
    const catalogMachine = index.targetSelection.selectedTargetServerMatchesActiveAccount && index.targetSelection.canExecute
        ? index.targetSelection.selectedTarget : null;
    return <LivePoolEditor
        key={`${scopeKey}:${routePoolId ?? ''}`}
        missing={Boolean(routePoolId && !selected)}
        selected={selected}
        groups={groups}
        sheets={index.indexModel.sheets}
        newGroupServices={selectNewPoolServices(index.indexModel)}
        machineId={catalogMachine?.machineId ?? index.appShellProjection.machineId ?? null}
        serverId={scope?.serverId ?? null}
        pools={pools}
        defaultId={defaultId}
        ready={ready}
        registryReadFailure={index.registryReadFailure}
        setSetting={setSetting}
        openPool={id => router.push(buildMultiProviderPoolSettingsRoute(id) as never)}
        createGroup={service => router.push(buildNewConnectedAccountPoolRoute(service))}
    />;
}

type PoolEditorProps = Readonly<{
    selected?: MultiProviderPoolV1;
    missing: boolean;
    groups: readonly GroupChoice[];
    /** Each account pool's members with their held limits, keyed like a leg; absent while nothing is known. */
    legUsageByGroupKey?: Readonly<Record<string, MultiProviderPoolLegUsage>>;
    newGroupServices: ReturnType<typeof selectNewPoolServices>;
    machineId: string | null;
    serverId: string | null;
    pools: readonly MultiProviderPoolV1[];
    defaultId: string | null;
    ready: boolean;
    registryReadFailure: ReturnType<typeof useConnectedServicesIndex>['registryReadFailure'];
    setSetting: ReturnType<typeof useSettingActionFeedback>['setSetting'];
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
    const legUsageByGroupKey = useMultiProviderPoolLegUsage(sheets, state.draft?.legs);
    return <PoolEditorBody {...props} {...state} legUsageByGroupKey={legUsageByGroupKey} />;
}

function usePoolEditorDraft(selected?: MultiProviderPoolV1) {
    const [edited, setEdited] = React.useState<MultiProviderPoolV1 | null>(null);
    return { draft: edited ?? selected ?? null, setEdited };
}

function PoolEditorBody({ draft, setEdited, ...props }: PoolEditorProps & ReturnType<typeof usePoolEditorDraft>) {
    const [cell, setCell] = React.useState<Cell | null>(null);
    const [busy, setBusy] = React.useState(false);
    const currentLegGroups = React.useMemo(() => new Set(draft?.legs.map(leg => groupKey(leg.group))), [draft?.legs]);
    const groupsByKey = React.useMemo(() => new Map(props.groups.map(group => [group.id, group])), [props.groups]);
    const poolItems = React.useMemo(() => props.pools.map(pool => ({ id: poolOptionId(pool.id), title: pool.label })), [props.pools]);
    const rows = React.useMemo((): EditorRow[] => draft ? [
        ...draft.legs.map((leg, column): EditorRow => ({ kind: 'leg', key: groupKey(leg.group), column })),
        // One sheet per mapping row: the models that stand in for each other across the providers, side by side.
        ...draft.models.map((_, row): EditorRow => ({ kind: 'mapping', key: `mapping:${row}`, row })),
    ] : [], [draft?.legs, draft?.models.length]);
    const updateLegs = (legs: MultiProviderPoolLegV1[]) => {
        if (!draft) return;
        setCell(null);
        setEdited(replaceMultiProviderPoolLegs(draft, legs));
    };
    const updateModel = (address: Cell, model: MultiProviderPoolModelV1 | null) => {
        if (!draft) return;
        const { row, column } = address;
        setEdited(row === 'fallback' ? {
            ...draft, legs: draft.legs.map(({ group, fallback }, index) => index === column
                ? { group, ...(model ? { fallback: model } : {}) }
                : { group, ...(fallback ? { fallback } : {}) }),
        } : {
            ...draft, models: draft.models.map((values, index) => index === row
                ? values.map((value, legIndex) => legIndex === column ? model : value) : values),
        });
    };
    const move = (column: number, direction: -1 | 1) => {
        if (!draft) return;
        const legs = [...draft.legs];
        const [leg] = legs.splice(column, 1);
        legs.splice(column + direction, 0, leg);
        updateLegs(legs);
    };
    const removeMapping = (row: number) => {
        if (!draft) return;
        setCell(null);
        setEdited({ ...draft, models: draft.models.filter((_, index) => index !== row) });
    };
    const persist = async (value: MultiProviderPoolV1 | null) => {
        if (!draft || busy) return;
        setBusy(true);
        try {
            const { settings, settingsVersion } = getStorage().getState();
            const previous = settings.multiProviderPoolsV1;
            const next = value === null
                ? previous.filter(pool => pool.id !== draft.id)
                : previous.some(pool => pool.id === value.id)
                    ? previous.map(pool => pool.id === value.id ? value : pool)
                    : [...previous, value];
            if (await props.setSetting(MULTI_PROVIDER_POOL_SETTINGS.settings.multiProviderPools, next, {
                confirmed: true, expectedSettingsVersion: settingsVersion ?? undefined,
            })) {
                setEdited(null);
                setCell(null);
                if (props.selected?.id !== value?.id) props.openPool(value?.id ?? null);
            }
        } finally {
            setBusy(false);
        }
    };
    const updateLegsStable = useEventCallback(updateLegs);
    const updateModelStable = useEventCallback(updateModel);
    const moveStable = useEventCallback(move);
    const removeMappingStable = useEventCallback(removeMapping);
    const persistStable = useEventCallback(persist);
    const renderCell = React.useCallback((address: Cell, group: string, model: MultiProviderPoolModelV1 | null) => {
        const testID = `multi-provider-pool:cell:${address.row}:${address.column}`;
        const selecting = cell?.column === address.column && cell.row === address.row;
        const leg = draft?.legs[address.column];
        return <>
            <Item testID={testID} title={group}
                subtitle={model ? describePoolModel(model) : t('multiProviderPools.chooseModel')}
                onPress={() => setCell(selecting ? null : address)} disabled={busy} />
            {selecting && leg && <View>
                <PoolModelPicker testID={testID} serverId={props.serverId} machineId={props.machineId} leg={leg} model={model}
                    onChoose={next => { updateModelStable(address, next); setCell(null); }} />
                {model && <Item testID={`${testID}:clear`} title={t('multiProviderPools.none')}
                    onPress={() => { updateModelStable(address, null); setCell(null); }} />}
            </View>}
        </>;
    }, [busy, cell?.column, cell?.row, draft?.legs, props.machineId, props.serverId, updateModelStable]);
    const listHeader = React.useMemo(() => (<>
        <SettingsPageHeader title={t('multiProviderPools.title')} description={t('multiProviderPools.description')}
            actions={draft ? <View style={styles.headerActions}>
                <RoundButton testID="multi-provider-pool:cancel" size="small" display="inverted" title={t('common.cancel')} disabled={busy}
                    onPress={() => { setEdited(null); setCell(null); if (props.selected) props.openPool(null); }} />
                <RoundButton testID="multi-provider-pool:save" size="small" title={t('common.save')} loading={busy}
                    disabled={!props.ready || busy || !draft.label.trim() || draft.legs.length === 0}
                    onPress={() => fireAndForget(persistStable({ ...draft, label: draft.label.trim() }), { tag: 'multiProviderPool.save' })} />
            </View> : undefined} />
        {props.registryReadFailure && <SurfaceStateCard
            testID="multi-provider-pool:registry-unavailable"
            size="line"
            kind="warning"
            title={t('connectedServicesSettings.projectionErrorTitle')}
            reason={props.registryReadFailure.reason}
            action={{ label: t('common.retry'), onPress: props.registryReadFailure.retry }}
        />}
        <SettingSection section={MULTI_PROVIDER_POOL_SETTINGS.sectionRefs.pools}>
            <ItemGroup>
                <SettingRow setting={MULTI_PROVIDER_POOL_SETTINGS.settings.defaultMultiProviderPool}
                    testID="multi-provider-pool:default"
                    // A field select sits beside its label while there is room and moves beneath it on a phone.
                    accessoryLayout="adaptive"
                    subtitle={t('multiProviderPools.defaultDescription')}
                    rightElement={<ValueFieldSelect testID="multi-provider-pool:default-picker" label={t('multiProviderPools.defaultTitle')}
                        items={[{ id: NONE, title: t('multiProviderPools.none') }, ...poolItems]}
                        selectedId={props.defaultId ? poolOptionId(props.defaultId) : NONE} disabled={!props.ready || busy}
                        onSelect={id => fireAndForget(props.setSetting(MULTI_PROVIDER_POOL_SETTINGS.settings.defaultMultiProviderPool,
                            id === NONE ? null : props.pools.find(pool => poolOptionId(pool.id) === id)?.id ?? null,
                            { confirmed: true }), { tag: 'multiProviderPool.default' })} />} />
                <SettingRow setting={MULTI_PROVIDER_POOL_SETTINGS.settings.multiProviderPools}
                    testID="multi-provider-pool:select"
                    accessoryLayout="adaptive"
                    // The page header already says what pools do; this row says what choosing one here does.
                    subtitle={props.missing && !draft ? t('multiProviderPools.missingPool') : t('multiProviderPools.choosePoolDescription')}
                    subtitleLines={0}
                    rightElement={<ValueFieldSelect testID="multi-provider-pool:picker" label={t('multiProviderPools.choosePool')}
                        items={poolItems} selectedId={props.selected ? poolOptionId(props.selected.id) : null}
                        placeholder={t('multiProviderPools.choosePool')} searchPlaceholder={t('common.search')}
                        onSelect={id => {
                            const pool = props.pools.find(entry => poolOptionId(entry.id) === id);
                            if (pool) { setEdited(null); setCell(null); props.openPool(pool.id); }
                        }} />} />
                <Item testID="multi-provider-pool:create" title={t('multiProviderPools.create')} disabled={busy}
                    onPress={() => { setCell(null); setEdited({ id: randomUUID(), label: '', legs: [], models: [] }); }} />
            </ItemGroup>
        </SettingSection>
        {draft && <ItemGroup title={t('multiProviderPools.legs')}>
            <Item title={t('multiProviderPools.name')} accessoryLayout="adaptive"
                rightElement={<FieldTextInput testID="multi-provider-pool:name" value={draft.label}
                    accessibilityLabel={t('multiProviderPools.name')} editable={!busy}
                    onChangeText={label => setEdited({ ...draft, label })} />} />
            <Item title={t('multiProviderPools.addLeg')} accessoryLayout="adaptive"
                rightElement={<ValueFieldSelect testID="multi-provider-pool:add-leg" label={t('multiProviderPools.addLeg')}
                    items={props.groups.filter(group => !currentLegGroups.has(group.id))} selectedId={null} disabled={busy}
                    placeholder={t('multiProviderPools.addLeg')} searchPlaceholder={t('common.search')}
                    onSelect={id => {
                        const entry = groupsByKey.get(id);
                        if (entry) updateLegsStable([...draft.legs, { group: entry.group }]);
                    }} />} />
            {props.newGroupServices.length > 0 && <Item title={t('connectedServicesCollection.newPool')} accessoryLayout="adaptive"
                rightElement={<ValueFieldSelect testID="multi-provider-pool:create-leg-group" label={t('connectedServicesCollection.newPool')}
                    items={props.newGroupServices.map(sheet => ({ id: sheet.serviceKey, title: sheet.label }))} selectedId={null}
                    placeholder={t('connectedServicesCollection.newPool')} disabled={busy}
                    onSelect={id => {
                        const sheet = props.newGroupServices.find(entry => entry.serviceKey === id);
                        if (sheet) props.createGroup(sheet.service);
                    }} />} />}
        </ItemGroup>}
    </>), [busy, currentLegGroups, draft, groupsByKey, persistStable, poolItems, props.createGroup, props.defaultId, props.groups, props.missing, props.newGroupServices, props.openPool, props.pools, props.ready, props.registryReadFailure, props.selected, props.setSetting, updateLegsStable]);
    const renderItem = React.useCallback(({ item }: Readonly<{ item: EditorRow }>) => {
        if (!draft) return null;
        const labelOf = (column: number) => {
            const group = groupsByKey.get(groupKey(draft.legs[column].group));
            return group ? `${group.subtitle} · ${group.title}` : t('multiProviderPools.missingGroup');
        };
        if (item.kind === 'leg') {
            const last = draft.legs.length - 1;
            const usage = props.legUsageByGroupKey?.[item.key];
            // Priority leads the provider's name; reorder and remove stay one press away at the header's end.
            return <ItemGroup title={`${item.column + 1} · ${labelOf(item.column)}`} testID={`multi-provider-pool:leg:${item.column}`}
                action={<View style={styles.legActions}>
                    {usage?.quotaReached ? <StatusPill testID={`multi-provider-pool:leg:${item.column}:quota-reached`} variant="warning"
                        hideDot label={t('multiProviderPools.quotaReached')} /> : null}
                    <IconButton testID={`multi-provider-pool:leg:${item.column}:up`} iconName="arrow-up" variant="plain"
                        accessibilityLabel={t('multiProviderPools.moveUp')} tooltip={t('multiProviderPools.moveUp')}
                        disabled={busy || item.column === 0} onPress={() => moveStable(item.column, -1)} />
                    <IconButton testID={`multi-provider-pool:leg:${item.column}:down`} iconName="arrow-down" variant="plain"
                        accessibilityLabel={t('multiProviderPools.moveDown')} tooltip={t('multiProviderPools.moveDown')}
                        disabled={busy || item.column === last} onPress={() => moveStable(item.column, 1)} />
                    <IconButton testID={`multi-provider-pool:leg:${item.column}:remove`} iconName="x" variant="plain"
                        accessibilityLabel={t('common.remove')} tooltip={t('common.remove')} disabled={busy}
                        onPress={() => updateLegsStable(draft.legs.filter((_, column) => item.column !== column))} />
                </View>}>
                {/* Who works first inside this provider, with what each has left (lab multipool account rows). */}
                {usage?.members.map(member => <PoolMemberRow key={member.accountId}
                    testID={`multi-provider-pool:leg:${item.column}:account:${member.accountId}`}
                    title={member.title} identityLabel={member.identityLabel} active={member.active} enabled={member.enabled}
                    note={null} usage={member.usage} onMakeActive={null} onEnabledChange={null} onOpen={null} actions={NO_MEMBER_ACTIONS} />)}
                {renderCell({ row: 'fallback', column: item.column }, t('multiProviderPools.fallback'), draft.legs[item.column].fallback ?? null)}
            </ItemGroup>;
        }
        return <ItemGroup title={item.row === 0 ? t('multiProviderPools.mapping') : undefined}>
            {draft.legs.map((_, column) => <React.Fragment key={column}>
                {renderCell({ row: item.row, column }, labelOf(column), draft.models[item.row][column] ?? null)}
            </React.Fragment>)}
            <Item testID={`multi-provider-pool:mapping:${item.row}:remove`} title={t('common.remove')} disabled={busy}
                destructive showChevron={false} onPress={() => removeMappingStable(item.row)} />
        </ItemGroup>;
    }, [busy, draft, groupsByKey, moveStable, props.legUsageByGroupKey, removeMappingStable, renderCell, updateLegsStable]);
    const listFooter = React.useMemo(() => (draft ? <>
        <ItemGroup>
            <Item testID="multi-provider-pool:add-mapping" title={t('multiProviderPools.addMapping')} disabled={busy || draft.legs.length === 0}
                onPress={() => setEdited({ ...draft, models: [...draft.models, draft.legs.map(() => null)] })} />
        </ItemGroup>
        {props.selected && props.selected.id === draft.id ? <PageLeaveActions actions={[{
            testID: 'multi-provider-pool:delete', label: t('common.delete'), display: 'destructive', icon: 'trash',
            disabled: busy || !props.ready,
            onPress: () => fireAndForget((async () => {
                if (await Modal.confirm(t('common.delete'), draft.label, { destructive: true })) await persistStable(null);
            })(), { tag: 'multiProviderPool.delete' }),
        }]} /> : null}
    </> : null), [busy, draft, persistStable, props.ready, props.selected]);
    return <VirtualizedList
        testID="multi-provider-pools"
        data={rows}
        extraData={props.legUsageByGroupKey}
        keyExtractor={editorRowKey}
        style={LIST_STYLE}
        keyboardShouldPersistTaps="handled"
        ListHeaderComponent={listHeader}
        renderItem={renderItem}
        ListFooterComponent={listFooter}
    />;
}

const styles = StyleSheet.create((theme) => ({
    headerActions: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8 },
    legActions: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s2 },
}));
