import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import {
    HappierChoiceField, HappierField, HappierPageRowFieldLayoutContext, HappierPageSectionContext,
    type HappierPageRowFieldLayout, type HappierPageSection,
} from '@happier-dev/plugin-ui/presentation';

import type {
    PluginConfigurationSettingFieldV2,
} from '@happier-dev/protocol/plugins/contributions/settings';
import type {
    PluginJsonValueV2,
} from '@happier-dev/protocol/plugins/contributions/jsonSchema';
import type { JsonValue } from '@happier-dev/protocol/json/strictJsonValue';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import type { DropdownMenuItem } from '@/components/ui/forms/dropdown/DropdownMenu';
import { Item } from '@/components/ui/lists/Item';
import { usePageListInsets } from '@/components/ui/lists/listPresentation';
import { SectionContentRow } from '@/components/ui/lists/SectionContentRow';
import { SchemaFieldControl } from '@/components/settings/schemaFields/SchemaFieldControl';
import { ConnectedServiceSetupFlowActions } from '../setup/ConnectedServiceSetupFlowBody';
import { ConnectedAccountAdvancedFields } from './ConnectedAccountAdvancedFields';
import { ConnectedAccountGuide, type ConnectedAccountGuideContent } from './ConnectedAccountGuide';
import { ConnectedAccountFormSection } from './ConnectedAccountFormSection';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';
import { stableJsonStringify } from '@/utils/json/stableJsonStringify';

import {
    buildConnectedAccountConfigurationSubmission,
    createConnectedAccountConfigurationDraft,
    listConnectedAccountConfigurationOptions,
    resolveConnectedAccountConfigurationControl,
    type ConnectedAccountConfigurationDraft,
} from './connectedAccountConfigurationDraft';
import { resolveProjectedLocalizedText } from '@/components/plugins/surfaces/resolvePluginDisplayString';
import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import {
    connectedAccountFieldErrorId,
    useConnectedAccountInvalidFieldFocus,
} from './useConnectedAccountInvalidFieldFocus';
import { useConnectedAccountDraftNavigationGuard } from './useConnectedAccountDraftNavigationGuard';
import type { ActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import type { ConnectedAccountConfigurationSecretSelections } from './connectedAccountConfigurationDraft';
import { ConnectedAccountConfigurationSecretField, ConnectedAccountConfigurationSecretRemove } from './ConnectedAccountConfigurationSecretField';

const stylesheet = StyleSheet.create((theme) => ({
    description: {
        color: theme.colors.text.secondary,
        ...Typography.variant('body'),
        marginBottom: theme.space.s8,
    },
    inlineSecret: {
        alignItems: 'stretch',
        gap: theme.space.s8,
    },
    removeSecret: {
        alignSelf: 'flex-end',
    },
    panelActions: {
        paddingTop: theme.space.s16,
    },
    actions: {
        alignItems: 'flex-end',
        paddingHorizontal: theme.space.s16,
        paddingVertical: theme.space.s12,
    },
}));

function compareFields(
    left: PluginConfigurationSettingFieldV2,
    right: PluginConfigurationSettingFieldV2,
): number {
    const leftOrder = left.presentation?.order ?? Number.POSITIVE_INFINITY;
    const rightOrder = right.presentation?.order ?? Number.POSITIVE_INFINITY;
    if (leftOrder !== rightOrder) return leftOrder - rightOrder;
    return left.id.localeCompare(right.id);
}

/** A select in the sheet spans its line, as the text fields above and below it do. */
const SHEET_FIELD_LAYOUT: HappierPageRowFieldLayout = Object.freeze({ maxWidthPx: null, stacked: true });
/** The rows of a choice in the sheet start on the edge of the fields around them. */
const SHEET_CHOICE_ROWS: HappierPageSection = { rowDividerColor: 'transparent', rowInsetPx: 0 };

function ConfigurationSelectField(props: Readonly<{
    field: PluginConfigurationSettingFieldV2;
    value: unknown;
    disabled: boolean;
    invalid: boolean;
    errorId: string;
    localize?: (value: Parameters<typeof resolveProjectedLocalizedText>[0]) => string;
    registerTarget: (fieldId: string) => (target: React.ComponentRef<typeof View> | null) => void;
    onChange: (value: PluginJsonValueV2) => void;
    /** In a flow sheet: the stacked field its neighbours are (label over the box), not a settings row (REREVIEW-E-1208 #9). */
    sheetTheme?: ReturnType<typeof usePluginUiTheme>;
}>) {
    const [open, setOpen] = React.useState(false);
    const options = listConnectedAccountConfigurationOptions(props.field);
    const items = React.useMemo<DropdownMenuItem[]>(() => options.map((option) => ({
        id: JSON.stringify(option.value),
        title: resolveProjectedLocalizedText(option.title, props.localize),
        subtitle: resolveProjectedLocalizedText(option.description, props.localize) || undefined,
    })), [options, props.localize]);
    if (props.sheetTheme) {
        const title = resolveProjectedLocalizedText(props.field.title, props.localize);
        const description = resolveProjectedLocalizedText(props.field.description, props.localize);
        return (
            <View ref={props.registerTarget(props.field.id)}>
                <HappierField theme={props.sheetTheme} label={title} description={description || undefined}>
                    <HappierPageRowFieldLayoutContext.Provider value={SHEET_FIELD_LAYOUT}>
                    <HappierChoiceField<string> label={title} theme={props.sheetTheme} disabled={props.disabled}
                        testID={`connected-account-configuration:${props.field.id}`}
                        value={props.value === undefined ? undefined : JSON.stringify(props.value)}
                        options={options.map((option) => ({ value: JSON.stringify(option.value),
                            label: resolveProjectedLocalizedText(option.title, props.localize),
                            description: resolveProjectedLocalizedText(option.description, props.localize) || undefined }))}
                        onChange={(next) => {
                            const option = options.find((candidate) => JSON.stringify(candidate.value) === next);
                            if (option && !props.disabled) props.onChange(option.value);
                        }} />
                    </HappierPageRowFieldLayoutContext.Provider>
                </HappierField>
                {props.invalid ? (
                    <Text testID={props.errorId} nativeID={props.errorId} accessibilityRole="alert" accessibilityLiveRegion="assertive">
                        {t('connectedServices.account.configurationInvalid')}
                    </Text>
                ) : null}
            </View>
        );
    }
    const selectedId = props.value === undefined ? null : JSON.stringify(props.value);
    const title = resolveProjectedLocalizedText(props.field.title, props.localize);
    return (
        <View ref={props.registerTarget(props.field.id)}>
            <SchemaFieldControl
                control="select"
                inputProps={{
                    testID: `connected-account-configuration:${props.field.id}`,
                    open,
                    onOpenChange: setOpen,
                    selectedId,
                    variant: 'selectable',
                    search: false,
                    showCategoryTitles: false,
                    matchTriggerWidth: true,
                    connectToTrigger: true,
                    itemTrigger: {
                        title,
                        subtitle: resolveProjectedLocalizedText(props.field.description, props.localize) || undefined,
                        itemProps: {
                            subtitleLines: 0,
                            accessibilityLabel: props.invalid
                                ? `${title}: ${t('connectedServices.account.configurationInvalid')}`
                                : title,
                        },
                    },
                    items,
                    onSelect: (itemId) => {
                        const option = options.find((candidate) => JSON.stringify(candidate.value) === itemId);
                        if (!option || props.disabled) return;
                        props.onChange(option.value);
                        setOpen(false);
                    },
                }}
            />
            {props.invalid ? (
                <Text
                    testID={props.errorId}
                    nativeID={props.errorId}
                    accessibilityRole="alert"
                    accessibilityLiveRegion="assertive"
                >
                    {t('connectedServices.account.configurationInvalid')}
                </Text>
            ) : null}
        </View>
    );
}

export type ConnectedAccountConfigurationFormProps = Readonly<{
    title: string;
    /** Inside the new-account draft, whose row already names the sign-in method. */
    embedded?: boolean;
    localize?: (value: Parameters<typeof resolveProjectedLocalizedText>[0]) => string;
    fields: readonly PluginConfigurationSettingFieldV2[];
    values: Readonly<Record<string, JsonValue>>;
    configuredSecretFieldIds: readonly string[];
    allowInlineSecretRemoval?: boolean;
    /** Service-only reference mode. Account and attempt forms retain live inline input. */
    secretRefs?: Readonly<Record<string, string>>;
    accountLifetime?: ActiveServerAccountScopeLifetime;
    saving: boolean;
    navigation?: unknown;
    /** In a setup panel: Cancel (local) in the flow's footer. */
    onCancel?: () => void;
    /** How to get the values of the fields it explains (an own OAuth client); shown just before `guideFieldId`. */
    guide?: ConnectedAccountGuideContent;
    guideFieldId?: string;
    /** What saving asks of the person, said before they save. */
    saveNotice?: string;
    onSubmit(input: Readonly<{
        values: Readonly<Record<string, PluginJsonValueV2>>;
        secretValues: Readonly<Record<string, string | null>>;
        selectedSecrets?: ConnectedAccountConfigurationSecretSelections;
    }>): Promise<boolean | void> | boolean | void;
}>;

/** The fields a person can see and fill; hidden ones are the runtime's own (a registered client, a deferred choice). */
export function displayedConnectedAccountConfigurationFields<TField extends Readonly<{ presentation?: Readonly<{ hidden?: boolean }> }>>(
    fields: readonly TField[],
): readonly TField[] {
    return fields.filter((field) => field.presentation?.hidden !== true);
}

export type ConnectedAccountConfigurationSubmission = Parameters<ConnectedAccountConfigurationFormProps['onSubmit']>[0];
export type ConnectedAccountConfigurationFieldsProps = Pick<ConnectedAccountConfigurationFormProps,
    'embedded' | 'localize' | 'fields' | 'values' | 'configuredSecretFieldIds' | 'allowInlineSecretRemoval' | 'secretRefs' | 'accountLifetime' | 'saving'
    | 'guide' | 'guideFieldId'>;

/** Shared controls and parsing for a standalone settings draft or one manual sign-in draft. */
export function useConnectedAccountConfigurationFields(
    props: ConnectedAccountConfigurationFieldsProps,
) {
    const styles = stylesheet;
    const inSheet = usePageListInsets() === 'contained';
    const { theme } = useUnistyles();
    const pluginTheme = usePluginUiTheme(theme);
    const basisKey = React.useMemo(() => stableJsonStringify([props.fields, props.values]), [props.fields, props.values]);
    const [basis, setBasis] = React.useState(() => ({ key: basisKey, fields: props.fields,
        initialDraft: createConnectedAccountConfigurationDraft({ fields: props.fields, values: props.values }) }));
    const [draft, setDraft] = React.useState<ConnectedAccountConfigurationDraft>(() => (
        basis.initialDraft
    ));
    // A provider can stage a value or turn a field into offered choices mid sign-in. A field the
    // person has not edited takes the owner's new value or new control; anything else stays as drafted.
    if (basis.key !== basisKey) {
        const nextInitialDraft = createConnectedAccountConfigurationDraft({ fields: props.fields, values: props.values });
        const previousControls = new Map(basis.fields.map(field => [field.id, resolveConnectedAccountConfigurationControl(field)]));
        const initial: Record<string, unknown> = {};
        const rebased: Record<string, unknown> = {};
        for (const field of props.fields) {
            const known = previousControls.has(field.id);
            const edited = JSON.stringify(draft[field.id]) !== JSON.stringify(basis.initialDraft[field.id]);
            const ownerChanged = !known || Object.hasOwn(props.values, field.id)
                || previousControls.get(field.id) !== resolveConnectedAccountConfigurationControl(field);
            const follows = !edited && ownerChanged;
            initial[field.id] = follows ? nextInitialDraft[field.id] : basis.initialDraft[field.id];
            rebased[field.id] = follows ? nextInitialDraft[field.id] : draft[field.id];
        }
        setBasis({ key: basisKey, fields: props.fields, initialDraft: initial });
        setDraft(rebased);
    }
    const initialDraft = basis.initialDraft;
    const [invalidFieldIds, setInvalidFieldIds] = React.useState<readonly string[]>([]);
    const [selectedSecrets, setSelectedSecrets] = React.useState<ConnectedAccountConfigurationSecretSelections>({});

    const fields = React.useMemo(
        () => [...displayedConnectedAccountConfigurationFields(props.fields)].sort(compareFields),
        [props.fields],
    );
    const updateDraft = React.useCallback((fieldId: string, value: unknown) => {
        setDraft((current) => ({ ...current, [fieldId]: value }));
        setInvalidFieldIds((current) => current.filter((id) => id !== fieldId));
    }, []);
    const validate = React.useCallback((): ConnectedAccountConfigurationSubmission | null => {
        const submission = buildConnectedAccountConfigurationSubmission({
            fields: props.fields,
            draft,
            configuredSecretFieldIds: props.configuredSecretFieldIds,
            secretRefs: props.secretRefs,
            selectedSecrets,
        });
        if (!submission.ok) {
            const invalidIds = new Set([
                ...submission.missingFieldIds,
                ...submission.invalidFieldIds,
            ]);
            setInvalidFieldIds(fields
                .filter((field) => invalidIds.has(field.id))
                .map((field) => field.id));
            return null;
        }
        return {
            values: submission.values,
            secretValues: submission.secretValues,
            ...(submission.selectedSecrets === undefined ? {} : { selectedSecrets: submission.selectedSecrets }),
        };
    }, [draft, fields, props, selectedSecrets]);
    const discardDraft = React.useCallback(() => {
        setDraft(initialDraft);
        setInvalidFieldIds([]);
        setSelectedSecrets({});
    }, [initialDraft]);
    const isDirty = React.useMemo(() => Object.keys(selectedSecrets).length > 0 || props.fields.some((field) => (
        JSON.stringify(draft[field.id]) !== JSON.stringify(initialDraft[field.id])
    )), [draft, initialDraft, props.fields, selectedSecrets]);
    const registerInvalidFieldTarget = useConnectedAccountInvalidFieldFocus({
        invalidFieldIds,
        announcement: t('connectedServices.account.configurationInvalid'),
    });

    const basicFields = fields.filter((field) => field.presentation?.advanced !== true);
    const advancedFields = fields.filter((field) => field.presentation?.advanced === true);
    // The guide travels with the field it explains: in the open, or inside Advanced when that field is folded.
    const renderFieldRow = (field: PluginConfigurationSettingFieldV2) => props.guide && field.id === props.guideFieldId
        ? <React.Fragment key={field.id}><SectionContentRow showDivider={false}><ConnectedAccountGuide guide={props.guide} /></SectionContentRow>{renderFieldControl(field)}</React.Fragment>
        : renderFieldControl(field);
    const renderFieldControl = (field: PluginConfigurationSettingFieldV2) => {
        const control = resolveConnectedAccountConfigurationControl(field);
        const title = resolveProjectedLocalizedText(field.title, props.localize);
        const description = resolveProjectedLocalizedText(field.description, props.localize);
        const disabled = props.saving;
        const invalid = invalidFieldIds.includes(field.id);
        const errorId = connectedAccountFieldErrorId(
            'connected-account-configuration',
            field.id,
        );
        if (field.secret === true && props.secretRefs !== undefined) {
            const selection = selectedSecrets[field.id];
            return <ConnectedAccountConfigurationSecretField
                key={field.id}
                fieldId={field.id}
                title={title}
                description={description}
                secretRef={selection === undefined ? props.secretRefs[field.id] ?? null : selection?.ref ?? null}
                selection={selection}
                accountLifetime={props.accountLifetime}
                disabled={disabled}
                invalid={invalid}
                errorId={errorId}
                registerTarget={registerInvalidFieldTarget}
                onChange={(next) => {
                    setSelectedSecrets(current => ({ ...current, [field.id]: next }));
                    setInvalidFieldIds(current => current.filter(id => id !== field.id));
                }}
            />;
        }
        if (control === 'switch') {
            const value = draft[field.id] === true;
            return (
                <View
                    key={field.id}
                    ref={registerInvalidFieldTarget(field.id)}
                >
                    <Item
                        title={title}
                        subtitle={description || undefined}
                        rightElement={(
                            <SchemaFieldControl
                                control="switch"
                                inputProps={{
                                    testID: `connected-account-configuration:${field.id}`,
                                    nativeID: `connected-account-configuration:${field.id}`,
                                    value,
                                    disabled,
                                    accessibilityLabel: invalid
                                        ? `${title}: ${t('connectedServices.account.configurationInvalid')}`
                                        : title,
                                    accessibilityHint: invalid
                                        ? t('connectedServices.account.configurationInvalid')
                                        : description || undefined,
                                    onValueChange: (next) => updateDraft(field.id, next),
                                }}
                            />
                        )}
                        rightElementOutsidePressable
                        showChevron={false}
                        disabled={disabled}
                        onPress={() => updateDraft(field.id, !value)}
                    />
                    {invalid ? (
                        <Text
                            testID={errorId}
                            nativeID={errorId}
                            accessibilityRole="alert"
                            accessibilityLiveRegion="assertive"
                            style={styles.description}
                        >
                            {t('connectedServices.account.configurationInvalid')}
                        </Text>
                    ) : null}
                </View>
            );
        }
        if (control === 'select') {
            return (
                <ConfigurationSelectField
                    key={field.id}
                    field={field}
                    localize={props.localize}
                    value={draft[field.id]}
                    disabled={disabled}
                    invalid={invalid}
                    errorId={errorId}
                    registerTarget={registerInvalidFieldTarget}
                    onChange={(value) => updateDraft(field.id, value)}
                    {...(inSheet ? { sheetTheme: pluginTheme } : {})}
                />
            );
        }
        if (control === 'multiSelect') {
            const options = listConnectedAccountConfigurationOptions(field);
            const rawSelectedValues = draft[field.id];
            const selectedValues: readonly PluginJsonValueV2[] = Array.isArray(rawSelectedValues)
                ? rawSelectedValues as PluginJsonValueV2[]
                : [];
            const selectedIds = new Set(selectedValues.map((value) => JSON.stringify(value)));
            const choices = (
                <SchemaFieldControl
                    control="multiSelect"
                    options={options.map(option => {
                        const id = JSON.stringify(option.value);
                        const optionTitle = resolveProjectedLocalizedText(option.title, props.localize);
                        return {
                            id,
                            title: optionTitle,
                            subtitle: resolveProjectedLocalizedText(option.description, props.localize) || undefined,
                            testID: `connected-account-configuration:${field.id}:${id}`,
                            accessibilityLabel: invalid
                                ? `${optionTitle}: ${t('connectedServices.account.configurationInvalid')}`
                                : optionTitle,
                            accessibilityHint: invalid ? t('connectedServices.account.configurationInvalid') : undefined,
                        };
                    })}
                    selectedIds={selectedIds}
                    disabled={disabled}
                    onToggle={optionId => {
                        const option = options.find(candidate => JSON.stringify(candidate.value) === optionId)!;
                        updateDraft(field.id, selectedIds.has(optionId)
                            ? selectedValues.filter(value => JSON.stringify(value) !== optionId)
                            : [...selectedValues, option.value]);
                    }}
                />
            );
            return (
                <View
                    key={field.id}
                    ref={registerInvalidFieldTarget(field.id)}
                >
                    {inSheet ? (
                        <HappierField theme={pluginTheme} label={title} description={description || undefined}>
                            <HappierPageSectionContext.Provider value={SHEET_CHOICE_ROWS}>{choices}</HappierPageSectionContext.Provider>
                        </HappierField>
                    ) : choices}
                    {invalid ? (
                        <Text
                            testID={errorId}
                            nativeID={errorId}
                            accessibilityRole="alert"
                            accessibilityLiveRegion="assertive"
                            style={styles.description}
                        >
                            {t('connectedServices.account.configurationInvalid')}
                        </Text>
                    ) : null}
                </View>
            );
        }
        const multiline = control === 'textarea' || control === 'json';
        const fieldDraft = draft[field.id];
        const text = typeof fieldDraft === 'string' ? fieldDraft : '';
        const problem = invalid
            ? t(text.trim() === '' ? 'pluginRuntime.requiredFieldMissing' : 'connectedServices.account.configurationInvalid')
            : null;
        const removingSecret = field.secret === true && fieldDraft === null;
        const supportsRemoval = props.allowInlineSecretRemoval && field.secret === true && field.required !== true
            && props.configuredSecretFieldIds.includes(field.id);
        const input = (
            <SchemaFieldControl
                control="text"
                inputProps={{
                    testID: `connected-account-configuration:${field.id}`,
                    ref: registerInvalidFieldTarget(field.id),
                    accessibilityLabel: problem ? `${title}: ${problem}` : title,
                    error: problem,
                    value: text,
                    onChangeText: (value) => updateDraft(field.id, value),
                    editable: !disabled,
                    secureTextEntry: field.secret === true,
                    multiline,
                    monospace: control === 'json',
                    placeholder: removingSecret
                        ? t('common.notProvided')
                        : resolveProjectedLocalizedText(field.presentation?.placeholder, props.localize),
                    accessibilityHint: removingSecret ? t('common.notProvided') : undefined,
                }}
            />
        );
        const editor = supportsRemoval ? (
            <View style={styles.inlineSecret}>
                {input}
                {!removingSecret ? (
                    <View style={styles.removeSecret}>
                        <ConnectedAccountConfigurationSecretRemove
                            testID={`connected-account-configuration:${field.id}:clear`}
                            disabled={disabled}
                            onPress={() => updateDraft(field.id, null)}
                        />
                    </View>
                ) : null}
            </View>
        ) : input;
        return inSheet ? (
            <HappierField key={field.id} theme={pluginTheme} label={title} description={description || undefined}
                aside={field.required === true ? undefined : t('common.optional')}>
                {editor}
            </HappierField>
        ) : (
            <Item
                key={field.id}
                title={title}
                subtitle={description || undefined}
                subtitleLines={0}
                mode="info"
                showChevron={false}
                accessoryLayout={multiline || props.embedded ? 'stacked' : 'adaptive'}
                rightElement={editor}
            />
        );
    };
    return {
        validate,
        discardDraft,
        isDirty,
        hasInvalidFields: invalidFieldIds.length > 0,
        basicContent: basicFields.map(renderFieldRow),
        advancedContent: advancedFields.length > 0 ? (
            <ConnectedAccountAdvancedFields
                key="advanced"
                count={advancedFields.length}
                hasValue={advancedFields.some((field) => initialDraft[field.id] !== undefined && initialDraft[field.id] !== '')}
                required={advancedFields.some((field) => field.required === true)}
                invalid={advancedFields.some((field) => invalidFieldIds.includes(field.id))}
            >
                {advancedFields.map(renderFieldRow)}
            </ConnectedAccountAdvancedFields>
        ) : null,
    };
}

/** The controller's target/revision key owns retirement; refreshes keep this draft. */
export const ConnectedAccountConfigurationForm = React.memo(function ConnectedAccountConfigurationForm(
    props: ConnectedAccountConfigurationFormProps,
) {
    const styles = stylesheet;
    const configuration = useConnectedAccountConfigurationFields(props);
    const submit = async () => {
        const submission = configuration.validate();
        return submission !== null && await props.onSubmit(submission) !== false;
    };
    useConnectedAccountDraftNavigationGuard({
        navigation: props.navigation,
        isDirty: configuration.isDirty,
        onDiscard: configuration.discardDraft,
        onSave: submit,
        tag: 'ConnectedAccountConfigurationForm',
    });
    return (
        <ConnectedAccountFormSection
            embedded={props.embedded}
            title={props.embedded ? undefined : props.title}
            description={configuration.hasInvalidFields ? t('connectedServices.account.configurationInvalid') : props.saveNotice}
        >
            {configuration.basicContent}
            {configuration.advancedContent}
            {props.embedded ? (
                // Inside a sign-in this step leads on to the next one, with the flow's own footer.
                <View style={styles.panelActions}>
                    <ConnectedServiceSetupFlowActions
                        onCancel={props.onCancel}
                        primary={{
                            testID: 'connected-account-configuration:save',
                            label: t('common.continue'),
                            disabled: props.saving,
                            loading: props.saving,
                            onPress: () => void submit(),
                        }}
                    />
                </View>
            ) : (
                <View style={styles.actions}>
                    <RoundButton
                        testID="connected-account-configuration:save"
                        size="normal"
                        title={t('common.save')}
                        disabled={props.saving}
                        loading={props.saving}
                        onPress={() => void submit()}
                    />
                </View>
            )}
        </ConnectedAccountFormSection>
    );
});
