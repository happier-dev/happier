import * as React from 'react';
import { Platform, View } from 'react-native';
import { readSecretDocumentSummary } from './readSecretDocumentSummary';
import { HappierField, HappierSegmentedChoice } from '@happier-dev/plugin-ui/presentation';
import { useHappierSegmentedChoiceColors, usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { useUnistyles } from 'react-native-unistyles';
import { ConnectedServiceSetupFooterSlot } from '../setup/ConnectedServiceSetupFlowBody';
import { StyleSheet } from 'react-native-unistyles';

import type { PluginSettingFieldV2 } from '@happier-dev/protocol/plugins/contributions/settings';
import { compilePluginJsonSchema, isValidPluginJsonSchemaValue } from '@happier-dev/protocol/plugins/actions/json-schema-validation';
import type { SharedSavedSecretReferenceSelectionV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import type { ActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';

import { ConnectedServiceSetupFlowActions } from '../setup/ConnectedServiceSetupFlowBody';
import { ConnectedAccountAdvancedFields } from './ConnectedAccountAdvancedFields';
import { ConnectedAccountConfigurationSecretField } from './ConnectedAccountConfigurationSecretField';
import { ConnectedAccountFormSection } from './ConnectedAccountFormSection';
import { ConnectedAccountGuide, ConnectedAccountGuideLink, type ConnectedAccountGuideContent } from './ConnectedAccountGuide';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { FieldInlineIconActions, FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { SchemaFieldControl } from '@/components/settings/schemaFields/SchemaFieldControl';
import { useHasOwnedSavedSecretReference } from '@/components/secrets/useSavedSecretCatalog';
import { buildActionRowAccessibilityLabel } from '@/components/ui/lists/actionRowAccessibility';
import { Item } from '@/components/ui/lists/Item';
import { usePageListInsets } from '@/components/ui/lists/listPresentation';
import { SectionContentRow } from '@/components/ui/lists/SectionContentRow';
import { t } from '@/text';
import { stableJsonStringify } from '@/utils/json/stableJsonStringify';
import { resolveProjectedLocalizedText } from '@/components/plugins/surfaces/resolvePluginDisplayString';

import { useConnectedAccountInvalidFieldFocus } from './useConnectedAccountInvalidFieldFocus';
import { useConnectedAccountDraftNavigationGuard } from './useConnectedAccountDraftNavigationGuard';
import { createConnectedAccountConfigurationDraft } from './connectedAccountConfigurationDraft';
import {
    useConnectedAccountConfigurationFields,
    type ConnectedAccountConfigurationFieldsProps,
    type ConnectedAccountConfigurationSubmission,
} from './ConnectedAccountConfigurationForm';

const EMPTY_CONFIGURATION = { fields: [], values: {}, configuredSecretFieldIds: [] } as const;

const stylesheet = StyleSheet.create((theme) => ({
    field: { width: '100%', gap: theme.space.s4 },
    billing: { paddingHorizontal: theme.space.s16, paddingTop: theme.space.s8 },
    note: {  ...Typography.variant('meta'),  color: theme.colors.text.secondary },
    lead: { ...Typography.variant('body'), color: theme.colors.text.secondary },
}));

type ManualAuthenticationField =
    & Omit<PluginSettingFieldV2, 'secret'>
    & Readonly<{ secret?: boolean }>;

function readFixedManualFieldDefault(field: ManualAuthenticationField): string | undefined {
    if (field.secret === true || field.schema.type !== 'string' || typeof field.default !== 'string') return undefined;
    const values = field.schema.enum;
    return values?.length === 1 && values[0] === field.default ? field.default : undefined;
}

function compareFields(left: ManualAuthenticationField, right: ManualAuthenticationField): number {
    const leftOrder = left.presentation?.order ?? Number.POSITIVE_INFINITY;
    const rightOrder = right.presentation?.order ?? Number.POSITIVE_INFINITY;
    if (leftOrder !== rightOrder) return leftOrder - rightOrder;
    return left.id.localeCompare(right.id);
}

type ConnectedAccountManualDraft = Readonly<{
    fields: Readonly<Record<string, string>>;
    selectedSecrets?: Readonly<Record<string, SharedSavedSecretReferenceSelectionV1>>;
    displayName?: string;
}>;

type ConnectedAccountManualFormProps = Readonly<{
    title: string;
    /** One line saying what this way of connecting does, before anything to fill in (an import's "copies the login on…"). */
    lead?: string;
    /** Inside the new-account draft, whose row already names the sign-in method. */
    embedded?: boolean;
    localize?: (value: Parameters<typeof resolveProjectedLocalizedText>[0]) => string;
    fields: readonly ManualAuthenticationField[];
    initialDraft?: Readonly<ConnectedAccountManualDraft & { descriptorFields: readonly ManualAuthenticationField[] }>;
    accountLifetime?: ActiveServerAccountScopeLifetime;
    configuration?: Omit<ConnectedAccountConfigurationFieldsProps, 'saving' | 'embedded' | 'localize'>;
    /**
     * The manual mode's `setup` guide to creating the credential, presentation only: the
     * daemon descriptor still owns validation. `steps` lead the form, the console link closes them.
     */
    guided?: ConnectedAccountGuideContent & Readonly<{
        billingNote?: string;
        shapeHint?: string;
    }>;
    submitLabel?: string;
    submitting: boolean;
    navigation?: unknown;
    /** In a setup panel: a compact footer with Cancel (local) beside Continue. */
    onCancel?: () => void;
    /** Why the last submission failed, shown above the submit button; `resubmit` sends the values on screen again. */
    renderFailure?: (resubmit: () => void) => React.ReactNode;
    /** Values on screen, for a host that takes the form away while its Machine is gone and shows it again. */
    onDraftChange?: (draft: ConnectedAccountManualDraft) => void;
    onSubmit(input: Readonly<ConnectedAccountManualDraft & {
        configuration?: ConnectedAccountConfigurationSubmission;
    }>): Promise<boolean | void> | boolean | void;
}>;

function ManualChoiceField(props: Readonly<{
    field: ManualAuthenticationField;
    value: string;
    disabled: boolean;
    error: string | null;
    localize: ConnectedAccountManualFormProps['localize'];
    focusTarget: React.ComponentProps<typeof Item>['pressableRef'];
    onChange(value: string): void;
}>) {
    const [open, setOpen] = React.useState(false);
    const title = resolveProjectedLocalizedText(props.field.title, props.localize);
    const description = resolveProjectedLocalizedText(props.field.description, props.localize);
    const items = (props.field.presentation?.options ?? []).flatMap(option => {
        if (typeof option.value !== 'string') return [];
        const optionTitle = resolveProjectedLocalizedText(option.title, props.localize);
        const subtitle = resolveProjectedLocalizedText(option.description, props.localize);
        return [{ id: option.value, title: optionTitle, subtitle: subtitle || undefined,
            accessibilityLabel: buildActionRowAccessibilityLabel([optionTitle, subtitle]) ?? optionTitle }];
    });
    const selected = items.find(item => item.id === props.value);
    React.useEffect(() => { if (props.disabled) setOpen(false); }, [props.disabled]);
    return <SchemaFieldControl control="select" inputProps={{
        testID: `connected-account-manual:${props.field.id}`,
        open,
        onOpenChange: next => { if (!props.disabled) setOpen(next); },
        selectedId: props.value,
        items,
        variant: 'selectable',
        search: false,
        itemTrigger: {
            title,
            subtitle: [selected?.title, description, props.error].filter(Boolean).join('\n') || undefined,
            showSelectedSubtitle: false,
            itemProps: {
                disabled: props.disabled,
                subtitleLines: 0,
                pressableRef: props.focusTarget,
                accessibilityLabel: buildActionRowAccessibilityLabel([title, selected?.title, description, props.error]) ?? title,
                accessibilityHint: props.error ?? undefined,
            },
        },
        onSelect: id => {
            if (props.disabled || !items.some(item => item.id === id)) return;
            props.onChange(id);
            setOpen(false);
        },
    }} />;
}

function ConnectedAccountManualFormBody(props: ConnectedAccountManualFormProps) {
    const styles = stylesheet;
    const { theme } = useUnistyles();
    const pluginTheme = usePluginUiTheme(theme);
    const segmentColors = useHappierSegmentedChoiceColors(theme);
    const footerHost = React.useContext(ConnectedServiceSetupFooterSlot);
    const configuration = useConnectedAccountConfigurationFields({
        ...(props.configuration ?? EMPTY_CONFIGURATION),
        embedded: props.embedded,
        localize: props.localize,
        saving: props.submitting,
    });
    const initialDraft = React.useMemo(() => {
        const choiceDefaults = createConnectedAccountConfigurationDraft({
            fields: props.fields.flatMap(field => field.secret !== true && field.presentation?.control === 'select'
                ? [{ ...field, secret: false as const }]
                : []),
            values: {},
        });
        return Object.fromEntries(props.fields.map(field => {
            const value = choiceDefaults[field.id] ?? readFixedManualFieldDefault(field);
            return [field.id, typeof value === 'string' ? value : ''] as const;
        }));
    }, [props.fields]);
    const [draft, setDraft] = React.useState<Readonly<Record<string, string>>>(() => (
        props.initialDraft ? { ...initialDraft, ...props.initialDraft.fields } : initialDraft
    ));
    const [invalidFieldIds, setInvalidFieldIds] = React.useState<readonly string[]>([]);
    const [selectedSecrets, setSelectedSecrets] = React.useState<Readonly<Record<string, SharedSavedSecretReferenceSelectionV1>>>(
        () => props.initialDraft?.selectedSecrets ?? {},
    );
    const [displayName, setDisplayName] = React.useState(() => props.initialDraft?.displayName ?? '');
    const { onDraftChange } = props;
    React.useEffect(() => onDraftChange?.({
        fields: draft,
        ...(Object.keys(selectedSecrets).length > 0 ? { selectedSecrets } : {}),
        ...(displayName ? { displayName } : {}),
    }), [draft, selectedSecrets, displayName, onDraftChange]);
    const [revealed, setRevealed] = React.useState(false);
    // New key | Saved key: offered only when the Account has a saved secret to pick; one of the two at a time.
    const hasOwnedSavedSecret = useHasOwnedSavedSecretReference(props.accountLifetime?.scope ?? null);
    const [secretMode, setSecretMode] = React.useState<'new' | 'saved'>(() => props.initialDraft?.selectedSecrets ? 'saved' : 'new');

    const fields = React.useMemo(
        () => [...props.fields]
            .filter((field) => field.presentation?.hidden !== true)
            .sort(compareFields),
        [props.fields],
    );
    const secretDocumentDetails = React.useMemo(() => new Map(fields.flatMap(field => {
        if (field.secret !== true || field.presentation?.control !== 'textarea') return [];
        const summary = readSecretDocumentSummary(draft[field.id] ?? '');
        if (summary) return [[field.id, summary.kind === 'serviceAccount'
            ? summary.identity : t('connectedServicesSettings.secretDocumentJsonSummary', { count: summary.keys })] as const];
        return [];
    })), [draft, fields]);
    const validators = React.useMemo(() => new Map(fields.map((field) => {
        try {
            return [field.id, compilePluginJsonSchema(field.schema)] as const;
        } catch {
            return [field.id, () => false] as const;
        }
    })), [fields]);
    const submit = React.useCallback(async () => {
        const values = Object.fromEntries(
            props.fields.filter(field => !selectedSecrets[field.id]).map((field) => [field.id, draft[field.id] ?? '']),
        );
        const invalid = fields
            .filter((field) => !selectedSecrets[field.id] && !isValidPluginJsonSchemaValue(validators.get(field.id)!, values[field.id] ?? ''))
            .map((field) => field.id);
        if (invalid.length > 0) {
            setInvalidFieldIds(invalid);
            return false;
        }
        const configurationSubmission = props.configuration ? configuration.validate() : undefined;
        if (configurationSubmission === null) return false;
        const accepted = await props.onSubmit({ fields: values,
            ...(Object.keys(selectedSecrets).length > 0 ? { selectedSecrets } : {}),
            ...(props.guided && displayName ? { displayName } : {}),
            ...(configurationSubmission ? { configuration: configurationSubmission } : {}),
        });
        return accepted !== false;
    }, [configuration, displayName, draft, fields, props, selectedSecrets, validators]);
    const discardDraft = React.useCallback(() => {
        setDraft(initialDraft);
        setSelectedSecrets({});
        setInvalidFieldIds([]);
        setDisplayName('');
        setRevealed(false);
        setSecretMode('new');
        configuration.discardDraft();
    }, [configuration, initialDraft]);
    const isDirty = configuration.isDirty || displayName.length > 0 || Object.keys(selectedSecrets).length > 0 || props.fields.some((field) => (
        (draft[field.id] ?? '') !== (initialDraft[field.id] ?? '')
    ));
    useConnectedAccountDraftNavigationGuard({
        navigation: props.navigation,
        isDirty,
        onDiscard: discardDraft,
        onSave: submit,
        tag: 'ConnectedAccountManualForm',
    });
    // In the Connect sheet the column is too narrow for a label beside a field: each field sits under its label
    // and description at full width (UI refinements 11-19). A page keeps label left, field right (owner 2026-11-11).
    const inSheet = usePageListInsets() === 'contained';
    const registerInvalidFieldTarget = useConnectedAccountInvalidFieldFocus({
        invalidFieldIds,
        announcement: t('common.error'),
    });

    const fieldControl = (field: ManualAuthenticationField) => {
        const title = resolveProjectedLocalizedText(field.title, props.localize);
        const invalid = invalidFieldIds.includes(field.id);
        const error = invalid ? (draft[field.id]
            ? t('connectedServicesSettings.manualFieldInvalid', { field: title })
            : t('common.error')) : null;
        if (field.presentation?.control === 'select') {
            return <ManualChoiceField field={field} value={draft[field.id] ?? ''} disabled={props.submitting}
                error={error} localize={props.localize} focusTarget={registerInvalidFieldTarget(field.id)}
                onChange={value => {
                    setDraft(current => ({ ...current, [field.id]: value }));
                    setInvalidFieldIds(current => current.filter(id => id !== field.id));
                }} />;
        }
        return <FieldTextInput
            testID={`connected-account-manual:${field.id}`}
            ref={registerInvalidFieldTarget(field.id)}
            accessibilityLabel={error ? `${title}: ${error}` : title}
            error={error}
            value={draft[field.id] ?? ''}
            onChangeText={(value) => {
                setDraft((current) => ({ ...current, [field.id]: value }));
                setInvalidFieldIds((current) => current.filter((id) => id !== field.id));
            }}
            editable={!props.submitting}
            secureTextEntry={field.secret === true && field.presentation?.control !== 'textarea' && !revealed}
            multiline={field.presentation?.control === 'textarea'}
            monospace={field.secret === true && field.presentation?.control === 'textarea'}
            acceptTextFileDrop={field.secret === true && field.presentation?.control === 'textarea'}
            secretDocument={field.secret === true && field.presentation?.control === 'textarea'
                ? { label: t('connectedServicesSettings.secretDocumentAdded'), detail: secretDocumentDetails.get(field.id) }
                : undefined}
            placeholder={field.secret === true && field.presentation?.control === 'textarea'
                ? Platform.OS === 'web'
                    ? resolveProjectedLocalizedText(field.presentation?.placeholder, props.localize) || t('connectedServicesSettings.secretDocumentPaste')
                    : t('connectedServicesSettings.secretDocumentPaste')
                : resolveProjectedLocalizedText(field.presentation?.placeholder, props.localize)}
            style={props.guided ? styles.field : undefined}
            trailing={props.guided && field.secret && field.presentation?.control !== 'textarea' ? (
                <FieldInlineIconActions actions={[
                    {
                        testID: `connected-account-manual:${field.id}.reveal`,
                        iconName: revealed ? 'eye-slash' : 'eye',
                        accessibilityLabel: t(revealed ? 'connectedServicesSettings.keyHide' : 'connectedServicesSettings.keyReveal'),
                        disabled: props.submitting,
                        onPress: () => setRevealed((value) => !value),
                    },
                    draft[field.id] ? {
                        testID: `connected-account-manual:${field.id}.clear`,
                        iconName: 'x',
                        accessibilityLabel: t('connectedServicesSettings.keyClear'),
                        disabled: props.submitting,
                        onPress: () => setDraft((value) => ({ ...value, [field.id]: '' })),
                    } : null,
                ]} />
            ) : undefined}
        />;
    };
    const guided = props.guided;
    const namesKey = guided !== undefined && fields.some((field) => field.secret === true);
    // The primary waits for every field that must be filled; a filled value that misses its shape says so on press.
    const missingRequired = fields.some((field) => !selectedSecrets[field.id] && !(draft[field.id] ?? '')
        && !isValidPluginJsonSchemaValue(validators.get(field.id)!, ''));
    const offersSaved = hasOwnedSavedSecret && fields.some((field) => field.secret === true);
    const mode = offersSaved ? secretMode : 'new';
    const chooseSecretMode = (next: 'new' | 'saved') => {
        setSecretMode(next);
        const secretIds = new Set(fields.filter((field) => field.secret === true).map((field) => field.id));
        if (next === 'new') setSelectedSecrets({});
        else setDraft((current) => Object.fromEntries(Object.entries(current).map(([id, value]) => [id, secretIds.has(id) ? '' : value])));
        setInvalidFieldIds((current) => current.filter((id) => !secretIds.has(id)));
    };
    const basicFields = fields.filter((field) => field.presentation?.advanced !== true);
    // In the Connect sheet the key's source is one link beside its field's label (lab credentials crConnect, Providers
    // ORCH ruling 6), on the first key the guide is for; what the steps ask to copy or allow still shows above it.
    const linkedFieldId = guided && inSheet ? basicFields.find((field) => field.secret === true)?.id ?? null : null;
    const advancedFields = fields.filter((field) => field.presentation?.advanced === true);
    const renderFieldRow = (field: ManualAuthenticationField) => {
        // A choice with one option is no choice: its declared value is submitted without asking.
        const fixedDefault = readFixedManualFieldDefault(field);
        if (fixedDefault !== undefined && draft[field.id] === fixedDefault) return null;
        if (field.presentation?.control === 'select' && field.secret !== true
            && (field.presentation.options ?? []).length === 1 && draft[field.id]) return null;
        if (field.presentation?.control === 'select' && field.secret !== true) {
            return <React.Fragment key={field.id}>{fieldControl(field)}</React.Fragment>;
        }
        const title = resolveProjectedLocalizedText(field.title, props.localize);
        const description = resolveProjectedLocalizedText(field.description, props.localize);
        const multiline = field.presentation?.control === 'textarea';
        const guidedKey = guided && field.secret === true;
        const selection = selectedSecrets[field.id];
        const savedMode = field.secret === true && mode === 'saved';
        if (inSheet && !savedMode) {
            return <HappierField key={field.id} theme={pluginTheme} label={title} description={description || undefined}
                hint={guidedKey ? guided.shapeHint : undefined}
                labelAction={guided && field.id === linkedFieldId ? <ConnectedAccountGuideLink guide={guided} /> : undefined}>
                {fieldControl(field)}
            </HappierField>;
        }
        return (
            <React.Fragment key={field.id}>
                {!savedMode ? <Item
                    title={title}
                    subtitle={description || undefined}
                    subtitleLines={0}
                    mode="info"
                    showChevron={false}
                    // Label and helper on the left, the field on the right; a narrow row stacks it (owner 2026-11-11).
                    accessoryLayout={multiline || inSheet ? 'stacked' : 'adaptive'}
                    rightElement={guidedKey ? (
                        <View style={styles.field}>
                            {fieldControl(field)}
                            {guided.shapeHint ? <Text style={styles.note}>{guided.shapeHint}</Text> : null}
                        </View>
                    ) : fieldControl(field)}
                /> : null}
                {savedMode && props.accountLifetime ? (
                    <ConnectedAccountConfigurationSecretField
                        fieldId={field.id}
                        testIDPrefix="connected-account-manual"
                        ownedOnly
                        title={title}
                        description={description}
                        secretRef={selection?.ref ?? null}
                        selection={selection}
                        accountLifetime={props.accountLifetime}
                        disabled={props.submitting}
                        invalid={false}
                        errorId={`connected-account-manual:${field.id}:error`}
                        onChange={next => {
                            setSelectedSecrets(current => {
                                const result = { ...current };
                                if (next) result[field.id] = next;
                                else delete result[field.id];
                                return result;
                            });
                            setDraft(current => current[field.id] ? { ...current, [field.id]: '' } : current);
                            setInvalidFieldIds(current => current.filter(id => id !== field.id));
                        }}
                    />
                ) : null}
            </React.Fragment>
        );
    };
    const actions = <ConnectedServiceSetupFlowActions
                    onCancel={props.onCancel}
                    primary={{
                        testID: 'connected-account-manual:submit',
                        label: props.submitLabel ?? t('connectedServicesSettings.connect'),
                        disabled: props.submitting || missingRequired,
                        loading: props.submitting,
                        onPress: () => void submit(),
                    }}
                />;
    const contentRow = (content: React.ReactNode) => inSheet ? content : <SectionContentRow showDivider={false}>{content}</SectionContentRow>;
    return (
        <ConnectedAccountFormSection
            embedded={props.embedded}
            title={props.embedded ? undefined : props.title}
        >
            {/* A guided key opens with how to create it (lab crGuide A): the declared steps, then its console. Then
                one card of field rows (lab `s2svc:key`), an optional name and the billing fact; no stepper. */}
            {props.lead ? <SectionContentRow showDivider={false}><Text style={styles.lead}>{props.lead}</Text></SectionContentRow> : null}
            {offersSaved ? (
                <HappierSegmentedChoice
                    accessibilityLabel={t('connectedServicesSetup.keyHowToAdd')}
                    fill
                    colors={segmentColors}
                    segments={(['new', 'saved'] as const).map(key => ({
                        key,
                        label: t(key === 'new' ? 'connectedServicesSetup.keyNew' : 'connectedServicesSetup.keySaved'),
                        selected: mode === key,
                        disabled: props.submitting,
                        testID: `connected-account-manual:mode:${key}`,
                    }))}
                    onSelect={index => chooseSecretMode(index === 0 ? 'new' : 'saved')}
                />
            ) : null}
            {guided && mode === 'new' && (!linkedFieldId || guided.copyValue || guided.permissions?.length)
                ? contentRow(<ConnectedAccountGuide guide={guided} stepsInLink={linkedFieldId !== null} />) : null}
            {/* One order on every key sheet: the secret, the settings it needs, the optional name, then what is folded. */}
            {basicFields.map(renderFieldRow)}
            {props.configuration ? configuration.basicContent : null}
            {/* The name tells one key from another; a connection without a key has its own. */}
            {!namesKey ? null : inSheet ? (
                <HappierField theme={pluginTheme} label={t('connectedServicesSettings.keyName')} aside={t('common.optional')}>
                    <FieldTextInput testID="connected-account-manual:name" value={displayName} onChangeText={setDisplayName}
                        placeholder={t('connectedServicesSettings.keyNamePlaceholder')}
                        accessibilityLabel={t('connectedServicesSettings.keyName')} editable={!props.submitting} style={styles.field} />
                </HappierField>
            ) : (
                <Item
                    title={t('connectedServicesSettings.keyName')}
                    subtitle={t('connectedServicesSettings.keyNameOptional')}
                    subtitleLines={0}
                    mode="info"
                    showChevron={false}
                    accessoryLayout={inSheet ? 'stacked' : 'adaptive'}
                    showDivider={false}
                    rightElement={<FieldTextInput testID="connected-account-manual:name"
                        value={displayName} onChangeText={setDisplayName} accessibilityLabel={t('connectedServicesSettings.keyName')}
                        editable={!props.submitting} style={styles.field} />}
                />
            )}
            {props.configuration ? configuration.advancedContent : null}
            {advancedFields.length > 0 ? (
                <ConnectedAccountAdvancedFields
                    count={advancedFields.length}
                    hasValue={advancedFields.some((field) => Boolean(initialDraft[field.id]))}
                    required={advancedFields.some((field) => !isValidPluginJsonSchemaValue(validators.get(field.id)!, ''))}
                    invalid={advancedFields.some((field) => invalidFieldIds.includes(field.id))}
                >
                    {advancedFields.map(renderFieldRow)}
                </ConnectedAccountAdvancedFields>
            ) : null}
            {guided?.billingNote ? <Text style={[styles.note, styles.billing]}>{guided.billingNote}</Text> : null}
            {/* The failure line is a row of its own (its glyph on the labels' edge), directly above the footer it refused. */}
            {props.renderFailure ? props.renderFailure(() => void submit()) : null}
            {/* The sign-in forms' one footer (browser and code forms too): the trust line, then the primary at the
                field's right edge and size, with Cancel beside it in a setup panel. */}
            {inSheet || footerHost ? actions : contentRow(actions)}
        </ConnectedAccountFormSection>
    );
}

/**
 * Manual credential fields can change while the route stays mounted (for
 * example after a daemon descriptor refresh). A semantic descriptor key gives
 * the form a fresh local lifetime, so no secret draft survives into a new mode.
 */
export const ConnectedAccountManualForm = React.memo(function ConnectedAccountManualForm(
    props: ConnectedAccountManualFormProps,
) {
    const draftKey = React.useMemo(() => stableJsonStringify(props.fields), [props.fields]);
    const initialDraft = React.useMemo(() => (
        props.initialDraft && stableJsonStringify(props.initialDraft.descriptorFields) === draftKey
            ? props.initialDraft : undefined
    ), [draftKey, props.initialDraft]);
    return <ConnectedAccountManualFormBody key={draftKey} {...props} initialDraft={initialDraft} />;
});
