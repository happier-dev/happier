import type { EffectiveInputField  as EffectiveActionInputField} from '@happier-dev/protocol/inputs/inputFieldRuntime';
import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { START_AS_ICONS } from '@/components/sessions/new/startAs/startAsPickerTypes';
import { Icon } from '@/components/ui/icons/Icon';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { ExpandableItem, type ExpandableItemProps } from '@/components/ui/lists/ExpandableItem';

import type { ActionId } from '@happier-dev/protocol/actions/actionSpecs';
import { useInputFieldOptions } from '@/components/sessions/actions/useInputFieldOptions';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { ActionInputFields } from '@/components/sessions/actions/ActionInputFields';
import type { ResolveSessionActionFieldOptions } from '@/components/sessions/actions/sessionActionFieldOptions';
import { PermissionModePicker } from '@/components/sessions/agentInput/components/PermissionModePicker';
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

/** A reviewer owns the disclosure of its options wherever several reviewers share a form. */
export function ExecutionRunProfileOptionsDisclosure({ children, ...props }: Pick<ExpandableItemProps, 'children' | 'header' | 'testID'>) {
    const [expanded, setExpanded] = React.useState(false);
    return <ExpandableItem {...props} expanded={expanded} onExpandedChange={setExpanded}>{children}</ExpandableItem>;
}

const resolveProfileFieldOptions = buildSessionActionFieldOptionsResolver({});

/** Profile declarations name their public controls; the validation schema can also contain private options. */
export function ExecutionRunProfileOptionFields(props: Readonly<{
    profile: Pick<ExecutionRunProfileCapability, 'id' | 'optionsInputHints'>;
    options: Record<string, unknown>;
    predicateContext?: Readonly<Record<string, unknown>>;
    editable: boolean;
    onPatch: (patch: Record<string, unknown>) => void;
    onUseDefaults?: () => void;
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
    const useDefaults = props.editable && Object.keys(props.options).length > 0 ? props.onUseDefaults : undefined;
    if (fields.length === 0 && !useDefaults) return null;
    return <View style={stylesheet.root}>
        {fields.length > 0 ? <ActionInputFields fields={fields} input={props.options}
            editable={props.editable} resolveFieldOptions={resolveProfileFieldOptions} onPatch={props.onPatch} /> : null}
        {useDefaults ? <TextLinkButton testID="review-start-use-defaults" size="meta" tone="quiet"
            label={t('reviewWalkthrough.start.useDefaults')} onPress={useDefaults} /> : null}
    </View>;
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
    actionId: ActionId;
    accountLifetime?: ServerAccountScopeLifetime | null;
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
    const showFields = sections.includes('fields') && optionFields.length > 0;
    const presetField = showFields ? optionFields.find(field => field.optionsSourceId === 'sessions.spawn.profiles.available') : undefined;
    const requests = React.useMemo(() => presetField ? [{ field: presetField, actionId: props.actionId }] : [], [presetField, props.actionId]);
    const { resolveOptions: presetOptions, state: presetOptionState } = useInputFieldOptions({
        requests, enabled: requests.length > 0, accountLifetime: props.accountLifetime ?? null,
    });
    const resolveFieldOptions = React.useMemo<ResolveSessionActionFieldOptions>(() => {
        const fallback = props.resolveFieldOptions;
        if (!presetField) return fallback;
        const matchesPreset = (field: Parameters<ResolveSessionActionFieldOptions>[0]) => field.path === presetField.path;
        return Object.assign(
            (field: Parameters<ResolveSessionActionFieldOptions>[0]) => matchesPreset(field) ? presetOptions(field) : fallback(field),
            { state: (field: Parameters<NonNullable<ResolveSessionActionFieldOptions['state']>>[0]) => matchesPreset(field)
                ? presetOptionState(field) : fallback.state?.(field) ?? { status: 'ready' as const, options: fallback(field) },
            retry: presetOptions.retry },
        );
    }, [presetField, presetOptions, presetOptionState, props.resolveFieldOptions]);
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
            {showFields ? (
                <ActionInputFields
                    fields={optionFields}
                    input={props.input}
                    editable={props.editable}
                    resolveFieldOptions={resolveFieldOptions}
                    presentMarkedOptions={presetField !== undefined}
                    resolveOptionMark={field => field === presetField ? <Icon name={START_AS_ICONS.preset} /> : undefined}
                    onPatch={props.onPatch}
                />
            ) : null}
        </View>
    );
});
