import type { EffectiveInputField  as EffectiveActionInputField} from '@happier-dev/protocol/inputs/inputFieldRuntime';
import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { ActionInputFields } from '@/components/sessions/actions/ActionInputFields';
import type { ResolveSessionActionFieldOptions } from '@/components/sessions/actions/sessionActionFieldOptions';
import { PermissionModePicker } from '@/components/sessions/agentInput/components/PermissionModePicker';
import type { RoleRailItem } from '@/components/roles/rail/rolesRailTypes';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';

import { ExecutionRunProfilePicker } from './ExecutionRunProfilePicker';
import type { ExecutionRunLauncherProfileChoice } from './resolveExecutionRunLauncherProfileChoices';
import { normalizeInputHintsText } from '@happier-dev/protocol/inputs/inputFields';
import { resolveEffectiveInputFields } from '@happier-dev/protocol/inputs/inputFieldRuntime';
import { parseQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { useProjectedPluginLocalizedTextResolver } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { buildSessionActionFieldOptionsResolver } from '@/components/sessions/actions/sessionActionFieldOptions';
import type { ExecutionRunProfileCapability } from '@/sync/domains/executionRuns/extractExecutionRunsBackendsFromMachineCapabilities';

const resolveProfileFieldOptions = buildSessionActionFieldOptionsResolver({});

/** Profile declarations name their public controls; the validation schema can also contain private options. */
export function ExecutionRunProfileOptionFields(props: Readonly<{
    profile: ExecutionRunProfileCapability;
    options: Record<string, unknown>;
    predicateContext?: Readonly<Record<string, unknown>>;
    editable: boolean;
    onPatch: (patch: Record<string, unknown>) => void;
}>) {
    const localize = useProjectedPluginLocalizedTextResolver();
    const hints = React.useMemo(() => {
        const identity = parseQualifiedPluginContributionKey(props.profile.id);
        return identity && props.profile.optionsInputHints
            ? normalizeInputHintsText(props.profile.optionsInputHints, value => localize(identity.pluginId, value))
            : undefined;
    }, [localize, props.profile.id, props.profile.optionsInputHints]);
    // Context is visible to the predicate evaluator only. Fields display and update the authored options.
    const fields = React.useMemo(() => resolveEffectiveInputFields({ inputHints: hints },
        props.predicateContext ? { ...props.options, ...props.predicateContext } : props.options),
    [hints, props.options, props.predicateContext]);
    return fields.length === 0 ? null : <View style={stylesheet.root}><ActionInputFields fields={fields} input={props.options}
        editable={props.editable} resolveFieldOptions={resolveProfileFieldOptions} onPatch={props.onPatch} /></View>;
}

/** The Role one reviewer runs as, among those its tool can take; the way to change what a Role allows ends the list. */
export function ExecutionRunRoleField(props: Readonly<{
    roles: readonly RoleRailItem[];
    value: string | undefined;
    editable: boolean;
    onChange: (roleId: string) => void;
    onManageRoles: () => void;
}>) {
    const fields = React.useMemo(() => resolveEffectiveInputFields({ inputHints: { fields: [{ path: 'roleId', title: t('roles.rail.title'),
        widget: 'select' as const, options: props.roles.map(role => ({ value: role.roleId, label: role.name })) }] } }, {}), [props.roles]);
    return <View style={stylesheet.root}><ActionInputFields fields={fields} input={{ roleId: props.value }} editable={props.editable} frame="field"
        resolveFieldOptions={resolveProfileFieldOptions} resolveFieldTestID={() => 'review-start-tool-role'}
        resolveChoiceAction={() => ({ label: t('roles.rail.manage'), run: props.onManageRoles, presentation: 'dropdown', icon: 'settings' })}
        onPatch={patch => { if (typeof patch.roleId === 'string') props.onChange(patch.roleId); }} /></View>;
}

const alwaysCustomFieldPaths = new Set([
    'backendTargetKeys',
    'reviewers',
    'instructions',
    // "Report to this session" is the composer's own chip, never a generic field.
    'notifyParentOnCompletion',
    'secretReferenceOverlay',
    'teamCredentialModel',
    'teamCredentialSessionBindingConsent',
]);

/**
 * One decision of the start: its permissions, its profile, or its remaining fields. Who runs it is the
 * contextual start composer's Who list, never a section here.
 */
export type ExecutionRunLauncherOptionsSection = 'permissions' | 'profiles' | 'fields';

const ALL_SECTIONS: readonly ExecutionRunLauncherOptionsSection[] = ['permissions', 'profiles', 'fields'];

export function resolveExecutionRunLauncherOptionFields(params: Readonly<{
    fields: readonly EffectiveActionInputField[];
    hasSpecializedPermissionOptions: boolean;
}>): readonly EffectiveActionInputField[] {
    return params.fields.filter((field) => {
        if (field.path === 'permissionMode') return !params.hasSpecializedPermissionOptions;
        return !alwaysCustomFieldPaths.has(field.path);
    });
}

const stylesheet = StyleSheet.create((theme) => ({
    root: {
        gap: theme.space.s20,
        // It fills a chip popover, whose panel gives its content no inset of its own.
        padding: theme.space.s12,
    },
    pair: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        gap: theme.space.s20,
    },
    pairItem: {
        flexGrow: 1,
        flexBasis: 240,
        gap: theme.space.s8,
    },
    disabled: { opacity: 0.45 },
    // The composer's permission menu in this panel: the same rows, inset by the panel instead of by themselves.
    overlaySection: {},
    overlaySectionTitle: {
        color: theme.colors.text.primary,
        ...Typography.variant('label', 'semiBold'),
        paddingBottom: theme.space.s4,
    },
    overlayOptionRow: {
        flexDirection: 'row',
        alignItems: 'center',
        marginHorizontal: -theme.space.s8,
        paddingHorizontal: theme.space.s8,
        paddingVertical: theme.space.s8,
        borderRadius: theme.borderRadius.sm,
    },
    overlayOptionRowPressed: { backgroundColor: theme.colors.surface.pressed },
    overlayOptionLabel: { fontSize: 14, color: theme.colors.text.primary, ...Typography.default() },
    overlayOptionLabelSelected: { color: theme.colors.radio.active },
    overlayOptionLabelUnselected: { color: theme.colors.text.primary },
    overlayOptionDescription: { ...Typography.variant('micro'), color: theme.colors.text.secondary },
}));

/**
 * The choices a start asks for, one decision per row: permissions and profile side by side, then the
 * remaining Action fields. The composer-first start (lab `convo-S1`) shows each decision in its own
 * chip popover by asking for one `sections` subset at a time, so every chip asks the same question
 * the same way.
 */
export const ExecutionRunLauncherOptions = React.memo((props: Readonly<{
    profileChoices: readonly ExecutionRunLauncherProfileChoice[];
    selectedProfileId: string;
    selectedPermissionMode: string;
    permissionModeOptions: readonly Readonly<{ value: string; label: string; description: string }>[];
    fields: readonly EffectiveActionInputField[];
    input: Record<string, unknown>;
    editable: boolean;
    resolveFieldOptions: ResolveSessionActionFieldOptions;
    /** Which decisions to show; all of them when omitted. */
    sections?: readonly ExecutionRunLauncherOptionsSection[];
    /** Narrows the `fields` section to the paths a chip owns (the review scope, or everything else). */
    includeFieldPath?: (path: string) => boolean;
    onSelectProfile: (choice: ExecutionRunLauncherProfileChoice) => void;
    onPatch: (patch: Record<string, unknown>) => void;
}>) => {
    const styles = stylesheet;
    const sections = props.sections ?? ALL_SECTIONS;
    const includeFieldPath = props.includeFieldPath;
    const optionFields = React.useMemo(() => resolveExecutionRunLauncherOptionFields({
        fields: props.fields,
        hasSpecializedPermissionOptions: props.permissionModeOptions.length > 0,
    }).filter((field) => !includeFieldPath || includeFieldPath(field.path)), [includeFieldPath, props.fields, props.permissionModeOptions.length]);
    const showPermissions = sections.includes('permissions') && props.permissionModeOptions.length > 1;
    const showProfiles = sections.includes('profiles') && props.profileChoices.length > 0;

    return (
        <View style={styles.root}>
            {showPermissions || showProfiles ? (
                <View style={styles.pair}>
                    {showPermissions ? (
                        <View style={[styles.pairItem, props.editable ? null : styles.disabled]}>
                            <PermissionModePicker
                                title={t('executionRuns.newRun.sections.permissions')}
                                options={props.permissionModeOptions}
                                selected={props.selectedPermissionMode}
                                onSelect={(value) => props.onPatch({ permissionMode: value })}
                                disabled={!props.editable}
                                testIDPrefix="execution-run-launcher-permission-mode:"
                                styles={styles}
                            />
                        </View>
                    ) : null}
                    {showProfiles ? (
                        <View style={styles.pairItem}>
                            <ExecutionRunProfilePicker
                                choices={props.profileChoices}
                                selectedId={props.selectedProfileId}
                                editable={props.editable}
                                sectionLabel={t('executionRuns.newRun.sections.profiles')}
                                resolveAccessibilityLabel={(title) => t('executionRuns.newRun.a11y.selectProfile', { profile: title })}
                                onSelect={props.onSelectProfile}
                            />
                        </View>
                    ) : null}
                </View>
            ) : null}
            {sections.includes('fields') && optionFields.length > 0 ? (
                <ActionInputFields
                    fields={optionFields}
                    input={props.input}
                    editable={props.editable}
                    resolveFieldOptions={props.resolveFieldOptions}
                    onPatch={props.onPatch}
                />
            ) : null}
        </View>
    );
});
