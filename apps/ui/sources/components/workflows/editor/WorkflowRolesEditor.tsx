import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { resolveRoleSelectionV1 } from '@happier-dev/protocol/prompts/roles/resolveRoleSelectionV1';
import { readRoleInlineInstructionsV1, replaceRoleInlineInstructionsV1 } from '@happier-dev/protocol/prompts/roles/roleInstructionsV1';
import { resolveRoleRunsAsKindV1 } from '@happier-dev/protocol/prompts/roles/roleArtifactV1';
import { describeRoleRunsAs } from '@/components/roles/catalog/rolePresentation';
import type { RoleOverrideV1 } from '@happier-dev/protocol/prompts/roles/rolesV1';
import type { WorkflowDefinitionEditOpV1 } from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';
import { workflowStepRoleIds } from '../run/WorkflowRunRoles';
import { useRoleCatalog } from '@/components/roles/catalog/useRoleCatalog';
import { listRolesByOrigin } from '@/components/roles/catalog/roleOrigins';
import { findRoleDisplayName, resolveRoleDisplayName, roleDisplayName } from '@/sync/domains/roles/roleCatalog';
import { useRoleEnginePresentation } from '@/components/roles/catalog/useRoleEnginePresentation';
import { RoleEngineField } from '@/components/roles/engine/RoleEngineField';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { Item } from '@/components/ui/lists/Item';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';
import type { WorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';
import { renderWorkflowCardFieldRow } from './workflowCardFieldRow';
import { workflowEditorStyles } from './workflowEditorStyles';
import { WorkflowQuietAction } from './WorkflowStepInspector';

const RUNS_AS_KINDS = ['session', 'background_run'] as const;

const styles = StyleSheet.create((theme) => ({
    name: { ...Typography.variant('body', 'semiBold'), color: theme.colors.text.primary },
    quiet: { ...Typography.variant('meta'), color: theme.colors.text.tertiary, flexShrink: 0 },
}));

/** Definition-local role pins. No Settings write or per-run override is made here:
 * every edit is a draft change recorded by the editor's existing history owner. */
export function WorkflowRolesEditor(props: Readonly<{
    draft: WorkflowEditorDraft;
    onEdit: (ops: readonly WorkflowDefinitionEditOpV1[]) => void;
    prefix: string;
    editable?: boolean;
}>) {
    const { theme } = useUnistyles();
    const catalog = useRoleCatalog();
    const presentEngine = useRoleEnginePresentation();
    const [adding, setAdding] = React.useState(false);
    const roles = props.draft.roles ?? [];
    const editable = props.editable !== false;
    const stepRoleIds = workflowStepRoleIds(props.draft);
    const roleIds = [...new Set([
        ...roles.map((role) => role.roleId),
        ...stepRoleIds,
    ])];
    const addInline = () => {
        let ordinal = 1;
        while (roleIds.includes(`workflow_role_${ordinal}`) || catalog.entries.some((entry) => entry.roleId === `workflow_role_${ordinal}`)) ordinal += 1;
        props.onEdit([{ kind: 'upsert_role', role: { roleId: `workflow_role_${ordinal}`, name: t('roles.settings.newRoleName'),
            instructions: [], runsAs: { kind: 'session' } } }]);
    };
    return <View style={workflowEditorStyles.settingsCards}>
        {catalog.status === 'failed' ? <View>
            <Item mode="info" showChevron={false} title={t('roles.settings.loadFailed')} />
            <RoundButton size="small" title={t('common.retry')} onPress={catalog.refresh} />
        </View> : null}
        {roleIds.map((roleId) => {
            const pin = roles.find((role) => role.roleId === roleId);
            const entry = catalog.entries.find((candidate) => candidate.roleId === roleId);
            const layers = { roleId, settingsRoles: entry ? { [roleId]: entry.originalRole } : {}, workflowRoles: roles };
            const authored = resolveRoleSelectionV1(layers);
            const effective = entry?.override
                ? resolveRoleSelectionV1({ ...layers, settingsOverrides: { [roleId]: entry.override } })
                : authored;
            const change = (patch: Partial<Omit<RoleOverrideV1, 'roleId'>>) => {
                const next = { ...pin, roleId, ...patch };
                props.onEdit([{ kind: 'upsert_role', role: next }]);
            };
            const prefix = `${props.prefix}-role-${roleId}`;
            const inline = pin && 'name' in pin ? pin : null;
            const name = findRoleDisplayName(roleId, roles, entry);
            const remove = () => props.onEdit([{ kind: 'remove_role', roleId }]);
            const engine = effective.ok ? presentEngine(effective.selection.engine) : null;
            const displayName = effective.ok ? roleDisplayName(effective.selection) : null;
            const usedBy = stepRoleIds.filter((id) => id === roleId).length;
            return <View key={roleId} testID={prefix} style={workflowEditorStyles.settingsCard}>
                <View style={workflowEditorStyles.settingsCardLine}>
                    <Icon name="users" size={ICON_SIZE.xs} color={theme.colors.text.secondary} />
                    <View style={workflowEditorStyles.settingsCardField}>
                        {inline ? <FieldTextInput value={inline.name} strong accessibilityLabel={t('roles.settings.nameTitle')}
                            testID={`${prefix}-name`} editable={editable} onChangeText={(name) => { if (editable) props.onEdit([{ kind: 'upsert_role', role: { ...inline, name } }]); }} />
                            : <Text numberOfLines={1} style={styles.name}>{displayName ?? name
                                ?? resolveRoleDisplayName(roleId, roles, { ...catalog, entry: entry ?? null })}</Text>}
                    </View>
                    {usedBy === 0 ? null : <Text numberOfLines={1} style={styles.quiet}>{t('workflows.page.sections.roleUsedBy', { count: usedBy })}</Text>}
                    {/* What the workflow itself wrote is taken out; a saved Role's own answers come back. */}
                    {!pin || !editable ? null : inline || !effective.ok ? <IconButton testID={`${prefix}-reset`} iconName="x" variant="plain"
                        accessibilityLabel={t('common.remove')} {...(name === null ? {} : { accessibilityHint: name })} onPress={remove} />
                        : <WorkflowQuietAction testID={`${prefix}-reset`} label={t('roles.session.reset')} onPress={remove} />}
                </View>
                {/* A Role with a name of its own here still reads as the one the App knows it by. */}
                {inline && displayName !== null && displayName !== inline.name.trim() ? <Text style={styles.quiet}>{displayName}</Text> : null}
                {effective.ok && authored.ok ? <>
                    {renderWorkflowCardFieldRow('agent', t('workflows.page.sections.agentRow'),
                        <RoleEngineField engine={authored.selection.engine} label={engine?.label ?? null} leading={engine?.icon}
                            disabled={!editable} onChange={(value) => { if (editable) change({ engine: value }); }} testID={`${prefix}-engine`} />)}
                    {renderWorkflowCardFieldRow('runs-as', t('roles.settings.runsAsTitle'),
                        <SegmentedTabBar tabs={RUNS_AS_KINDS.map((id) => ({ id, label: describeRoleRunsAs(id), disabled: !editable }))}
                            activeTabId={effective.selection.runsAs.kind} segmentSizing="content" role="radiogroup"
                            accessibilityLabel={t('roles.settings.runsAsTitle')} testIDPrefix={`${prefix}-target`}
                            onSelectTab={(kind) => { if (editable) change({ runsAs: resolveRoleRunsAsKindV1(kind, authored.selection.runsAs) }); }} />)}
                </> : name === null ? null : <Text style={styles.quiet}>{t(catalog.status === 'loading' ? 'common.loading' : 'roles.settings.engineUnavailable')}</Text>}
                {inline ? renderWorkflowCardFieldRow('instructions', t('roles.settings.instructionsTitle'),
                    <FieldTextInput value={readRoleInlineInstructionsV1(inline.instructions)} multiline accessibilityLabel={t('roles.settings.instructionsTitle')}
                        testID={`${prefix}-instructions`} editable={editable} onChangeText={(text) => {
                            if (editable) props.onEdit([{
                                kind: 'upsert_role',
                                role: { ...inline, instructions: replaceRoleInlineInstructionsV1(inline.instructions, text) },
                            }]);
                        }} />) : null}
            </View>;
        })}
        {!editable ? null : <DropdownMenu testID={`${props.prefix}-add-role`} open={adding} onOpenChange={setAdding} search showCategoryTitles
            trigger={({ toggle }) => <WorkflowQuietAction place="plain" leadingPlus label={t('roles.session.addRoleConfirm')}
                testID={`${props.prefix}-add-role-trigger`} onPress={toggle} />}
            items={(() => {
                const existingRoleIds = new Set(roles.map((role) => role.roleId));
                return [
                    ...listRolesByOrigin(catalog.entries.filter((entry) => !existingRoleIds.has(entry.roleId)))
                        .map(({ entry, category }) => ({ id: `catalog:${entry.roleId}`, title: roleDisplayName({ roleId: entry.roleId, name: entry.role.name }), category })),
                    { id: 'new-inline-role', title: t('roles.settings.newRole'), testID: `${props.prefix}-add-role-inline` },
                ];
            })()}
            onSelect={(choiceId) => {
                setAdding(false);
                if (choiceId === 'new-inline-role') addInline();
                else {
                    const entry = catalog.entries.find((candidate) => `catalog:${candidate.roleId}` === choiceId);
                    if (entry) props.onEdit([{ kind: 'upsert_role', role: { roleId: entry.roleId } }]);
                }
            }} />}
    </View>;
}
