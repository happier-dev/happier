import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { pluginJsonValuesEqual } from '@happier-dev/protocol/plugins/contributions/jsonSchemaValues';
import { resolveRoleSelectionV1 } from '@happier-dev/protocol/prompts/roles/resolveRoleSelectionV1';
import type { RoleOverrideV1 } from '@happier-dev/protocol/prompts/roles/rolesV1';
import { resolveRoleRunsAsKindV1, sessionSelectionToRoleEngineV1 } from '@happier-dev/protocol/prompts/roles/roleArtifactV1';
import { describeRoleRunsAs } from '@/components/roles/catalog/rolePresentation';
import type { WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';
import type { WorkflowMaterializedLeafV1 } from '@happier-dev/protocol/workflows/workflowDefinitionV1';
import { walkWorkflowBlocks } from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';
import { readWorkflowEngineChoiceV1 } from '@happier-dev/protocol/workflows/workflowStepSelectionV1';
import { useRoleCatalog } from '@/components/roles/catalog/useRoleCatalog';
import { roleDisplayName } from '@/sync/domains/roles/roleCatalog';
import { useRoleEnginePresentation } from '@/components/roles/catalog/useRoleEnginePresentation';
import { RoleEngineField } from '@/components/roles/engine/RoleEngineField';
import { FieldItem } from '@/components/ui/forms/FieldItem';
import { SegmentedChoiceItem } from '@/components/ui/lists/SegmentedChoiceItem';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';

/** Text paints no colour of its own; role facts read in primary ink in both themes. */
const styles = StyleSheet.create((theme) => ({
    primary: { color: theme.colors.text.primary },
}));

type WorkflowRoleDefinition = Pick<WorkflowDefinitionV1, 'blocks' | 'defaults' | 'roles'>;

export function workflowUsedRoleIds(definition: WorkflowRoleDefinition): readonly string[] {
    return [...new Set(walkWorkflowBlocks(definition.blocks).flatMap((block) => {
        if (block.kind !== 'step') return [];
        const engine = readWorkflowEngineChoiceV1(definition.defaults, block.execution);
        return engine && 'roleId' in engine ? [engine.roleId] : [];
    }))];
}

/** Mounted only in the open chip. All editable effective fields come from ORC's resolver. */
export function WorkflowRunRoles(props: Readonly<{
    definition: WorkflowRoleDefinition;
    roleIds: readonly string[];
    overrides: readonly RoleOverrideV1[];
    onChange: (overrides: readonly RoleOverrideV1[]) => void;
    pending: boolean;
    prefix: string;
    serverId?: string | null;
    machineId?: string | null;
    directory?: string | null;
}>) {
    const catalog = useRoleCatalog();
    const presentEngine = useRoleEnginePresentation();
    if (catalog.status !== 'ready') return <View>
        <Text accessibilityRole={catalog.status === 'failed' ? 'alert' : undefined} style={styles.primary}>
            {catalog.status === 'failed' ? t('roles.settings.loadFailed') : t('common.loading')}
        </Text>
        {catalog.status === 'failed' ? <RoundButton size="small" title={t('common.retry')} onPress={catalog.refresh} /> : null}
    </View>;
    return <View>{props.roleIds.map((roleId) => {
        const entry = catalog.entries.find((candidate) => candidate.roleId === roleId);
        const layers = { roleId, settingsRoles: entry ? { [roleId]: entry.role } : {},
            settingsOverrides: entry?.override ? { [roleId]: entry.override } : {}, workflowRoles: props.definition.roles };
        const original = resolveRoleSelectionV1(layers);
        const current = resolveRoleSelectionV1({ ...layers, runOverrides: props.overrides });
        if (!original.ok || !current.ok) return <Text key={roleId} accessibilityRole="alert" style={styles.primary}>{t('roles.settings.engineUnavailable')}</Text>;
        const override = props.overrides.find((value) => value.roleId === roleId);
        const engine = presentEngine(current.selection.engine);
        const originalEngine = presentEngine(original.selection.engine);
        const change = (patch: Partial<Omit<RoleOverrideV1, 'roleId'>>) => props.onChange([
            ...props.overrides.filter((value) => value.roleId !== roleId), { ...override, roleId, ...patch },
        ]);
        return <View key={roleId}>
            <FieldItem label={roleDisplayName(current.selection)} supportingText={t('workflows.start.rolesUnchanged')}>
                {!pluginJsonValuesEqual(original.selection.engine ?? null, current.selection.engine ?? null)
                    ? <Text style={styles.primary}>{`${originalEngine.label ?? t('roles.rail.defaultEngine')} → ${engine.label ?? t('roles.rail.defaultEngine')}`}</Text> : null}
                <RoleEngineField engine={current.selection.engine} label={engine.label} leading={engine.icon}
                    serverId={props.serverId} machineId={props.machineId} directory={props.directory}
                    disabled={props.pending} onChange={(value) => change({ engine: value })} testID={`${props.prefix}-role-${roleId}-engine`} />
            </FieldItem>
            <SegmentedChoiceItem title={t('workflows.page.sections.eachStepRunsIn')}
                value={current.selection.runsAs.kind} options={[
                    { id: 'session', label: describeRoleRunsAs('session') },
                    { id: 'background_run', label: describeRoleRunsAs('background_run') },
                ]} disabled={props.pending} testIDPrefix={`${props.prefix}-role-${roleId}-target`}
                onChange={(kind) => change({ runsAs: resolveRoleRunsAsKindV1(kind, current.selection.runsAs) })} />
            {override ? <RoundButton size="small" display="inverted" title={t('workflows.start.useYourRole')}
                disabled={props.pending} testID={`${props.prefix}-role-${roleId}-reset`}
                onPress={() => props.onChange(props.overrides.filter((value) => value.roleId !== roleId))} /> : null}
        </View>;
    })}</View>;
}

/** Repeat reads only frozen role facts, never today's mutable Settings or role catalog. */
export function WorkflowAcceptedRunRoles(props: Readonly<{ leaves: readonly WorkflowMaterializedLeafV1[] }>) {
    const presentEngine = useRoleEnginePresentation(undefined, { namesDefault: false });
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
