import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { pluginJsonValuesEqual } from '@happier-dev/protocol/plugins/contributions/jsonSchemaValues';
import type { ActionSessionAddressV1 } from '@happier-dev/protocol/actions/sessionTargetV1';
import { resolveRoleDefinitionV1, resolveRoleSelectionV1 } from '@happier-dev/protocol/prompts/roles/resolveRoleSelectionV1';
import type { RoleOverrideV1 } from '@happier-dev/protocol/prompts/roles/rolesV1';
import { resolveRoleRunsAsKindV1, sessionSelectionToRoleEngineV1 } from '@happier-dev/protocol/prompts/roles/roleArtifactV1';
import { describeRoleRunsAs } from '@/components/roles/catalog/rolePresentation';
import type { WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';
import type { WorkflowMaterializedLeafV1 } from '@happier-dev/protocol/workflows/workflowDefinitionV1';
import { walkWorkflowBlocks, workflowDefinitionInvocationBlocksV1 } from '@happier-dev/protocol/workflows/workflowV1';
import { readWorkflowEngineChoiceV1 } from '@happier-dev/protocol/workflows/workflowStepSelectionV1';
import type { ExperimentWay } from '@/components/experiments/experimentStartDraft';
import { useRoleCatalog } from '@/components/roles/catalog/useRoleCatalog';
import { roleDisplayName } from '@/sync/domains/roles/roleCatalog';
import { useRoleEngineDefaults, useRoleEngineCatalog, useRoleEnginePresentation } from '@/components/roles/catalog/useRoleEnginePresentation';
import { RoleEngineField } from '@/components/roles/engine/RoleEngineField';
import { FieldItem } from '@/components/ui/forms/FieldItem';
import { SegmentedChoiceItem } from '@/components/ui/lists/SegmentedChoiceItem';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Text } from '@/components/ui/text/Text';
import type { Session } from '@/sync/domains/state/storageTypes';
import { useSessionSelector } from '@/sync/store/hooks';
import { resolveSessionActionDefaultBackend, resolveSessionActionDefaultTargetKey } from '@/sync/domains/session/resolveSessionActionDefaultBackend';
import { t } from '@/text';

/** Text paints no colour of its own; role facts read in primary ink in both themes. */
const styles = StyleSheet.create((theme) => ({
    primary: { color: theme.colors.text.primary },
    fields: { gap: theme.space.s16 },
}));

export type WorkflowRoleDefinition = Pick<WorkflowDefinitionV1, 'purpose' | 'blocks' | 'defaults' | 'roles' | 'onRunFailure' | 'alwaysAtEnd'>;

export function workflowUsedRoleIds(definition: WorkflowRoleDefinition): readonly string[] {
    return [...new Set(workflowStepRoleIds(definition))];
}

/** The Role of each step that runs as one, a Role once per step. */
export function workflowStepRoleIds(definition: WorkflowRoleDefinition): readonly string[] {
    return walkWorkflowBlocks(workflowDefinitionInvocationBlocksV1(definition)).flatMap((block) => {
        if (block.kind !== 'step') return [];
        const engine = readWorkflowEngineChoiceV1(definition.defaults, block.execution);
        return engine && 'roleId' in engine ? [engine.roleId] : [];
    });
}

function readOriginAgentTargetKey(session: Session | null): string | null {
    return resolveSessionActionDefaultTargetKey(resolveSessionActionDefaultBackend({ session }));
}

/** The same resolved choice drives both the Roles control and a fresh Run request. */
export function useWorkflowRunRoleSelections(
    definition: WorkflowRoleDefinition | undefined,
    roleIds: readonly string[],
    overrides: readonly RoleOverrideV1[],
    options: Readonly<{
        enabled: boolean;
        start?: Readonly<{ serverId?: string | null; machineId: string | null | undefined; originSession?: ActionSessionAddressV1 }>;
    }>,
) {
    const { enabled, start } = options;
    const originSession = start?.originSession;
    const catalog = useRoleCatalog(start?.serverId ?? undefined, undefined, enabled);
    const resolved = React.useMemo(() => {
        if (!enabled || catalog.status !== 'ready') return [];
        return roleIds.map(roleId => {
            const entry = catalog.entries.find(candidate => candidate.roleId === roleId);
            const layers = { roleId, settingsRoles: entry ? { [roleId]: entry.role } : {},
                settingsOverrides: entry?.override ? { [roleId]: entry.override } : {}, workflowRoles: definition?.roles };
            const original = resolveRoleSelectionV1(layers);
            const current = resolveRoleSelectionV1({ ...layers, runOverrides: overrides });
            return { roleId, original, current, layers };
        });
    }, [catalog.entries, catalog.status, definition?.roles, enabled, overrides, roleIds]);
    // The host opens an authored Preset per step. A role-wide ambient default must not mask that choice.
    const hasStart = start !== undefined;
    const rolesWithProfiles = React.useMemo(() => {
        const roles = new Set<string>();
        if (definition && hasStart) {
            for (const block of walkWorkflowBlocks(workflowDefinitionInvocationBlocksV1(definition))) {
                if (block.kind !== 'step') continue;
                const profileId = block.execution?.profileId === undefined ? definition.defaults.profileId : block.execution.profileId;
                if (!profileId) continue;
                const engine = readWorkflowEngineChoiceV1(definition.defaults, block.execution);
                if (engine && 'roleId' in engine) roles.add(engine.roleId);
            }
        }
        return roles;
    }, [definition, hasStart]);
    const needsDefault = hasStart && resolved.some(({ roleId, original, current }) =>
        original.ok && current.ok && (!original.selection.engine || !current.selection.engine) && !rolesWithProfiles.has(roleId));
    const originTargetKey = useSessionSelector(originSession?.sessionId ?? '', originSession?.serverId, readOriginAgentTargetKey);
    const needsSessionDefault = needsDefault && !originSession;
    const engineCatalog = useRoleEngineCatalog(needsDefault ? start?.serverId : null);
    const { targetKey: sessionTargetKey, pending: sessionDefaultPending, availableAgentTargetKeys, readOnlyAgentTargetKeys } = useRoleEngineDefaults({
        ...engineCatalog, enabled: needsDefault, machineId: start?.machineId,
    });
    const targetKey = originSession ? originTargetKey : sessionTargetKey;
    const startPending = hasStart && enabled && (catalog.status === 'loading' || needsSessionDefault && sessionDefaultPending);
    return React.useMemo(() => {
        const selections = resolved.map(({ roleId, original, current, layers }) => {
            const defaultSelection = original.ok && targetKey && !rolesWithProfiles.has(roleId)
                ? resolveRoleDefinitionV1({ ...layers, defaultEngine: { agentTargetKey: targetKey },
                    availableAgentTargetKeys: originSession ? [...availableAgentTargetKeys, targetKey] : availableAgentTargetKeys,
                    readOnlyAgentTargetKeys })
                : null;
            const defaultEngine = defaultSelection?.ok ? defaultSelection.selection.engine : undefined;
            return { roleId, original, current, defaultEngine };
        });
        // The Session's host owns its inherited engine, model and connected account.
        if (originSession) return { catalog, selections, startPending, startOverrides: overrides };
        const submitted = selections.flatMap(({ roleId, current, defaultEngine }) =>
            defaultEngine && current.ok && current.selection.engine === undefined ? [{ roleId, engine: defaultEngine }] : []);
        if (submitted.length === 0) return { catalog, selections, startPending, startOverrides: overrides };
        const merged = new Map(overrides.map(override => [override.roleId, override] as const));
        for (const choice of submitted) merged.set(choice.roleId, { ...merged.get(choice.roleId), ...choice });
        return { catalog, selections, startPending, startOverrides: [...merged.values()] };
    }, [availableAgentTargetKeys, readOnlyAgentTargetKeys, catalog, originSession, overrides, resolved, rolesWithProfiles, startPending, targetKey]);
}

/**
 * Whether a Run changed a Role. A start names the Agent it showed for every Role that leaves its Agent open
 * (`startOverrides` above), so an Agent alone is a change only where the Workflow names one for that Role.
 */
export function workflowRunChangedRoles(overrides: readonly RoleOverrideV1[] | undefined, roles: WorkflowRoleDefinition['roles']): boolean {
    return (overrides ?? []).some(({ roleId, engine, ...others }) => {
        if (Object.values(others).some(value => value !== undefined)) return true;
        if (!engine) return false;
        return engine.modelId !== undefined || engine.effort !== undefined || engine.providerConnectionId !== undefined
            || roles?.some(role => role.roleId === roleId && role.engine !== undefined) === true;
    });
}

/** Who an experiment asks for: comparing measures versions that are there and builds none. */
export const experimentRolesFor = (way: ExperimentWay, roles: ReturnType<typeof useWorkflowRunRoleSelections>) => (way === 'compare'
    ? { ...roles, selections: roles.selections.filter(({ roleId }) => roleId !== 'builder') } : roles);

/** Mounted only while the chip is open. */
export function WorkflowRunRoles(props: Readonly<{
    roles: ReturnType<typeof useWorkflowRunRoleSelections>;
    overrides: readonly RoleOverrideV1[];
    onChange: (overrides: readonly RoleOverrideV1[]) => void;
    pending: boolean;
    prefix: string;
    showAccountDefault?: boolean;
    /** Only who does it: a place that says itself how its steps run. */
    engineOnly?: boolean;
    serverId?: string | null;
    machineId?: string | null;
    directory?: string | null;
}>) {
    const { catalog, selections } = props.roles;
    const presentEngine = useRoleEnginePresentation(props.showAccountDefault ? undefined : (props.serverId ?? undefined),
        { namesDefault: props.showAccountDefault === true });
    if (catalog.status !== 'ready') return <View>
        <Text accessibilityRole={catalog.status === 'failed' ? 'alert' : undefined} style={styles.primary}>
            {catalog.status === 'failed' ? t('roles.settings.loadFailed') : t('common.loading')}
        </Text>
        {catalog.status === 'failed' ? <RoundButton size="small" title={t('common.retry')} onPress={catalog.refresh} /> : null}
    </View>;
    return <View style={props.engineOnly ? styles.fields : undefined}>{selections.map(({ roleId, original, current, defaultEngine }) => {
        if (!original.ok || !current.ok) return <Text key={roleId} accessibilityRole="alert" style={styles.primary}>{t('roles.settings.engineUnavailable')}</Text>;
        const override = props.overrides.find((value) => value.roleId === roleId);
        const selectedEngine = current.selection.engine ?? defaultEngine;
        const baselineEngine = original.selection.engine ?? defaultEngine;
        const engine = presentEngine(selectedEngine);
        const originalEngine = presentEngine(baselineEngine);
        const change = (patch: Partial<Omit<RoleOverrideV1, 'roleId'>>) => props.onChange([
            ...props.overrides.filter((value) => value.roleId !== roleId), { ...override, roleId, ...patch },
        ]);
        return <View key={roleId}>
            <FieldItem label={roleDisplayName(current.selection)} supportingText={props.engineOnly ? undefined : t('workflows.start.rolesUnchanged')}>
                {!props.engineOnly && !pluginJsonValuesEqual(baselineEngine ?? null, selectedEngine ?? null)
                    ? <Text style={styles.primary}>{`${originalEngine.label ?? t('roles.rail.defaultEngine')} → ${engine.label ?? t('roles.rail.defaultEngine')}`}</Text> : null}
                <RoleEngineField engine={selectedEngine} label={engine.label} leading={engine.icon}
                    serverId={props.serverId} machineId={props.machineId} directory={props.directory}
                    disabled={props.pending} onChange={(value) => change({ engine: value })} testID={`${props.prefix}-role-${roleId}-engine`} />
            </FieldItem>
            {props.engineOnly ? null : <SegmentedChoiceItem title={t('workflows.page.sections.eachStepRunsIn')}
                value={current.selection.runsAs.kind} options={[
                    { id: 'session', label: describeRoleRunsAs('session') },
                    { id: 'background_run', label: describeRoleRunsAs('background_run') },
                ]} disabled={props.pending} testIDPrefix={`${props.prefix}-role-${roleId}-target`}
                onChange={(kind) => change({ runsAs: resolveRoleRunsAsKindV1(kind, current.selection.runsAs) })} />}
            {override && !props.engineOnly ? <RoundButton size="small" display="inverted" title={t('workflows.start.useYourRole')}
                disabled={props.pending} testID={`${props.prefix}-role-${roleId}-reset`}
                onPress={() => props.onChange(props.overrides.filter((value) => value.roleId !== roleId))} /> : null}
        </View>;
    })}</View>;
}

/** Repeat reads only frozen role facts, never today's mutable Settings or role catalog. */
export function WorkflowAcceptedRunRoles(props: Readonly<{ leaves: readonly WorkflowMaterializedLeafV1[] }>) {
    const presentEngine = useRoleEnginePresentation(undefined, { recorded: true });
    const roles = [...new Map(props.leaves.flatMap((leaf) => {
        if (!leaf.role) return [];
        // The step's own selection is what ran; a rerun with another Agent keeps the role as it was.
        const engine = sessionSelectionToRoleEngineV1({ ...leaf.selection, agentTarget: leaf.selection.agentTarget ?? undefined }) ?? leaf.role.engine;
        return [[JSON.stringify([leaf.sourceKey, leaf.role.roleId, engine]), { role: leaf.role, agent: presentEngine(engine).label }] as const];
    })).entries()];
    return <View>{roles.map(([key, { role, agent }]) => <FieldItem key={key} label={roleDisplayName(role)}>
        {agent ? <Text style={styles.primary}>{agent}</Text> : null}
        <Text style={styles.primary}>{describeRoleRunsAs(role.runsAs.kind)}</Text>
    </FieldItem>)}</View>;
}
