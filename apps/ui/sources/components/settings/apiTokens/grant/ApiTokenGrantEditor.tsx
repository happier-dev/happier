import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierRadioChoiceList } from '@happier-dev/plugin-ui/presentation';
import type { ActionSettingsActionId, ActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import type { ApiTokenGrantV1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { API_TOKEN_FULL_GRANT_V1, hasApiTokenGrantLimitsV1, isApiTokenActionEffectWithinTargetV1, readApiTokenDeployChoiceV1 } from '@happier-dev/protocol/auth/apiTokenGrant';

import { SelectionCheckGlyph } from '@/components/ui/selection/SelectionCheckGlyph';
import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { ActionPicker, ActionPickerFact } from '@/components/settings/actions/picker/ActionPicker';
import { showNewApprovalProfile } from '@/components/settings/actions/profile/NewApprovalProfileModal';
import { useActionPolicyWriter } from '@/components/settings/actions/useActionPolicyWriter';
import type { ActionPickerSelection } from '@/components/settings/actions/picker/actionPickerSelection';
import { contributionTargetSource } from '@/components/settings/actions/buildActionSettingsEntries';
import { listActionSettingsTargetDefinitions, type ActionSettingsTargetDefinition } from '@/components/settings/actions/actionSettingsTargetDefinitions';
import { resolveAccountAnswer } from '@/components/settings/actions/resolveActionSettingsEntryStatusSummary';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { CompactSearchField } from '@/components/ui/forms/CompactSearchField';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { Switch } from '@/components/ui/forms/Switch';
import { Icon } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { ListPresentationProvider } from '@/components/ui/lists/listPresentation';
import { useLayoutMaxWidthStyle } from '@/components/ui/layout/layout';
import { ItemGroup, ItemGroupDefaultSurfaceProvider, withItemGroupDividers } from '@/components/ui/lists/ItemGroup';
import { useItemGroupRowPosition } from '@/components/ui/lists/ItemGroupRowPosition';
import { PAGE_LIST_METRICS } from '@/components/ui/lists/pageListMetrics';
import { SegmentedChoiceItem, type SegmentedChoiceOption } from '@/components/ui/lists/SegmentedChoiceItem';
import { StepTransitionFrame } from '@/components/ui/motion';
import { SelectionList, type SelectionListStep } from '@/components/ui/selectionList';
import { SelectionListBackChip } from '@/components/ui/selectionList/SelectionListBackChip';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { useAutomations, useActiveMachineFacts } from '@/sync/store/hooks';
import { formatAutomationTriggerLabel } from '@/components/automations/list/automationListFormatting';
import { useAutomationDefinitionPagination } from '@/components/automations/list/useAutomationDefinitionPagination';
import { t, usePreferredLanguage } from '@/text';
import { resolveMachineDisplayNames } from '@/utils/sessions/machineDisplayNames';
import { describeMachinePresenceLine } from '@/utils/sessions/machinePresenceLine';
import { useActiveServerAccountScope, useSetting, useSettingsSelector } from '@/sync/domains/state/storage';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { isMachineVisibleForLaunchSelection } from '@/sync/domains/machines/identity/filterVisibleMachines';
import { useMachineReachabilityRevision } from '@/sync/domains/machines/reachability/useMachineReachabilityRevision';
import { useMachinePresenceNowMs } from '@/hooks/machine/useMachinePresenceNowMs';
import { useSessionRecordingVisibility } from '@/hooks/session/useSessionListRecordingPrivacy';

import {
    addApiTokenGrantOrigin,
    apiTokenGrantModelKey,
    API_TOKEN_LIMITED_GRANT_START_V1,
    apiTokenGrantOffersAutomations,
    apiTokenGrantOffersDeployChoice,
    apiTokenGrantProfileAsksToDeploy,
    apiTokenGrantSendsMessages,
    readApiTokenGrantOriginInput,
    readApiTokenGrantSelection,
    removeApiTokenGrantOrigin,
    resolveApiTokenGrantDraftIssues,
    setApiTokenGrantAllTargets,
    setApiTokenGrantAnyAutomation,
    setApiTokenGrantAnyModel,
    setApiTokenGrantApprove,
    setApiTokenGrantDeployApproval,
    setApiTokenGrantProfile,
    setApiTokenGrantSelection,
    toggleApiTokenGrantAutomation,
    toggleApiTokenGrantModel,
    toggleApiTokenGrantTarget,
} from './apiTokenGrantDraft';
import { ApiTokenGrantActionsChooser, type ApiTokenGrantProfileSource } from './ApiTokenGrantActionsChooser';
import { ActionPickerAccountAnswers } from '@/components/settings/actions/picker/ActionPickerAccountAnswers';
import { useActionSettingsContributions } from '@/components/settings/actions/useActionSettingsContributions';
import { MachineAdministrationTargetSelector } from '@/components/settings/machines/MachineAdministrationTargetSelector';
import { resolveApiTokenGrantAudience, type ApiTokenGrantAudience } from './apiTokenGrantComputerReach';
import { buildApiTokenGrantActionCatalog, buildApiTokenGrantModelOptions, readApiTokenGrantActionCatalog, readApiTokenGrantSelectedActions, type ApiTokenGrantModelOption } from './apiTokenGrantCatalog';
import {
    useApiTokenGrantEnvironmentName,
    useApiTokenGrantModelAgents,
    useApiTokenGrantModelMachine,
    useApiTokenGrantNativeModels,
    useApiTokenGrantNames,
    useApiTokenGrantProfileLabel,
    useApiTokenGrantProfileName,
    useApiTokenGrantProviderModelGroups,
    type ApiTokenGrantModelAgent,
    useApiTokenSessionFacts,
} from './useApiTokenGrantCatalogs';
import type { ApiTokenSettingsToken } from '../apiTokenSettingsController';
import { formatApiTokenAccessSummary, buildApiTokenAccessSummaryParts } from '../apiTokenSettingsPresentation';

/**
 * The one grant editor for API tokens (plan 01 §6.3). It edits a complete `ApiTokenGrantV1`: Settings
 * → API tokens uses it whole; Settings → Embeds composes its parts (websites, models, approve) into
 * its own sections. Rows are value summaries that push their picker inside the same container, so
 * it works in a modal and on a page alike; fields it does not show (`permissionModes`, `create`) pass
 * through untouched.
 */

/** `actions` chooses where the Actions come from; `actionList` picks them for this key alone. */
export type ApiTokenGrantPicker = 'actions' | 'actionList' | 'automations' | 'targets' | 'models' | 'websites';

/** A picker as a flow sheet's own step: the question it answers about what is being given access, and what the answer does. */
export function describeApiTokenGrantStep(picker: ApiTokenGrantPicker, name: string): Readonly<{ title: string; subtitle?: string }> {
    switch (picker) {
        case 'actions': return { title: t('mcpOAuthConsent.stepTitle', { app: name }), subtitle: t('apiTokenActions.stepLead') };
        case 'actionList': return { title: t('mcpOAuthConsent.stepTitle', { app: name }), subtitle: t('apiTokenActions.onlyThese') };
        case 'automations': return { title: t('apiTokenActions.automationsTitle', { name }) };
        case 'targets': return { title: t('apiTokenActions.targetsTitle', { name }), subtitle: t('apiTokenActions.targetsLead') };
        case 'models': return { title: t('apiTokenActions.modelsTitle', { name }), subtitle: t('apiTokenActions.modelsLead') };
        case 'websites': return { title: t('apiTokenActions.websitesTitle'), subtitle: t('settingsApiTokens.grant.websites.description') };
    }
}

export type ApiTokenGrantEditorProps = Readonly<{
    value: ApiTokenGrantV1;
    onChange: (next: ApiTokenGrantV1) => void;
    /**
     * The open picker, held by the container whose footer it changes: while a picker is open the
     * container's primary action is that picker's Done (`ApiTokenGrantPickerDone`, lab T4–T6).
     */
    picker: ApiTokenGrantPicker | null;
    onPickerChange: (picker: ApiTokenGrantPicker | null) => void;
    disabled?: boolean;
    /** Read back in the review line ("Leads dashboard can …"). */
    label: string;
    /** When the token will expire, as the review line states it; null omits it. */
    expiresAt: string | null;
    /** On an encrypted Account a limited token opens only its own Sessions, whatever its reach says. */
    opensOnlyOwnSessions?: boolean;
    tokens?: readonly ApiTokenSettingsToken[];
    testID?: string;
}>;

const stylesheet = StyleSheet.create((theme) => ({
    // The containing card body is a page: its sections carry the page's section rhythm themselves.
    stack: {},
    pickerHead: {
        flexDirection: 'row',
        alignItems: 'center',
        marginBottom: theme.space.s4,
    },
    // On the sheets' edge, like the section titles above it, one section gap below the last sheet.
    review: {
        marginTop: PAGE_LIST_METRICS.sectionGapPx,
        color: theme.colors.text.secondary,
        ...Typography.variant('body'),
    },
    reviewLabel: {
        ...Typography.default('semiBold'),
        color: theme.colors.text.primary,
    },
    addRow: {
        flexDirection: 'row',
        alignItems: 'flex-start',
        gap: theme.space.s8,
    },
    addField: {
        flex: 1,
        minWidth: 0,
    },
    scopeNote: { ...Typography.variant('body'), color: theme.colors.text.secondary, marginTop: theme.space.s8 },
    checkLead: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s12 },
    search: {
        marginBottom: theme.space.s10,
    },
    // The Action and model lists scroll themselves: each takes the height left under the Back chip and the scope choice.
    filling: {
        flex: 1,
        minHeight: 0,
    },
    pageColumn: {
        width: '100%',
        alignSelf: 'center',
    },
}));

/** The open grant picker of one container; its footer reads it to show the picker's Done. */
export function useApiTokenGrantPicker() {
    const [picker, setPicker] = React.useState<ApiTokenGrantPicker | null>(null);
    const close = React.useCallback(() => setPicker(null), []);
    return { picker, setPicker, close } as const;
}

/** A picker's Done: the container's one primary while the picker is open. Selections already live in the draft. */
export function ApiTokenGrantPickerDone(props: Readonly<{ onPress: () => void }>) {
    return <RoundButton size="normal" title={t('common.done')} testID="api-token-grant-picker-done" onPress={props.onPress} />;
}

/** Whether the open picker scrolls itself: its container then gives it the body's height instead of scrolling around it. */
export function doesApiTokenGrantPickerFill(picker: ApiTokenGrantPicker | null, grant: ApiTokenGrantV1): boolean {
    return picker === 'actionList' && grant.actions !== null || picker === 'models' && grant.models !== null;
}

export const ApiTokenGrantEditor = React.memo(function ApiTokenGrantEditor(props: ApiTokenGrantEditorProps) {
    const { picker, onPickerChange } = props;
    const styles = stylesheet;
    // The list was opened from the choice, so Back returns there; Done closes both.
    const close = React.useCallback(() => onPickerChange(picker === 'actionList' ? 'actions' : null), [onPickerChange, picker]);
    const testID = props.testID ?? 'api-token-grant-editor';
    const fills = doesApiTokenGrantPickerFill(picker, props.value);
    const { onChange } = props;

    return (
        <StepTransitionFrame
            transitionKey={picker ?? 'summary'}
            direction={picker ? 'forward' : 'backward'}
            testID={testID}
            style={fills ? styles.filling : undefined}
            contentStyle={fills ? styles.filling : undefined}
        >
            {picker === null ? (
                <View style={styles.stack}>
                    <ApiTokenGrantAccessSection
                        value={props.value}
                        onChange={onChange}
                        disabled={props.disabled}
                        onOpenPicker={onPickerChange}
                        opensOnlyOwnSessions={props.opensOnlyOwnSessions}
                    />
                    <ApiTokenGrantWebsitesSection value={props.value} onChange={onChange} disabled={props.disabled} />
                    <ApiTokenGrantReview value={props.value} label={props.label} expiresAt={props.expiresAt} />
                </View>
            ) : (
                <View style={fills ? styles.filling : styles.stack}>
                    <View style={styles.pickerHead}>
                        <SelectionListBackChip label={t('settingsApiTokens.grant.back')} onPress={close} testID={`${testID}-back`} />
                    </View>
                    <ApiTokenGrantPickerBody picker={picker} name={apiTokenGrantName(props.label)} onPickerChange={onPickerChange} value={props.value} onChange={onChange} disabled={props.disabled} tokens={props.tokens} offersAllActions />
                </View>
            )}
        </StepTransitionFrame>
    );
});

type GrantPartProps = Readonly<{
    value: ApiTokenGrantV1;
    onChange: (next: ApiTokenGrantV1) => void;
    disabled?: boolean;
}>;

/** A token's name as a sentence reads it, before the person has given it one too. */
export function apiTokenGrantName(label: string): string {
    return label.trim() || t('apiTokenActions.unnamed');
}

/** The open picker's own content, for a container that draws its own head and way back (this editor, the consent sheet). */
export function ApiTokenGrantPickerBody(props: GrantPartProps & Readonly<{
    picker: ApiTokenGrantPicker;
    /** What is being given access, as the choices name it (`apiTokenGrantName`, an app's own name). */
    name: string;
    onPickerChange: (picker: ApiTokenGrantPicker) => void;
    /** Back to the choice from the Action list, keeping its changes; opens the choice by default. */
    onReturnToChoice?: () => void;
    /** The Action list shows one Action's details; the container's own Back closes them before it leaves the step. */
    onActionDetailsOpen?: (close: (() => void) | null) => void;
    /** Which saved profiles can decide here, when the container has asked the Home; the person's own otherwise. */
    profiles?: ApiTokenGrantProfileSource;
    /** How this credential calls: whose Account answer a row is compared with. */
    audience?: ApiTokenGrantAudience;
    /** Lists every Action as a choice of its own, for a container without a Full access choice. */
    offersAllActions?: boolean;
    /** The Account's keys, so a saved profile can say which of them use it. */
    tokens?: readonly ApiTokenSettingsToken[];
}>) {
    const { disabled, onChange, picker, value } = props;
    if (picker === 'actions') {
        return <ApiTokenGrantActionsChooser value={value} name={props.name} onChange={onChange} disabled={disabled} profiles={props.profiles} tokens={props.tokens} offersAll={props.offersAllActions}
            onOpenList={() => props.onPickerChange('actionList')} />;
    }
    if (picker === 'actionList') return <ApiTokenGrantActionsPicker value={value} onChange={onChange} disabled={disabled} audience={props.audience ?? resolveApiTokenGrantAudience(value)}
            onDetailsOpen={props.onActionDetailsOpen}
            onSavedAsProfile={props.onReturnToChoice ?? (() => props.onPickerChange('actions'))} />;
    if (picker === 'automations') return <ApiTokenGrantAutomationsPicker value={value} onChange={onChange} disabled={disabled} />;
    if (picker === 'targets') return <ApiTokenGrantTargetsPicker value={value} onChange={onChange} disabled={disabled} />;
    // The step's own question and lead stand above it.
    if (picker === 'websites') return <ApiTokenGrantWebsitesSection value={value} onChange={onChange} disabled={disabled} untitled />;
    return <ApiTokenGrantModelsPicker value={value} onChange={onChange} disabled={disabled} />;
}

/** Actions, reach and models as value summaries, then the Approve switch and, for a token that can deploy, its Deploys choice. */
const ApiTokenGrantAccessSection = React.memo(function ApiTokenGrantAccessSection(props: GrantPartProps & Readonly<{
    onOpenPicker: (picker: ApiTokenGrantPicker) => void;
    opensOnlyOwnSessions?: boolean;
}>) {
    return (
        <ItemGroup
            title={t('settingsApiTokens.grant.accessTitle')}
            description={apiTokenGrantSendsMessages(props.value) ? t('settingsApiTokens.grant.messagesUseYourAccess') : undefined}
        >
            <ApiTokenGrantAccessRows value={props.value} disabled={props.disabled} onOpenPicker={props.onOpenPicker}
                opensOnlyOwnSessions={props.opensOnlyOwnSessions} />
            <ApiTokenGrantApproveRow value={props.value} onChange={props.onChange} disabled={props.disabled} />
            {apiTokenGrantOffersDeployChoice(props.value) ? (
                <ApiTokenGrantDeployApprovalRow value={props.value} onChange={props.onChange} disabled={props.disabled} />
            ) : null}
        </ItemGroup>
    );
});

/** The grant's limits as rows that open their pickers: Actions, Automations where it can run them, Sessions and machines, models. */
export const ApiTokenGrantAccessRows = React.memo(function ApiTokenGrantAccessRows(props: Readonly<{
    value: ApiTokenGrantV1;
    disabled?: boolean;
    onOpenPicker: (picker: ApiTokenGrantPicker) => void;
    /** Says under the reach that the token opens only the Sessions it starts or was given. */
    opensOnlyOwnSessions?: boolean;
    /** Adds which sites may use the credential from a browser, for a token that a page can hold. */
    websites?: boolean;
}>) {
    const position = useItemGroupRowPosition();
    const offersAutomations = apiTokenGrantOffersAutomations(props.value);
    const names = useApiTokenGrantNames(offersAutomations && Boolean(props.value.automationIds?.length));
    const environmentIds = props.value.targets?.environments ?? [];
    const environment = useApiTokenGrantEnvironmentName(environmentIds.length === 1 ? environmentIds[0]! : null);
    const issues = resolveApiTokenGrantDraftIssues(props.value);
    const { actions, models } = props.value;
    const profile = useApiTokenGrantProfileLabel(props.value);
    const actionsSummary = profile !== null
        ? profile
        : actions === null
        ? t('settingsApiTokens.grant.actions.all')
        : issues.includes('actions_required')
            ? t('settingsApiTokens.grant.actions.none')
            : summarizeNames([
                ...actions.families.map((family) => names.familyName(family) ?? family),
                ...actions.ids.map((id) => names.actionName(id) ?? id),
            ]);
    const targetsSummary = summarizeApiTokenGrantTargets(props.value, environment.name);
    const automationIds = props.value.automationIds ?? null;
    const automationsSummary = automationIds === null
        ? t('settingsApiTokens.grant.automations.any')
        : issues.includes('automations_required')
            ? t('settingsApiTokens.grant.automations.none')
            : summarizeNames(automationIds.map((id) => names.automationName(id) ?? t('settingsApiTokens.grant.automations.unknown')));
    const modelsSummary = models === null
        ? t('settingsApiTokens.grant.models.any')
        : issues.includes('models_required')
            ? t('settingsApiTokens.grant.models.none')
            : summarizeNames(models.map((ref) => names.modelName(ref) ?? ref.modelId));

    // Several rows of one section: each is its own row there, so the hairlines run between them and on to what follows.
    return withItemGroupDividers(
        <>
            <Item
                testID="api-token-grant-actions"
                title={t('settingsApiTokens.grant.actions.title')}
                detail={actionsSummary}
                onPress={() => props.onOpenPicker('actions')}
                disabled={props.disabled}
            />
            {offersAutomations ? (
                <Item
                    testID="api-token-grant-automations"
                    title={t('settingsApiTokens.grant.automations.title')}
                    detail={automationsSummary}
                    onPress={() => props.onOpenPicker('automations')}
                    disabled={props.disabled}
                />
            ) : null}
            <Item
                testID="api-token-grant-targets"
                // "Sessions and machines" would misname an Environment; the token detail page's word covers both.
                title={environmentIds.length > 0 ? t('settingsApiTokens.detail.where') : t('settingsApiTokens.grant.targets.title')}
                detail={targetsSummary}
                subtitle={props.opensOnlyOwnSessions ? t('settingsApiTokens.detail.contentOwnSessions') : undefined}
                subtitleLines={0}
                onPress={() => props.onOpenPicker('targets')}
                disabled={props.disabled}
            />
            <Item
                testID="api-token-grant-models"
                title={t('settingsApiTokens.grant.models.title')}
                detail={modelsSummary}
                onPress={() => props.onOpenPicker('models')}
                disabled={props.disabled}
            />
            {props.websites ? (
                <Item
                    testID="api-token-grant-websites"
                    title={t('settingsApiTokens.grant.websites.title')}
                    detail={props.value.origins.length === 0 ? t('apiTokenActions.scriptsOnly')
                        : summarizeNames(props.value.origins.map((origin) => origin.replace(/^https?:\/\//, '')))}
                    onPress={() => props.onOpenPicker('websites')}
                    disabled={props.disabled}
                />
            ) : null}
        </>,
        { first: position?.isFirst !== false, last: position?.isLast !== false },
    );
});

/**
 * Limited's own rows inside a choice row (lab mcp-connect-1212 r4 `t-limited`, `a-limited`): open rows on the choice's
 * words and tint, parted by the section's hairlines, each opening its step.
 */
export function ApiTokenGrantLimitedRows(props: React.ComponentProps<typeof ApiTokenGrantAccessRows> & Readonly<{ label: string }>) {
    const { label, ...rows } = props;
    return (
        <ListPresentationProvider value="page" pageInsets="contained">
            <ItemGroupDefaultSurfaceProvider value="flat">
                <ItemGroup header="none" density="compact" accessibilityLabel={label}>
                    <ApiTokenGrantAccessRows {...rows} />
                </ItemGroup>
            </ItemGroupDefaultSurfaceProvider>
        </ListPresentationProvider>
    );
}

/** The saved deployment choice of a token that names the deploy, whatever else it may do: Automatic, or Ask each time. */
export function ApiTokenGrantDeployApprovalRow(props: GrantPartProps) {
    const options: ReadonlyArray<SegmentedChoiceOption<'automatic' | 'ask'>> = [
        {
            id: 'automatic',
            label: t('settingsApiTokens.grant.deployApproval.automatic'),
            description: t('settingsApiTokens.grant.deployApproval.automaticDescription'),
            unavailableReason: apiTokenGrantProfileAsksToDeploy(props.value)
                ? t('settingsApiTokens.grant.deployApproval.askedByProfile') : undefined,
        },
        {
            id: 'ask',
            label: t('settingsApiTokens.grant.deployApproval.ask'),
            description: t('settingsApiTokens.grant.deployApproval.askDescription'),
        },
    ];
    return (
        <SegmentedChoiceItem<'automatic' | 'ask'>
            testID="api-token-grant-deploy-approval"
            testIDPrefix="api-token-grant-deploy-approval"
            title={t('settingsApiTokens.grant.deployApproval.title')}
            options={options}
            value={readApiTokenDeployChoiceV1(props.value) ?? 'ask'}
            onChange={(next) => props.onChange(setApiTokenGrantDeployApproval(props.value, next))}
            disabled={props.disabled}
            subtitleLines={0}
            accessibilityLiveRegion="polite"
        />
    );
}

/** The reach a grant names, as its value row reads it; Settings → Embeds shows the same line. */
export function summarizeApiTokenGrantTargets(grant: ApiTokenGrantV1, environmentName: string | null): string {
    const { targets } = grant;
    if (targets === null) return t('settingsApiTokens.grant.targets.all');
    if (resolveApiTokenGrantDraftIssues(grant).includes('targets_required')) return t('settingsApiTokens.grant.targets.none');
    const environments = targets.environments?.length ?? 0;
    return [
        targets.sessions.length > 0 ? t('settingsApiTokens.summary.sessions', { count: targets.sessions.length }) : null,
        targets.machines.length > 0 ? t('settingsApiTokens.summary.computers', { count: targets.machines.length }) : null,
        environments > 0 ? environmentName ?? t('settingsApiTokens.summary.environments', { count: environments }) : null,
    ].filter(Boolean).join(' · ');
}

function summarizeNames(names: readonly string[]): string {
    if (names.length <= 2) return names.join(', ');
    return t('settingsApiTokens.summary.namesAndMore', { names: names.slice(0, 2).join(', '), count: names.length - 2 });
}

/** Approve requests: off by default; when on, the consequence is stated in full (R-APPROVE). */
export const ApiTokenGrantApproveRow = React.memo(function ApiTokenGrantApproveRow(props: GrantPartProps & Readonly<{
    /** The consequence while approving is on, in the words of the surface that owns the token (an embed). */
    onDescription?: string;
    /** What the row says while approving is off, when that surface states the consequence beforehand. */
    offDescription?: string;
    /** `false` when the host restates the choice in its own announced line (the consent sheet's summary). */
    announceChange?: boolean;
}>) {
    // Only a token without limits answers background Runs (`resolveCredentialActionAdmissionV1`).
    const onDescription = props.onDescription ?? (hasApiTokenGrantLimitsV1(props.value)
        ? t('settingsApiTokens.grant.approve.on')
        : t('settingsApiTokens.grant.approve.onWithBackgroundRuns'));
    return (
        <Item
            testID="api-token-grant-approve"
            title={t('settingsApiTokens.grant.approve.title')}
            subtitle={props.value.approve ? onDescription : props.offDescription ?? t('settingsApiTokens.grant.approve.off')}
            subtitleLines={0}
            // The consequence changes with the switch; a screen reader hears it once, here or in the host's own line.
            accessibilityLiveRegion={props.announceChange === false ? undefined : 'polite'}
            rightElement={(
                <Switch
                    testID="api-token-grant-approve-switch"
                    accessibilityLabel={t('settingsApiTokens.grant.approve.title')}
                    value={props.value.approve}
                    disabled={props.disabled}
                    onValueChange={(approve) => props.onChange(setApiTokenGrantApprove(props.value, approve))}
                />
            )}
            showChevron={false}
        />
    );
});

/** The sites whose pages may use the token from a browser, with inline add and calm validation. */
export const ApiTokenGrantWebsitesSection = React.memo(function ApiTokenGrantWebsitesSection(props: GrantPartProps & Readonly<{
    title?: string;
    description?: string;
    /** The step it fills already asks the question and says what the answer does. */
    untitled?: boolean;
}>) {
    const { theme } = useUnistyles();
    const styles = stylesheet;
    const [input, setInput] = React.useState('');
    const [error, setError] = React.useState<'invalid' | 'duplicate' | null>(null);
    const add = React.useCallback(() => {
        const result = readApiTokenGrantOriginInput(input, props.value.origins);
        if (!result.ok) {
            setError(result.reason === 'empty' ? null : result.reason);
            return;
        }
        props.onChange(addApiTokenGrantOrigin(props.value, result.origin));
        setInput('');
        setError(null);
    }, [input, props]);

    return (
        <ItemGroup
            {...(props.untitled ? { accessibilityLabel: t('settingsApiTokens.grant.websites.title') } : {
                title: props.title ?? t('settingsApiTokens.grant.websites.title'),
                description: props.description ?? t('settingsApiTokens.grant.websites.description'),
            })}
        >
            {props.value.origins.map((origin) => (
                <Item
                    key={origin}
                    testID={`api-token-grant-origin:${origin}`}
                    title={origin}
                    titleStyle={{ ...Typography.mono(), fontSize: 13 }}
                    icon={<Icon name="globe" size={18} color={theme.colors.text.secondary} />}
                    rightElement={(
                        <IconButton
                            testID={`api-token-grant-origin-remove:${origin}`}
                            iconName="x"
                            variant="plain"
                            accessibilityLabel={t('settingsApiTokens.grant.websites.remove', { origin })}
                            disabled={props.disabled}
                            onPress={() => props.onChange(removeApiTokenGrantOrigin(props.value, origin))}
                        />
                    )}
                    mode="info"
                    showChevron={false}
                />
            ))}
            <Item
                title={t('settingsApiTokens.grant.websites.inputLabel')}
                accessoryLayout="stacked"
                rightElement={(
                    <View style={styles.addRow}>
                        <View style={styles.addField}>
                            <FieldTextInput
                                testID="api-token-grant-origin-input"
                                value={input}
                                onChangeText={(next) => {
                                    setInput(next);
                                    if (error) setError(null);
                                }}
                                accessibilityLabel={t('settingsApiTokens.grant.websites.inputLabel')}
                                placeholder={t('settingsApiTokens.grant.websites.placeholder')}
                                error={error === 'invalid'
                                    ? t('settingsApiTokens.grant.websites.invalid')
                                    : error === 'duplicate'
                                        ? t('settingsApiTokens.grant.websites.duplicate')
                                        : null}
                                autoCapitalize="none"
                                keyboardType="url"
                                inputMode="url"
                                monospace
                                editable={!props.disabled}
                                returnKeyType="done"
                                onSubmitEditing={add}
                            />
                        </View>
                        <RoundButton
                            testID="api-token-grant-origin-add"
                            size="small"
                            display="secondary"
                            title={t('settingsApiTokens.grant.websites.add')}
                            disabled={props.disabled || input.trim().length === 0}
                            onPress={add}
                        />
                    </View>
                )}
                mode="info"
                showChevron={false}
            />
        </ItemGroup>
    );
});

function ApiTokenGrantReview(props: Readonly<{ value: ApiTokenGrantV1; label: string; expiresAt: string | null }>) {
    const styles = stylesheet;
    const names = useApiTokenGrantNames(props.value.automationIds?.length === 1);
    const approvalProfileName = useApiTokenGrantProfileName(props.value);
    const summary = formatApiTokenAccessSummary(buildApiTokenAccessSummaryParts({
        token: { grant: props.value, expiresAt: props.expiresAt, hasEncryptionAccess: false },
        nowMs: Date.now(),
        names: { ...names, approvalProfileName },
    }));
    const label = props.label.trim() || t('settingsApiTokens.grant.reviewUnnamed');
    return (
        <Text style={styles.review} testID="api-token-grant-review" accessibilityLiveRegion="polite">
            <Text style={styles.reviewLabel}>{label}</Text>
            {` · ${summary}`}
        </Text>
    );
}

/** A choice row with its checkbox first, as in the Action list: one Workflow, Session, computer or Environment. */
function CheckRow(props: Readonly<{
    testID: string;
    title: string;
    subtitle?: string | null;
    checked: boolean;
    disabled?: boolean;
    icon?: React.ReactNode;
    onToggle: () => void;
}>) {
    const styles = stylesheet;
    return (
        <Item
            testID={props.testID}
            title={props.title}
            subtitle={props.subtitle ?? undefined}
            leftElement={(
                <View style={styles.checkLead}>
                    <SelectionCheckGlyph state={props.checked ? 'checked' : 'unchecked'} />
                    {props.icon}
                </View>
            )}
            // The box and the kind's glyph side by side, before the title.
            {...(props.icon ? { iconBoxSize: 48 } : {})}
            accessibilityRole="checkbox"
            accessibilityChecked={props.checked}
            disabled={props.disabled}
            onPress={props.onToggle}
            showChevron={false}
        />
    );
}

/** "Every …" or "Only these": the scope choice every picker opens with, as the flow's choice rows (r3 `t-where`). */
const ScopeChoice = React.memo(function ScopeChoice(props: Readonly<{
    testIDPrefix: string;
    allTitle: string;
    onlyTitle: string;
    onlySubtitle: string | null;
    description?: string;
    all: boolean;
    disabled?: boolean;
    onChange: (all: boolean) => void;
}>) {
    const { theme } = useUnistyles();
    const styles = stylesheet;
    return (
        <View>
            <HappierRadioChoiceList<'all' | 'only'>
                presentation="rows"
                theme={usePluginUiTheme(theme)}
                accessibilityLabel={props.onlyTitle}
                value={props.all ? 'all' : 'only'}
                onChange={(next) => props.onChange(next === 'all')}
                disabled={props.disabled}
                options={[
                    { id: 'all', testID: `${props.testIDPrefix}-all`, title: props.allTitle },
                    { id: 'only', testID: `${props.testIDPrefix}-only`, title: props.onlyTitle, description: props.onlySubtitle ?? undefined },
                ]}
            />
            {props.description ? <Text style={styles.scopeNote}>{props.description}</Text> : null}
        </View>
    );
});

/** The grant each selection was read from: the picker's Undo hands that very selection back, and it can't say Off. */
const grantOfSelection = new WeakMap<ActionPickerSelection, ApiTokenGrantV1>();

/** The Actions picked for this key alone, each Allowed or Ask first. It fills the height its container gives it. */
const ApiTokenGrantActionsPicker = React.memo(function ApiTokenGrantActionsPicker(props: GrantPartProps & Readonly<{
    audience: ApiTokenGrantAudience;
    /** The selection became a profile this credential now uses: the choice shows it. */
    onSavedAsProfile: () => void;
    onDetailsOpen?: (close: (() => void) | null) => void;
}>) {
    const { audience, value, onChange } = props;
    const { contributedActions, pluginTitles, selection: machines, renderPluginMark } = useActionSettingsContributions();
    const language = usePreferredLanguage();
    const catalog = React.useMemo(() => contributedActions.length === 0 ? readApiTokenGrantActionCatalog(audience)
        : buildApiTokenGrantActionCatalog(contributedActions, pluginTitles, audience), [audience, contributedActions, language, pluginTitles]);
    const selection = React.useMemo(() => {
        const read = { ...readApiTokenGrantSelection(value) };
        grantOfSelection.set(read, value);
        return read;
    }, [value]);
    const setSelection = useEventCallback((next: ActionPickerSelection) =>
        onChange(grantOfSelection.get(next) ?? setApiTokenGrantSelection(value, next)));
    const write = useActionPolicyWriter();
    const saveAsProfile = useEventCallback(() => showNewApprovalProfile({ profileRows: [], write, selection: readApiTokenGrantSelectedActions(value, catalog),
        onCreated: (_profile, created) => {
            onChange(setApiTokenGrantProfile(value, created));
            props.onSavedAsProfile();
        } }));
    const scmRemoteConfirmPolicy = useSetting('scmRemoteConfirmPolicy');
    const targets = React.useMemo(() => {
        const byId = new Map<string, ActionSettingsTargetDefinition>();
        for (const action of contributedActions) {
            const target = listActionSettingsTargetDefinitions(contributionTargetSource(action)).find(entry => entry.id === audience);
            if (target) byId.set(formatQualifiedPluginActionId({ pluginId: action.pluginId, localId: action.localId }), target);
        }
        return byId;
    }, [audience, contributedActions]);
    const resultOf = React.useCallback((id: string, settings: ActionsSettingsV1) => resolveAccountAnswer({
        settings, actionId: id as ActionSettingsActionId, targetId: audience, target: targets.get(id), scmRemoteConfirmPolicy,
    }).answer, [audience, scmRemoteConfirmPolicy, targets]);
    // A stored Off row (from the API, the CLI or an agent) draws as Off with no choice, never as Allowed. Keyed by content,
    // so a tick that keeps the same rows keeps every drawn row.
    const offKey = React.useMemo(() => Object.entries(value.actionPolicy ?? {}).flatMap(([id, row]) =>
        row.enabled === false || row.disabledSurfaces?.includes(audience) ? [id] : []).sort().join('\n'), [audience, value.actionPolicy]);
    const off = React.useMemo(() => new Set(offKey ? offKey.split('\n') : []), [offKey]);
    const resolveMode = React.useCallback((id: string) => off.has(id) ? undefined : 'allowed' as const, [off]);
    // An Action that Home and the computer refuse for every chosen Session and computer says so where it is picked.
    const limit = value.targets;
    const isOutsideLimit = React.useCallback((id: string) => {
        if (!limit?.sessions.length && !limit?.machines.length) return false;
        const grant = { ...API_TOKEN_FULL_GRANT_V1, targets: limit };
        return ![...limit.machines.slice(0, 1).map(machineId => ({ kind: 'machine' as const, machineId })),
            ...limit.sessions.slice(0, 1).map(sessionId => ({ kind: 'session' as const, sessionId }))]
            .some(target => isApiTokenActionEffectWithinTargetV1(grant, id, target));
    }, [limit]);
    const renderStatus = React.useCallback((id: string) => off.has(id) ? <KeyOffResult actionId={id} />
        : isOutsideLimit(id) ? <ActionPickerFact testID={`api-token-grant-action-result:${id}`}>{t('actionPicker.outsideLimit')}</ActionPickerFact>
        : <ApiTokenActionAccountResult actionId={id} audience={audience} target={targets.get(id)} />, [audience, isOutsideLimit, off, targets]);
    const renderAccountAnswers = React.useCallback((id: string) => <ActionPickerAccountAnswers actionId={id} contributedActions={contributedActions} />,
        [contributedActions]);
    return (
        <>
            {/* Whose plugin Actions are listed: the Machine Settings → Actions shows too. */}
            <MachineAdministrationTargetSelector selection={machines} testIDPrefix="api-token-grant-actions.machine" presentation="chip" />
            <ActionPicker
                testID="api-token-grant-actions-picker"
                catalog={catalog}
                value={selection}
                onChange={setSelection}
                disabled={props.disabled}
                resolveMode={resolveMode}
                renderStatus={renderStatus}
                resultOf={resultOf}
                renderAccountAnswers={renderAccountAnswers}
                renderCategoryMark={renderPluginMark}
                onDetailsOpen={props.onDetailsOpen}
            />
            {selection.families.length + selection.ids.length > 0 ? <SaveAsProfileRow disabled={props.disabled} onPress={saveAsProfile} /> : null}
        </>
    );
});

/** Under the list whatever it shows, and never redrawn by a selection. One line: the sheet it opens says what a profile is for. */
const SaveAsProfileRow = React.memo(function SaveAsProfileRow(props: Readonly<{ disabled?: boolean; onPress: () => void }>) {
    return <Item testID="api-token-grant-save-as-profile" title={t('approvalProfilePage.saveAsTitle')}
        icon={<Icon name="list-checks" />} disabled={props.disabled} onPress={props.onPress} />;
});

/** The Account's tighter answer for one mounted row; a row the key itself has off says only that, reading nothing. */
const ApiTokenActionAccountResult = React.memo(function ApiTokenActionAccountResult(props: Readonly<{
    actionId: string;
    audience: ApiTokenGrantAudience;
    target?: ActionSettingsTargetDefinition;
}>) {
    usePreferredLanguage();
    const answer = useSettingsSelector(
        ({ actionsSettingsV1: settings, scmRemoteConfirmPolicy }) => resolveAccountAnswer({
            settings, actionId: props.actionId as ActionSettingsActionId, targetId: props.audience, target: props.target, scmRemoteConfirmPolicy,
        }).answer,
        ['actionsSettingsV1', 'scmRemoteConfirmPolicy'],
        'apiTokenActionAccountResult',
    );
    if (answer === 'allowed') return null;
    return (
        <ActionPickerFact testID={`api-token-grant-action-result:${props.actionId}`}>
            {t(answer === 'off' ? 'actionPicker.accountOff' : 'actionPicker.accountAsks')}
        </ActionPickerFact>
    );
});

function KeyOffResult(props: Readonly<{ actionId: string }>) {
    return <ActionPickerFact testID={`api-token-grant-action-result:${props.actionId}`}>{t('settingsActions.modes.off')}</ActionPickerFact>;
}

/**
 * Which Automations "Run now" may start. The Account's Automations come from the one store-owned
 * definition window; a chosen Automation that is not in it (deleted, or on a later page) stays
 * listed so it can still be removed.
 */
/** The same identity the Automations list shows: what starts it, then Off when it is turned off. */
function describeGrantAutomation(automation: ReturnType<typeof useAutomations>[number], sessionNames: ReadonlyMap<string, string>): string | null {
    const triggerLabels = automation.triggers.map(trigger => formatAutomationTriggerLabel(
        trigger,
        trigger.kind === 'sessionLifecycle' && trigger.sourceSessionId
            ? sessionNames.get(trigger.sourceSessionId)
            : undefined,
    ));
    const parts = [
        automation.description,
        triggerLabels.join(', '),
        automation.enabled ? null : t('settingsApiTokens.grant.automations.off'),
    ].filter((part): part is string => typeof part === 'string' && part.length > 0);
    return parts.length > 0 ? parts.join(' · ') : null;
}

export const ApiTokenGrantAutomationsPicker = React.memo(function ApiTokenGrantAutomationsPicker(props: GrantPartProps) {
    const automationIds = props.value.automationIds ?? null;
    const automations = useAutomations({ read: automationIds !== null });
    const scope = useActiveServerAccountScope();
    const sourceIds = React.useMemo(() => Array.from(new Set(automations.flatMap(automation => automation.triggers.flatMap(
        trigger => trigger.kind === 'sessionLifecycle' && trigger.sourceSessionId ? [trigger.sourceSessionId] : [],
    )))), [automations]);
    const readsSources = automationIds !== null && sourceIds.length > 0;
    const sourceNames = useApiTokenSessionFacts(readsSources ? scope?.serverId : undefined, sourceIds);
    const isSessionVisible = useSessionRecordingVisibility(readsSources);
    const sessionNames = React.useMemo(() => new Map(sourceNames.flatMap(([sessionId, name]) =>
        isSessionVisible({ sessionId, serverId: scope?.serverId }) ? [[sessionId, name] as const] : [],
    )), [sourceNames, isSessionVisible, scope?.serverId]);
    const pagination = useAutomationDefinitionPagination();
    const listed = React.useMemo(() => new Set(automations.map((automation) => automation.id)), [automations]);
    const unlisted = automationIds ? automationIds.filter((id) => !listed.has(id)) : [];

    return (
        <>
            <ScopeChoice
                testIDPrefix="api-token-grant-automations-scope"
                allTitle={t('settingsApiTokens.grant.automations.any')}
                onlyTitle={t('settingsApiTokens.grant.automations.onlyThese')}
                onlySubtitle={automationIds ? t('settingsApiTokens.grant.selectedCount', { count: automationIds.length }) : null}
                all={automationIds === null}
                disabled={props.disabled}
                onChange={(any) => props.onChange(setApiTokenGrantAnyAutomation(props.value, any))}
            />
            {automationIds ? (
                <ItemGroup
                    title={t('settingsApiTokens.grant.automations.title')}
                    description={t('settingsApiTokens.grant.automations.pickerDescription')}
                >
                    {automations.length === 0 && unlisted.length === 0 ? (
                        <Item title={t('settingsApiTokens.grant.automations.noAutomations')} mode="info" showChevron={false} />
                    ) : null}
                    {automations.map((automation) => (
                        <CheckRow
                            key={automation.id}
                            testID={`api-token-grant-automation:${automation.id}`}
                            title={automation.name || t('settingsApiTokens.grant.automations.unnamed')}
                            subtitle={describeGrantAutomation(automation, sessionNames)}
                            checked={automationIds.includes(automation.id)}
                            disabled={props.disabled}
                            onToggle={() => props.onChange(toggleApiTokenGrantAutomation(props.value, automation.id))}
                        />
                    ))}
                    {unlisted.map((automationId) => (
                        <CheckRow
                            key={automationId}
                            testID={`api-token-grant-automation:${automationId}`}
                            title={t('settingsApiTokens.grant.automations.unknown')}
                            checked
                            disabled={props.disabled}
                            onToggle={() => props.onChange(toggleApiTokenGrantAutomation(props.value, automationId))}
                        />
                    ))}
                    {pagination.hasMore ? (
                        <Item
                            testID="api-token-grant-automations-more"
                            title={pagination.loadMoreFailed
                                ? t('settingsApiTokens.grant.automations.loadMoreFailed')
                                : t('settingsApiTokens.grant.automations.loadMore')}
                            loading={pagination.loadingMore}
                            disabled={props.disabled || pagination.loadingMore}
                            onPress={pagination.requestPage}
                            showChevron={false}
                        />
                    ) : null}
                </ItemGroup>
            ) : null}
        </>
    );
});

export const ApiTokenGrantTargetsPicker = React.memo(function ApiTokenGrantTargetsPicker(props: GrantPartProps) {
    const targets = props.value.targets;
    // Environments are granted where a deployment is set up, not chosen from a list here; the ones this
    // grant named when the picker opened stay listed so they can be kept, removed or put back.
    const [openedEnvironments] = React.useState(() => targets?.environments ?? []);
    const chosen = targets ? targets.sessions.length + targets.machines.length + (targets.environments?.length ?? 0) : 0;

    return (
        <>
            <ScopeChoice
                testIDPrefix="api-token-grant-targets-scope"
                allTitle={t('settingsApiTokens.grant.targets.all')}
                onlyTitle={t('settingsApiTokens.grant.onlyThese')}
                onlySubtitle={targets ? t('settingsApiTokens.grant.selectedCount', { count: chosen }) : null}
                all={targets === null}
                disabled={props.disabled}
                onChange={(all) => props.onChange(setApiTokenGrantAllTargets(props.value, all))}
            />
            {targets ? (
                <ApiTokenGrantSelectedTargets
                    value={props.value}
                    targets={targets}
                    openedEnvironments={openedEnvironments}
                    disabled={props.disabled}
                    onChange={props.onChange}
                />
            ) : null}
        </>
    );
});

/** Mounted only while restricting to specific targets, so "All" never subscribes to machines or sessions. */
const ApiTokenGrantSelectedTargets = React.memo(function ApiTokenGrantSelectedTargets(props: Readonly<{
    value: ApiTokenGrantV1;
    targets: NonNullable<ApiTokenGrantV1['targets']>;
    openedEnvironments: readonly string[];
    disabled?: boolean;
    onChange: GrantPartProps['onChange'];
}>) {
    const { theme } = useUnistyles();
    const styles = stylesheet;
    const { targets } = props;
    const allMachines = useActiveMachineFacts();
    // As in New Session, a removed computer is not offered. One already chosen stays, so it can be taken back.
    const machines = React.useMemo(() => allMachines.filter(machine =>
        isMachineVisibleForLaunchSelection(machine) || targets.machines.includes(machine.id)), [allMachines, targets.machines]);
    const scope = useActiveServerAccountScope();
    const presenceNowMs = useMachinePresenceNowMs(machines);
    useMachineReachabilityRevision(scope != null, scope ?? undefined);
    const sessionFacts = useApiTokenSessionFacts(scope?.serverId, null);
    const [query, setQuery] = React.useState('');
    const isSessionVisible = useSessionRecordingVisibility(true);
    const normalized = query.trim().toLowerCase();
    // The shared machine identity: same-named computers are told apart by host or id, and each row
    // carries the same presence line as every other machine list, so a retired one reads as offline.
    const machineNames = React.useMemo(() => resolveMachineDisplayNames(allMachines), [allMachines]);
    const sessionRows = React.useMemo(() => {
        const selected = new Set(targets.sessions);
        const rows = sessionFacts.flatMap(([id, name, machineId]) => {
            const visible = isSessionVisible({ sessionId: id, serverId: scope?.serverId });
            const wasSelected = selected.delete(id);
            if (!visible && !wasSelected) return [];
            return [{
                id,
                title: visible ? name : t('settings.session'),
                machineName: visible && machineId ? machineNames.get(machineId) ?? null : null,
            }];
        });
        // A saved target can outlive its loaded row. Keep it removable without disclosing any facts about it.
        for (const id of selected) rows.push({ id, title: t('settings.session'), machineName: null });
        return rows;
    }, [isSessionVisible, machineNames, scope?.serverId, sessionFacts, targets.sessions]);
    const visibleSessions = normalized.length === 0
        ? sessionRows
        : sessionRows.filter((row) => `${row.title} ${row.machineName ?? ''}`.toLowerCase().includes(normalized));
    const environmentIds = React.useMemo(
        () => [...new Set([...props.openedEnvironments, ...(targets.environments ?? [])])],
        [props.openedEnvironments, targets.environments],
    );

    return (
        <>
            {environmentIds.length > 0 ? (
                <ItemGroup title={t('settingsApiTokens.grant.targets.environments')} description={t('settingsApiTokens.grant.targets.environmentsDescription')}>
                    {environmentIds.map((environmentId) => (
                        <ApiTokenGrantEnvironmentRow
                            key={environmentId}
                            environmentId={environmentId}
                            checked={targets.environments?.includes(environmentId) ?? false}
                            disabled={props.disabled}
                            onToggle={() => props.onChange(toggleApiTokenGrantTarget(props.value, { kind: 'environment', environmentId }))}
                        />
                    ))}
                </ItemGroup>
            ) : null}
            <ItemGroup title={t('settingsApiTokens.grant.targets.computers')} description={t('settingsApiTokens.grant.targets.computersDescription')}>
                {machines.length === 0 ? (
                    <Item title={t('settingsApiTokens.grant.targets.noComputers')} mode="info" showChevron={false} />
                ) : machines.map((machine) => (
                    <CheckRow
                        key={machine.id}
                        testID={`api-token-grant-machine:${machine.id}`}
                        title={machineNames.get(machine.id) ?? machine.id}
                        subtitle={describeMachinePresenceLine(machine, presenceNowMs, undefined, scope).label}
                        icon={<Icon name="desktop" size={20} color={theme.colors.text.secondary} />}
                        checked={targets.machines.includes(machine.id)}
                        disabled={props.disabled}
                        onToggle={() => props.onChange(toggleApiTokenGrantTarget(props.value, { kind: 'machine', machineId: machine.id }))}
                    />
                ))}
            </ItemGroup>
            <ItemGroup title={t('settingsApiTokens.grant.targets.sessions')}>
                {sessionRows.length > 0 ? (
                    <View style={{ paddingHorizontal: theme.space.s12, paddingTop: theme.space.s12 }}>
                        <CompactSearchField
                            testID="api-token-grant-sessions-search"
                            value={query}
                            onChangeText={setQuery}
                            placeholder={t('settingsApiTokens.grant.targets.searchSessions')}
                            style={styles.search}
                        />
                    </View>
                ) : null}
                {sessionRows.length === 0 ? (
                    <Item title={t('settingsApiTokens.grant.targets.noSessions')} mode="info" showChevron={false} />
                ) : visibleSessions.length === 0 ? (
                    <Item title={t('settingsApiTokens.grant.targets.noSessionMatches', { query: query.trim() })} mode="info" showChevron={false} />
                ) : visibleSessions.map((row) => (
                    <CheckRow
                        key={row.id}
                        testID={`api-token-grant-session:${row.id}`}
                        title={row.title}
                        subtitle={row.machineName}
                        checked={targets.sessions.includes(row.id)}
                        disabled={props.disabled}
                        onToggle={() => props.onChange(toggleApiTokenGrantTarget(props.value, { kind: 'session', sessionId: row.id }))}
                    />
                ))}
            </ItemGroup>
        </>
    );
});

/** One Environment the grant names, by its name once read (the same mark the Environments list uses). */
function ApiTokenGrantEnvironmentRow(props: Readonly<{
    environmentId: string;
    checked: boolean;
    disabled?: boolean;
    onToggle: () => void;
}>) {
    const { theme } = useUnistyles();
    const environment = useApiTokenGrantEnvironmentName(props.environmentId);
    return (
        <CheckRow
            testID={`api-token-grant-environment:${props.environmentId}`}
            title={environment.name
                ?? (environment.settled
                    ? t('settingsApiTokens.grant.targets.unknownEnvironment')
                    : t('settingsApiTokens.summary.environments', { count: 1 }))}
            icon={<Icon name="hard-drives" size={20} color={theme.colors.text.secondary} />}
            checked={props.checked}
            disabled={props.disabled}
            onToggle={props.onToggle}
        />
    );
}

const NOOP = () => {};

/** The models this credential may use. Their list searches and scrolls itself: it fills the height its container gives it. */
export const ApiTokenGrantModelsPicker = React.memo(function ApiTokenGrantModelsPicker(props: GrantPartProps) {
    const styles = stylesheet;
    const column = useLayoutMaxWidthStyle();
    const { value, onChange, disabled } = props;
    const models = value.models;
    const agents = useApiTokenGrantModelAgents(models);
    const machine = useApiTokenGrantModelMachine(value.create?.machineId ?? null);
    const [optionsByAgent, setOptionsByAgent] = React.useState<ReadonlyMap<string, readonly ApiTokenGrantModelOption[]>>(() => new Map());
    const publishOptions = React.useCallback((agentTargetKey: string, options: readonly ApiTokenGrantModelOption[]) => {
        setOptionsByAgent((current) => new Map(current).set(agentTargetKey, options));
    }, []);
    const selection = React.useMemo(() => ({ kind: 'multiple' as const, selectedIds: new Set((models ?? []).map(apiTokenGrantModelKey)) }), [models]);
    const refsByKey = React.useMemo(() => new Map(
        [...optionsByAgent.values()].flatMap((options) => options.map((model) => [model.key, model.ref] as const)),
    ), [optionsByAgent]);
    const rootStep = React.useMemo<SelectionListStep>(() => ({
        id: 'models',
        inputPlaceholder: t('modelPickerOverlay.searchPlaceholder'),
        ...(refsByKey.size === 0 ? { emptyStateLabel: t('settingsApiTokens.grant.models.noModels') } : {}),
        virtualization: 'force',
        sections: agents.flatMap((agent) => {
            const options = optionsByAgent.get(agent.agentTargetKey) ?? [];
            return options.length === 0 ? [] : [{
                kind: 'static' as const,
                id: agent.agentTargetKey,
                title: agent.title,
                options: options.map((model) => ({
                    id: model.key,
                    testID: `api-token-grant-model:${model.ref.modelId}`,
                    label: model.name,
                    subtitle: model.description ?? undefined,
                    searchText: model.ref.modelId,
                    disabled,
                })),
            }];
        }),
    }), [agents, disabled, optionsByAgent, refsByKey]);
    const toggle = useEventCallback((key: string) => {
        const ref = refsByKey.get(key);
        if (ref && !disabled) onChange(toggleApiTokenGrantModel(value, ref));
    });

    return (
        <View style={models ? styles.filling : undefined}>
            <ScopeChoice
                testIDPrefix="api-token-grant-models-scope"
                allTitle={t('settingsApiTokens.grant.models.any')}
                onlyTitle={t('settingsApiTokens.grant.models.onlyThese')}
                onlySubtitle={models ? t('settingsApiTokens.grant.selectedCount', { count: models.length }) : null}
                description={models ? t('settingsApiTokens.grant.models.pickerDescription') : undefined}
                all={models === null}
                disabled={disabled}
                onChange={(any) => onChange(setApiTokenGrantAnyModel(value, any))}
            />
            {models ? (
                <>
                    {agents.map((agent) => (
                        <ApiTokenGrantAgentModelsReader
                            key={agent.agentTargetKey}
                            agent={agent}
                            machineId={machine.machineId}
                            serverId={machine.serverId}
                            accountAddressAvailable={machine.accountAddressAvailable}
                            granted={models}
                            onOptions={publishOptions}
                        />
                    ))}
                    <View style={[styles.filling, styles.pageColumn, column]}>
                        <SelectionList
                            testID="api-token-grant-models-list"
                            inputTestID="api-token-grant-models-search"
                            rootStep={rootStep}
                            selection={selection}
                            selectionMark="checkbox"
                            onSelect={toggle}
                            onRequestClose={NOOP}
                            fillAvailableSpace
                            keyboardHintsEnabled={false}
                            autoFocusInputOnWeb={false}
                            listAccessibilityLabel={t('settingsApiTokens.grant.models.title')}
                        />
                    </View>
                </>
            ) : null}
        </View>
    );
});

/**
 * Reads one Agent's choosable models for the list: its native catalog models and the provider-connected models the
 * provider-model projection reports for it (full provider-bound refs). Mounted only while the list is open, so the
 * projection is read on demand.
 */
function ApiTokenGrantAgentModelsReader(props: Readonly<{
    agent: ApiTokenGrantModelAgent;
    machineId: string | null;
    serverId: string | null;
    accountAddressAvailable: boolean;
    granted: ApiTokenGrantV1['models'];
    onOptions: (agentTargetKey: string, options: readonly ApiTokenGrantModelOption[]) => void;
}>) {
    const { agent, granted, onOptions } = props;
    const source = {
        agentTargetKey: agent.agentTargetKey,
        machineId: agent.entry ? props.machineId : null,
        serverId: props.serverId,
        accountAddressAvailable: props.accountAddressAvailable,
    };
    const providerGroups = useApiTokenGrantProviderModelGroups(source);
    const resolvedNativeModels = useApiTokenGrantNativeModels(source);
    const options = React.useMemo(() => buildApiTokenGrantModelOptions({
        agentTargetKey: agent.agentTargetKey,
        nativeModels: resolvedNativeModels ?? agent.nativeModels,
        providerGroups,
        granted,
    }), [agent, granted, providerGroups, resolvedNativeModels]);
    React.useLayoutEffect(() => onOptions(agent.agentTargetKey, options), [agent.agentTargetKey, onOptions, options]);
    return null;
}
