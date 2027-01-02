import * as React from 'react';
import { useRouter } from 'expo-router';
import { ScrollView, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import {
    HappierValidationMessage,
    resolveHappierFormPending,
} from '@happier-dev/plugin-ui/presentation';

import { readInputPath, type InputWidget } from '@happier-dev/protocol/inputs';
import { QualifiedConnectedAccountRefSchema } from '@happier-dev/protocol/connect/qualifiedConnectedAccountPersistence';
import type { CustomModalInjectedProps } from '@/modal';
import { useAddMachineAction } from '@/components/settings/machines/collection/useAddMachineAction';
import { presentConnectSheet, type ConnectSheetAccountResult } from '@/components/settings/connectedServices/setup/ConnectedServiceSetupModal';
import { captureServerProfileScopeResolver } from '@/sync/domains/server/serverProfiles';
import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { createAnchoredSheetChrome } from '@/modal/components/card/anchoredSheetChrome';
import { useFlowSheetGutterPx } from '@/modal/components/card/ModalCardFrame';
import type { PopoverAnchor } from '@/components/ui/popover';
import { useModalCardChrome } from '@/modal/components/card/useModalCardChrome';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import { ActionInputFields } from '@/components/sessions/actions/ActionInputFields';
import { useActionFieldCreation } from '@/components/sessions/actions/useActionFieldCreation';
import { useArtifactFolderChoiceCreation } from '@/components/artifacts/artifactFolderChoiceCreation';
import { useInputFieldOptions } from '@/components/sessions/actions/useInputFieldOptions';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { InputTypePickerHostContext } from '@/components/sessions/actions/InputTypePickerHostProvider';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { t } from '@/text';
import { Text } from '@/components/ui/text/Text';
import { resolveReasonCopy } from '@/sync/domains/surfaces/copy/resolveReasonCopy';
import { parseQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { readFailureRecovery } from '@/sync/ops/actions/alertActionExecutionFailure';
import { presentActionExecutionFailure } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { TechnicalDetailsDisclosure } from '@/components/ui/lists/TechnicalDetailsDisclosure';
import { isDeferredApprovalResult, normalizeActionExecutorThrownError } from '@happier-dev/protocol/actions/executor/resultProjection';
import { publishPresentationNotice, readPresentationNotice } from '@/components/sessions/presentation/presentationNotices';

import type {
    ActionInputForm,
    ActionInputFormSubmitOutcome,
    ActionInputFormSubmissionResult,
    ActionInputIssue,
} from './actionInputForm';

type AnyActionInputForm = ActionInputForm<
    ActionInputFormSubmissionResult,
    string,
    string
>;
const NO_FIELDS = [] as const;

const stylesheet = StyleSheet.create((theme) => ({
    content: {
        paddingTop: theme.space.s4,
        paddingBottom: theme.space.s8,
    },
    error: {
        marginTop: theme.space.s12,
    },
    errorAction: {
        alignSelf: 'flex-start',
        marginVertical: theme.space.s8,
    },
    notice: {
        marginBottom: theme.space.s12,
        color: theme.colors.text.secondary,
    },
}));

/**
 * What the form needs before it can be filled (a Machine, a connected account): a fact about the Account, not a failed
 * check, so it reads in the form's quiet ink and the footer offers the way forward.
 */
function PrerequisiteNotice(props: Readonly<{ text: string; testID: string }>) {
    return <Text testID={props.testID} variant="meta" style={stylesheet.notice} accessibilityLiveRegion="polite">{props.text}</Text>;
}

function isSuccessfulSubmit(
    outcome: ActionInputFormSubmitOutcome<
        ActionInputFormSubmissionResult,
        string,
        string
    >,
): boolean {
    return outcome.kind === 'settled' && outcome.outcome.ok;
}

/**
 * A settled Action is confirmed once, where the person acted, through the shared notice host; its result is
 * never drawn. A form that only selected a value carries no result, and an Action waiting for approval is not done.
 * The caller skips this when the Action's own path already published a notice (an Undo, a skipped automation).
 */
function confirmSettledAction(settled: ActionInputFormSubmissionResult, title: string, actionId: string | undefined): void {
    if (!('result' in settled) || isDeferredApprovalResult({ ok: true, result: settled.result })) return;
    publishPresentationNotice({
        key: `action-form-settled:${actionId ?? title}`,
        severity: 'info',
        message: t('pluginRuntime.actionDone', { action: title }),
        emphasis: title,
    });
}

function isMissingInputValue(value: unknown, widget?: InputWidget): boolean {
    // The JSON editor can deliberately supply null. The Action decides if it accepts that value.
    return value === undefined || (value === null && widget !== 'json') || (typeof value === 'string' && value.trim() === '');
}

/** A required field the person left empty: its owner would refuse the input, so the form says so first. */
function isMissingRequiredValue(
    field: Readonly<{ path: string; required?: boolean; widget: InputWidget }>,
    input: Readonly<Record<string, unknown>>,
): boolean {
    return field.required === true && isMissingInputValue(readInputPath(input, field.path), field.widget);
}

export type ReadSubmittedActionOption = (fieldPath: string) => Readonly<{ value: string; label: string }> | undefined;

export type ValidateActionInput = (input: Readonly<Record<string, unknown>>) => ActionInputIssue | undefined;

function isMachineField(field: Readonly<{ inputType?: object }>): boolean {
    return field.inputType !== undefined && 'hostType' in field.inputType && field.inputType.hostType === 'machine';
}

/** A field the Action's schema refuses is said in the form's own words: missing or not acceptable. */
function resolveSchemaIssueCopy(
    path: string,
    input: Readonly<Record<string, unknown>>,
    widget: InputWidget | undefined,
): string {
    if (path === '') return t('pluginRuntime.invalidParameters');
    return isMissingInputValue(readInputPath(input, path), widget)
        ? t('pluginRuntime.requiredFieldMissing') : t('pluginRuntime.fieldInvalid');
}

export type ActionInputFormModalProps = Readonly<{
    onSubmitOptions?: (readOption: ReadSubmittedActionOption) => void;
    form: AnyActionInputForm;
    validateInput?: ValidateActionInput;
    pickerContext?: InputTypePickerHostContext;
    actionId?: string;
    anchor?: PopoverAnchor;
    /** Told how connecting an account from this form ends, so the form's host can go on with it. */
    onConnectAccount?: (connecting: Promise<ConnectSheetAccountResult>) => void;
    /** Releases the host's modal/currentness binding; idempotent by contract. */
    onRetire?: () => void;
    /** The host's own name for this form (Deploy on push or merge); its primary then continues the host's flow. */
    heading?: ActionInputFormHeading;
}> & CustomModalInjectedProps;

export type ActionInputFormHeading = Readonly<{ title: string; description?: string }>;

/** The target-neutral RN/RNW host renderer for a normalized SDK Action form. */
export function ActionInputFormModal(props: ActionInputFormModalProps): React.ReactElement {
    const styles = stylesheet;
    const { theme } = useUnistyles();
    // The fields stand on the footer's edge.
    const gutter = useFlowSheetGutterPx();
    const pluginUiTheme = usePluginUiTheme(theme);
    const [, refresh] = React.useReducer((value: number) => value + 1, 0);
    const onRetireRef = React.useRef(props.onRetire);
    onRetireRef.current = props.onRetire;
    const [error, setError] = React.useState<ReturnType<typeof presentActionExecutionFailure>
        & Readonly<{ recovery?: ReturnType<typeof readFailureRecovery> }> | null>(null);
    // Set by a press the form could not send; each field it could not send then says why until it is fixed.
    const [submitAsked, setSubmitAsked] = React.useState(false);

    React.useEffect(() => {
        const unsubscribe = props.form.subscribe(() => refresh());
        return () => {
            unsubscribe();
            props.form.retire();
            onRetireRef.current?.();
        };
    }, [props.form]);

    const input = props.form.getInput();
    const fields = props.form.getFields();
    // A required account choice with no account cannot succeed: connect one before filling the form.
    const missingAccountField = fields.find((field) => field.resolvedEmptyConnectedAccountOptions === true && field.required === true);
    const needsNewAccount = missingAccountField !== undefined;
    const missingAccountService = missingAccountField
        ? props.form.presentation.connectedAccountServices?.[missingAccountField.path] : undefined;
    const requestedFields = missingAccountField ? NO_FIELDS : fields;
    const issue = missingAccountField ? undefined : props.validateInput?.(input);
    // Authored copy is said as it comes; a schema refusal waits until the person asks to send.
    const validationMessage = issue?.message
        ?? (submitAsked && issue?.path !== undefined ? resolveSchemaIssueCopy(issue.path, input,
            props.form.presentation.inputHints.fields.find(field => field.path === issue.path)?.widget) : undefined);
    // Only an issue that says its reason holds the primary back; the rest explain themselves when it is pressed.
    const holdsPrimary = issue !== undefined && (issue.message !== undefined || issue.path === undefined);
    const optionsServerId = props.pickerContext?.draftInput?.serverId;
    const optionsDraft = typeof optionsServerId === 'string' ? { ...input, serverId: optionsServerId } : input;
    const fieldOptions = useInputFieldOptions({
        ...props.pickerContext,
        requests: requestedFields.map((field) => ({ field, actionId: props.actionId, draftInput: optionsDraft })),
        enabled: requestedFields.some((field) => field.inputType !== undefined || field.optionsSourceId !== undefined),
    });
    // A required Machine choice with no Machine to choose cannot succeed either: add one before filling the form.
    const missingMachineField = requestedFields.find(field => field.required === true && isMachineField(field)
        && fieldOptions.resolveOptions.state?.(field)?.status === 'ready' && fieldOptions.resolveOptions(field).length === 0);
    const shownFields = missingMachineField ? NO_FIELDS : requestedFields;
    const isSubmitting = props.form.isSubmitting();
    const pending = resolveHappierFormPending({ busy: isSubmitting });
    const title = props.heading?.title ?? props.form.presentation.inputHints.title ?? props.form.presentation.title;
    const description = props.heading ? props.heading.description
        : props.form.presentation.inputHints.description ?? props.form.presentation.description;
    // A message about one shown field stands under it; any other stands at the form's foot.
    const fieldIssuePath = validationMessage && shownFields.some(field => field.path === issue?.path)
        ? issue?.path : undefined;
    const submitLabel = props.form.presentation.inputHints.submitLabel
        ?? (props.heading ? t('common.continue') : props.form.presentation.title);
    // A Connected Account choice always offers adding one: the right account may not exist yet.
    const offersConnectedAccounts = props.form.presentation.choosesConnectedAccount === true
        || fields.some((field) => field.resolvedEmptyConnectedAccountOptions === true);

    const onPatch = (patch: Record<string, unknown>) => {
        setError(null);
        props.form.replaceInput({ ...props.form.getInput(), ...patch });
    };
    const createFolderChoice = useArtifactFolderChoiceCreation({
        fields: shownFields, values: input, onPatch, retry: fieldOptions.resolveOptions.retry,
        scope: props.pickerContext?.accountLifetime?.scope,
    });

    const close = React.useCallback(() => {
        props.form.cancel();
        onRetireRef.current?.();
        props.onClose();
    }, [props.form, props.onClose]);

    // The entry every Machine list uses; the form closes first so the person lands on it, not under the sheet.
    const addMachine = useAddMachineAction(useRouter());
    const addMachineAndClose = React.useCallback(() => { close(); addMachine.onPress(); }, [addMachine, close]);

    const pickerFields = {
        fields: shownFields,
        input: { ...input },
        editable: !pending,
        busy: pending,
        resolveFieldOptions: fieldOptions.resolveOptions,
        resolveFieldIssue: (field: (typeof fields)[number]) => field.path === fieldIssuePath ? validationMessage
            : submitAsked && isMissingRequiredValue(field, input) ? t('pluginRuntime.requiredFieldMissing') : undefined,
        resolveChoiceAction: createFolderChoice,
        reserveFieldIssue: true,
        onPatch,
    };

    const submit = React.useCallback(() => {
        if (props.form.isSubmitting()) return;
        const current = props.form.getInput();
        const refusal = props.validateInput?.(current);
        if (refusal || shownFields.some(field => isMissingRequiredValue(field, current))) {
            setSubmitAsked(true);
            return;
        }
        props.onSubmitOptions?.(path => {
            const field = fields.find(candidate => candidate.path === path);
            const value = readInputPath(props.form.getInput(), path);
            if (!field || typeof value !== 'string') return undefined;
            const option = fieldOptions.resolveOptions(field).find(choice => choice.value === value);
            return option ? { value, label: option.label } : undefined;
        });
        setError(null);
        void (async () => {
            try {
                const noticeBefore = readPresentationNotice();
                const outcome = await props.form.submit();
                if (isSuccessfulSubmit(outcome)) {
                    if (outcome.kind === 'settled' && readPresentationNotice() === noticeBefore) {
                        confirmSettledAction(outcome.outcome, props.form.presentation.title, props.actionId);
                    }
                    props.onClose();
                    return;
                }
                if (outcome.kind === 'stale') {
                    props.onClose();
                    return;
                }
                if (outcome.kind === 'unavailable' && outcome.reason === 'submission_in_flight') {
                    return;
                }
                if (outcome.kind === 'settled' && outcome.outcome.cancelled) {
                    return;
                }
                const pluginId = parseQualifiedPluginActionId(props.actionId)?.pluginId;
                const code = outcome.kind === 'settled' ? outcome.outcome.code : outcome.reason;
                const message = code ? resolveReasonCopy({ kind: 'pluginRuntime', reasonCode: code,
                    executionTarget: props.form.presentation.executionTarget,
                    details: outcome.kind === 'settled' ? outcome.outcome.details : undefined }).body
                    : t('pluginRuntime.unavailableGeneric');
                const presentation = presentActionExecutionFailure({
                    ...(outcome.kind === 'settled' ? outcome.outcome : {}),
                    ok: false,
                    errorCode: code ?? 'action_failed',
                }, message, pluginId ? { pluginId } : undefined);
                setError({ ...presentation, recovery: outcome.kind === 'settled' ? readFailureRecovery(outcome.outcome) : undefined, technicalDetails: [...presentation.technicalDetails,
                    ...(outcome.kind === 'settled' && outcome.outcome.phase ? [{ key: 'phase',
                        label: t('approvals.failureTechnicalLabels.causePhase'), value: outcome.outcome.phase }] : []),
                ] });
            } catch (error) {
                setError(presentActionExecutionFailure({ ok: false, ...normalizeActionExecutorThrownError(error) }, t('pluginRuntime.unavailableGeneric')));
            }
        })();
    }, [fieldOptions.resolveOptions, fields, props.actionId, props.form, props.onClose, props.onSubmitOptions, props.validateInput, shownFields]);

    const repairConnectedAccounts = React.useCallback(() => {
        // A fresh open after repair re-resolves the form's options on its admitted target.
        close();
        const connecting = presentConnectSheet({
            intent: needsNewAccount ? 'add' : 'link',
            // The host scoped the empty field to one service: connect that one, not the whole catalog.
            ...(missingAccountService ? { service: missingAccountService } : {}),
            ...(props.pickerContext?.machineId && props.pickerContext.serverId ? {
                initialMachineTarget: {
                    serverIdentityId: captureServerProfileScopeResolver()(props.pickerContext.serverId),
                    machineId: props.pickerContext.machineId,
                },
            } : {}),
        });
        props.onConnectAccount?.(connecting);
    }, [close, missingAccountService, needsNewAccount, props.onConnectAccount, props.pickerContext?.machineId, props.pickerContext?.serverId]);

    const footer = React.useMemo(() => (
        <ModalCardFooterActions cancel={{ onPress: close, testID: 'plugin-contributed-action-form-cancel' }}>
            {missingAccountField ? (
                <RoundButton
                    testID="plugin-contributed-action-form-repair-connected-accounts"
                    accessibilityLabel={t('connectedServicesSetup.connectAccount', { account: missingAccountField.title })}
                    title={t('connectedServicesSetup.connectAccount', { account: missingAccountField.title })}
                    onPress={repairConnectedAccounts}
                />
            ) : null}
            {missingMachineField ? (
                <RoundButton
                    testID="plugin-contributed-action-form-add-machine"
                    accessibilityLabel={addMachine.label}
                    title={addMachine.label}
                    onPress={addMachineAndClose}
                />
            ) : null}
            {!missingAccountField && !missingMachineField && offersConnectedAccounts ? (
                <RoundButton
                    testID="plugin-contributed-action-form-repair-connected-accounts"
                    accessibilityLabel={t('connectedServices.title')}
                    title={t('connectedServices.title')}
                    display="secondary"
                    onPress={repairConnectedAccounts}
                />
            ) : null}
            {missingAccountField || missingMachineField ? null : (
                <RoundButton
                    testID="plugin-contributed-action-form-submit"
                    accessibilityLabel={submitLabel}
                    title={submitLabel}
                    disabled={pending || holdsPrimary}
                    loading={pending}
                    onPress={submit}
                />
            )}
        </ModalCardFooterActions>
    ), [addMachine.label, addMachineAndClose, close, holdsPrimary, missingAccountField, missingMachineField, offersConnectedAccounts, pending, repairConnectedAccounts, submit, submitLabel]);

    const chrome = React.useMemo(() => ({
        ...createAnchoredSheetChrome({ header: 'question', title, subtitle: description ?? undefined, anchor: props.anchor }),
        footer,
    }), [description, footer, props.anchor, title]);
    useModalCardChrome(props.setChrome, chrome);

    return (
        <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={[styles.content, { paddingHorizontal: gutter }]}>
            {missingAccountField ? (
                <PrerequisiteNotice testID="plugin-contributed-action-form-connected-accounts-empty"
                    text={t('connectedServicesSetup.accountNeededFirst', { account: missingAccountField.title })} />
            ) : null}
            {missingMachineField ? (
                <PrerequisiteNotice testID="plugin-contributed-action-form-machines-empty" text={t('pluginRuntime.machineNeededFirst')} />
            ) : null}
            {props.pickerContext?.accountLifetime && (props.pickerContext.fieldCreationProjection ?? props.pickerContext.pluginUiProjection)
                && shownFields.some(field => field.createNew)
                ? <ActionFormFieldsWithCreation {...pickerFields} pickerContext={props.pickerContext}
                    lifetime={props.pickerContext.accountLifetime} />
                : <ActionInputFields {...pickerFields} />}
            {validationMessage && fieldIssuePath === undefined ? (
                <View style={styles.error}>
                    <HappierValidationMessage
                        message={validationMessage}
                        theme={pluginUiTheme}
                        accessibilityLiveRegion="polite"
                    />
                </View>
            ) : null}
            {error ? (
                <View style={styles.error}>
                    <HappierValidationMessage
                        testID="plugin-contributed-action-form-error"
                        message={error.reason}
                        theme={pluginUiTheme}
                        accessibilityLiveRegion="polite"
                    />
                    {error.recovery ? (
                        <RoundButton
                            testID="plugin-contributed-action-form-recovery"
                            title={error.recovery.label}
                            display="secondary"
                            size="small"
                            style={styles.errorAction}
                            onPress={() => {
                                if (error.recovery?.staysInPlace) setError(null);
                                else close();
                                error.recovery?.onPress();
                            }}
                        />
                    ) : null}
                    <TechnicalDetailsDisclosure
                        testID="plugin-contributed-action-form-error-details"
                        title={t('approvals.technicalDetails')}
                        lines={error.technicalDetails}
                    />
                </View>
            ) : null}
        </ScrollView>
    );
}

function ActionFormFieldsWithCreation(props: React.ComponentProps<typeof ActionInputFields> & Readonly<{
    pickerContext: InputTypePickerHostContext;
    lifetime: ServerAccountScopeLifetime;
}>) {
    const rawCredential = props.input.credentialRef;
    const credential = React.useMemo(() => QualifiedConnectedAccountRefSchema.safeParse(rawCredential), [rawCredential]);
    const creation = useActionFieldCreation({
        pickerContext: props.pickerContext,
        lifetime: props.lifetime,
        enabled: props.editable,
        account: credential.success ? credential.data : null,
        fields: props.fields,
        values: props.input,
        onCreated: props.onPatch,
    });
    const resolveOptions = creation.withCreatedChoices(props.resolveFieldOptions);
    return <ActionInputFields {...props} resolveFieldOptions={resolveOptions}
        resolveChoiceAction={field => creation.choiceAction(field, resolveOptions) ?? props.resolveChoiceAction?.(field)} />;
}
