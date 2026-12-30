import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { resolveRoleSelectionV1 } from '@happier-dev/protocol/prompts/roles/resolveRoleSelectionV1';
import { readRoleInlineInstructionsV1, replaceRoleInlineInstructionsV1 } from '@happier-dev/protocol/prompts/roles/roleInstructionsV1';
import { resolveRoleRunsAsKindV1 } from '@happier-dev/protocol/prompts/roles/roleArtifactV1';
import { describeRoleRunsAs } from '@/components/roles/catalog/rolePresentation';
import type { RoleOverrideV1 } from '@happier-dev/protocol/prompts/roles/rolesV1';
import type { WorkflowDefinitionEditOpV1 } from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';
import { workflowUsedRoleIds } from '../run/WorkflowRunRoles';
import { useRoleCatalog } from '@/components/roles/catalog/useRoleCatalog';
import { listRolesByOrigin } from '@/components/roles/catalog/roleOrigins';
import { roleDisplayName } from '@/sync/domains/roles/roleCatalog';
import { useRoleEnginePresentation } from '@/components/roles/catalog/useRoleEnginePresentation';
import { RoleEngineField } from '@/components/roles/engine/RoleEngineField';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { FieldItem } from '@/components/ui/forms/FieldItem';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { SegmentedChoiceItem } from '@/components/ui/lists/SegmentedChoiceItem';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';
import type { WorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';

/** Text paints no colour of its own; role status lines read in primary ink in both themes. */
const styles = StyleSheet.create((theme) => ({
    primary: { color: theme.colors.text.primary },
}));

/** Definition-local role pins. No Settings write or per-run override is made here:
 * every edit is a draft change recorded by the editor's existing history owner. */
export function WorkflowRolesEditor(props: Readonly<{
    draft: WorkflowEditorDraft;
    onEdit: (ops: readonly WorkflowDefinitionEditOpV1[]) => void;
    prefix: string;
    editable?: boolean;
}>) {
    const catalog = useRoleCatalog();
    const presentEngine = useRoleEnginePresentation();
    const [adding, setAdding] = React.useState(false);
    const roles = props.draft.roles ?? [];
    const editable = props.editable !== false;
    const roleIds = [...new Set([
        ...roles.map((role) => role.roleId),
        ...workflowUsedRoleIds(props.draft),
    ])];
    const addInline = () => {
        let ordinal = 1;
        while (roleIds.includes(`workflow_role_${ordinal}`) || catalog.entries.some((entry) => entry.roleId === `workflow_role_${ordinal}`)) ordinal += 1;
        props.onEdit([{ kind: 'upsert_role', role: { roleId: `workflow_role_${ordinal}`, name: t('roles.settings.newRoleName'),
            instructions: [], runsAs: { kind: 'session' } } }]);
    };
    return <View>
        {catalog.status === 'failed' ? <View>
            <Text accessibilityRole="alert" style={styles.primary}>{t('roles.settings.loadFailed')}</Text>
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
            const engine = effective.ok ? presentEngine(effective.selection.engine) : null;
            return <View key={roleId}>
                {inline ? <>
                    <FieldItem label={t('roles.settings.nameTitle')}>
                        <FieldTextInput value={inline.name} accessibilityLabel={t('roles.settings.nameTitle')}
                            testID={`${prefix}-name`} editable={editable} onChangeText={(name) => { if (editable) props.onEdit([{ kind: 'upsert_role', role: { ...inline, name } }]); }} />
                    </FieldItem>
                    <FieldItem label={t('roles.settings.instructionsTitle')}>
                        <FieldTextInput value={readRoleInlineInstructionsV1(inline.instructions)} multiline accessibilityLabel={t('roles.settings.instructionsTitle')}
                            testID={`${prefix}-instructions`} editable={editable} onChangeText={(text) => {
                                if (editable) props.onEdit([{
                                    kind: 'upsert_role',
                                    role: { ...inline, instructions: replaceRoleInlineInstructionsV1(inline.instructions, text) },
                                }]);
                            }} />
                    </FieldItem>
                </> : null}
                {effective.ok && authored.ok ? <>
                    <FieldItem label={roleDisplayName(effective.selection)}>
                        <RoleEngineField engine={authored.selection.engine} label={engine?.label ?? null} leading={engine?.icon}
                            disabled={!editable} onChange={(value) => { if (editable) change({ engine: value }); }} testID={`${prefix}-engine`} />
                    </FieldItem>
                    <SegmentedChoiceItem title={t('roles.settings.runsAsTitle')}
                        disabled={!editable}
                        value={effective.selection.runsAs.kind} options={[
                            { id: 'session', label: describeRoleRunsAs('session') },
                            { id: 'background_run', label: describeRoleRunsAs('background_run') },
                        ]} testIDPrefix={`${prefix}-target`}
                        onChange={(kind) => change({ runsAs: resolveRoleRunsAsKindV1(kind, authored.selection.runsAs) })} />
                </> : <Text accessibilityRole="alert" style={styles.primary}>{`${inline?.name ?? roleId} · ${t(catalog.status === 'loading' ? 'common.loading' : 'roles.settings.engineUnavailable')}`}</Text>}
                {pin && editable ? <RoundButton size="small" display="inverted" title={t(inline ? 'common.remove' : 'roles.session.reset')}
                    testID={`${prefix}-reset`} onPress={() => props.onEdit([{ kind: 'remove_role', roleId }])} /> : null}
            </View>;
        })}
        {!editable ? null : <DropdownMenu testID={`${props.prefix}-add-role`} open={adding} onOpenChange={setAdding} search showCategoryTitles
            trigger={({ toggle }) => <RoundButton size="small" display="inverted" title={t('roles.session.addRoleConfirm')}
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
