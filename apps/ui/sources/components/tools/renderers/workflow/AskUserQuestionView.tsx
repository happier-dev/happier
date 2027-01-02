import { SessionQuestionHandoverRouteContext } from '@/components/sessions/shell/SessionQuestionHandoverRouteContext';
import { readSessionQuestionHandoverClaim } from '@/hooks/session/sessionRouteServerScope';
import { Typography } from '@/constants/Typography';
import { pendingRequestOccurrenceFacts, pendingRequestOccurrenceKey } from '@happier-dev/session-core/pending';
import * as React from 'react';
import { View, TouchableOpacity } from 'react-native';
import { HAPPIER_PAGE_METRICS } from '@happier-dev/plugin-ui/presentation';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { ToolViewProps } from '../core/_registry';
import { resolvePermissionRequestId } from '../core/resolvePermissionRequestId';
import { ToolSectionView } from '../../shell/presentation/ToolSectionView';
import { ToolHeaderActionsContext, useToolHeaderActions } from '../../shell/presentation/ToolHeaderActionsContext';
import { useTranscriptRowLayoutMutation } from '@/components/sessions/transcript/measurement/TranscriptRowLayoutMutationContext';
import { useTranscriptRowContentDemand } from '@/components/sessions/transcript/viewport/visibility/TranscriptRowContentDemand';
import { useSessionTranscriptSource } from '@/components/sessions/transcript/source/SessionTranscriptSourceContext';
import { useTranscriptRetainedAnswer } from '@/components/sessions/transcript/source/waitingAnswers';
import { Modal } from '@/modal';
import { t } from '@/text';
import { Text } from '@/components/ui/text/Text';
import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import {
    useOpenAttachedSessionTerminal,
    resolveAttachedTerminalUnavailableMessage,
} from '@/components/sessions/terminal/openAttachedSessionTerminal';
import { compilePluginJsonSchema } from '@happier-dev/protocol/plugins/actions/json-schema-validation';
import { isValidPluginJsonSchemaValue } from '@happier-dev/protocol/plugins/actions/protocol-composable-schema';
import { resolveAgentIdFromSessionMetadata } from '@happier-dev/agents';
import { resolveAgentCatalogTitle } from '@/agents/backendCatalog/agentCatalogProjection';
import { Icon } from '@/components/ui/icons/Icon';
import { getAgentBehavior } from '@/agents/catalog/catalog';
import { useDaemonMergedProjectionInputs } from '@/agents/backendCatalog/useDaemonMergedProjectionInputs';
import { AGENT_SCOPED_PLUGIN_SETTINGS_SECTIONS } from '@/agents/registry/agentScopedPluginSettingsDeclarations';
import type { PluginProjectionEditableSettingField } from '@/agents/backendCatalog/daemonContributionRegistryProjectionAdapters';
import { useServerCredentialAccountScopeResolution } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { matchesQuestionFormRequest, PresentedQuestionRequest, useQuestionForm, type QuestionFormState } from './useQuestionForm';
import { ReadyQuestionEntry, useQuestionFootNote, useQuestionSendGroup, WaitingQuestionEntry, type GroupedQuestionResult } from './QuestionSendGroup';
import { watchQuestionWithdrawal } from './watchQuestionWithdrawal';
import { areAllQuestionsAnswered, buildQuestionFormAnswers, editFreeformAnswer, resolveFreeformAnswer, toggleQuestionOption } from './questionAnswers';
import { describeQuestionResponseFailure, questionHandoverClaim, readQuestionSendFailure, sendQuestionAnswer } from './sendQuestionAnswer';
import {
    botQuestionMemory, readBotQuestionMemoryDestination, type BotQuestionMemoryDecision,
    useBotQuestionMemory, type RememberQuestionAnswer,
} from './botQuestionMemory';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { resolveSessionMachineId } from '@/sync/domains/session/external/resolveSessionMachineId';
import { getMachineContributionRegistryProjectionRevision } from '@/sync/ops/machineContributionRegistryProjection';
import { projectScopedPluginSettingsField } from '@/sync/domains/plugins/settings/scopedPluginSettingsProjection';
import {
    persistDeclaredAskUserQuestionSetting,
    type DeclaredAskUserQuestionSettingMutation,
} from '@/sync/domains/plugins/settings/askUserQuestionSettings';
import { alertActionFailure } from '@/utils/errors/alertActionFailure';
import { readActionErrorCodeV1 } from '@happier-dev/protocol/actions/actionErrorClassV1';
import { resolvePermissionDisabledMessage } from '@/components/tools/shell/permissions/permissionDisabledMessage';
import { usePendingPromptPrimaryFocus, markTranscriptPromptAnswered } from '@/components/tools/shell/permissions/usePendingPromptPrimaryFocus';
import { PermissionDecisionButton } from '@/components/tools/shell/permissions/PermissionDecisionButton';
import { PermissionAnswerUnconfirmedNotice } from '@/components/tools/shell/permissions/PermissionAnswerUnconfirmedNotice';
import { PermissionAnswerWaitingNotice } from '@/components/tools/shell/permissions/PermissionAnswerWaitingNotice';
import { useDeviceType } from '@/utils/platform/responsive';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { isQuestionAnsweredAfterResume, requestWaitsForMachine } from '@/utils/sessions/deriveTranscriptInteraction';
import { SleepingComputerNotice } from '@/components/tools/shell/permissions/SleepingComputerNotice';
import {
    clearPermissionAnswerUnconfirmed,
    markPermissionAnswerUnconfirmed,
    permissionAnswerRequestKey,
    readPermissionActionDisposition,
    usePermissionAnswerUnconfirmed,
} from '@/components/tools/shell/permissions/permissionActionFailure';
import { toolTextBlock, type ToolDisplayTextProjector } from '../core/toolDisplayTextTypes';
import { ToolFindText } from '../core/ToolFindText';
import type { SessionAnswerConsentOutcomeV1 } from '@happier-dev/protocol/sessions/permissions/questionV1';
import { SEND_CHANNEL_ANSWER_ACTION_REF } from '@happier-dev/channels-protocol/v1';
import { AnswerConsentProposal, AnswerConsentSettled } from '@/components/sessions/channelAnswers/AnswerConsentProposal';
import { useSessionOwnedByViewer } from '@/components/sessions/shell/sessionViewStableSession';
import { normalizeSessionAddress } from '@/sync/domains/session/sessionAddress';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { SaveMemoryDecisionSheet } from '@/components/memory/SaveMemoryDecisionSheet';
import type { SaveMemoryDecisionSeed } from '@/components/memory/memoryDecisionSeed';
import { readAnsweringClientCategory } from '@/sync/ops/sessions';
import { resolveAskUserQuestionFooterHint, resolveAskUserQuestionLead, resolveAskUserQuestionRecommendation, type AskUserQuestionFooterHint, type AskUserQuestionLead } from './askUserQuestionCardState';
import { QuestionHelpLine } from '@/components/questions/askSomebody/QuestionHelpLine';
import { QuestionMenu } from '@/components/questions/askSomebody/QuestionMenu';
import { useQuestionHelp } from '@/components/questions/askSomebody/useQuestionHelp';
import { QuestionAnswerPage, QuestionHeldAnswer, QuestionKeptPicture } from './QuestionAnswerMedia';
import { answerFitsFoot, QuestionFields, QuestionNoteField, QuestionOwnAnswerField, type OwnAnswerPlace } from './QuestionFields';
import { AnsweredQuestion } from './AnsweredQuestion';
import { QuestionProjectKeyRow } from './QuestionProjectKeyRow';
import { ForSessionOwner, QuestionCard, QuestionLine, QuestionStandsAlone } from './QuestionCard';
import { canCorrect } from '@/sync/ops/questionCorrection/questionCorrection';
import { readMemoryActionOutcome, type MemoryActionOutcome } from '@/sync/ops/promptLibrary/memoryDocuments';
import { SESSION_NEEDS_YOU_RAISE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { readSessionBotV1 } from '@happier-dev/protocol/sessions/identity/sessionBotV1';
import { TellLeadNote } from './TellLeadNote';
import { readCompletedQuestionAnswer } from '@happier-dev/session-core/pending';
import type { QuestionCorrectionTarget } from '@/sync/ops/questionCorrection/questionCorrectionTypes';
import { readSessionExplicitStopV1FromMetadata } from '@happier-dev/protocol/sessions/metadata/sessionExplicitStopV1';
import { readSessionQuestionHandoverV1 } from '@happier-dev/protocol/sessions/permissions/questionV1';
import { useAskUserQuestionAnsweredByLabel, useAskUserQuestionHandler } from './useAskUserQuestionHandler';
import {
    describeAnswersWithQuestions,
    describeChosenMeaning,
    describeRecordedAnswers,
    isDismissedQuestion,
    isRecord,
    normalizeAskUserQuestionInput,
    readAskUserQuestionResult,
    readRecordedAnswerDetails,
    readRecordedChoiceValues,
    type AskUserQuestionInput,
    type Question,
} from './askUserQuestionContent';

const EMPTY_QUESTIONS: readonly Question[] = [];

type AskUserQuestionDeclarationAuthority = Readonly<{
    accountScope: ServerAccountScope | null | undefined;
    serverId: string;
    agentId: string | null;
    machineId: string | null;
    daemonProjection: ReturnType<typeof useDaemonMergedProjectionInputs>['inputs'];
    projectionRevision: number | null;
}>;

function resolveDeclaredAskUserQuestionSettingFieldId(
    field: PluginProjectionEditableSettingField,
): string | null {
    const projectedField = projectScopedPluginSettingsField(field);
    if (projectedField.binding?.kind === 'perActiveServer') return null;
    const fieldId = projectedField.binding?.kind === 'direct'
        ? projectedField.binding.settingId
        : projectedField.key;
    return fieldId.trim().length > 0 ? fieldId : null;
}


function readDialogId(value: unknown): string | null {
    if (!isRecord(value) || typeof value.dialogId !== 'string') return null;
    const dialogId = value.dialogId.trim();
    return dialogId.length > 0 ? dialogId : null;
}

type DeclaredAskUserQuestionDialog = NonNullable<
    ReturnType<typeof getAgentBehavior>['askUserQuestion']
>['dialogs'][number];

function resolveDeclaredAskUserQuestionDialog(
    behavior: ReturnType<typeof getAgentBehavior> | null,
    dialog: unknown,
): DeclaredAskUserQuestionDialog | null {
    const dialogId = readDialogId(dialog);
    if (!dialogId) return null;
    return behavior?.askUserQuestion?.dialogs.find((entry) => entry.dialogId === dialogId) ?? null;
}

function applyDeclaredTerminalNoticePresentation(
    input: AskUserQuestionInput | null,
    dialog: unknown,
    declaration: DeclaredAskUserQuestionDialog | null,
): AskUserQuestionInput | null {
    if (!input || !declaration?.terminalNotice || !isRecord(dialog) || dialog.mode !== 'notice' || dialog.notice === 'provider') return input;
    const firstQuestion = input.questions[0];
    if (!firstQuestion || firstQuestion.options.length !== 0) return input;
    return {
        ...input,
        questions: [{
            ...firstQuestion,
            header: t(declaration.terminalNotice.headerKey),
            question: t(declaration.terminalNotice.questionKey),
            options: [],
        }],
    };
}

function resolveOptionSettingMutation(value: unknown): Readonly<{
    settingId: string;
    value: string;
}> | null {
    if (!isRecord(value) || typeof value.settingId !== 'string' || typeof value.value !== 'string') return null;
    const settingId = value.settingId.trim();
    return settingId ? { settingId, value: value.value } : null;
}

function resolveDeclaredAskUserQuestionSettingMutation(input: Readonly<{
    sessionId: string;
    serverId: string;
    agentId: string | null;
    machineId: string | null;
    behavior: ReturnType<typeof getAgentBehavior> | null;
    daemonProjection: ReturnType<typeof useDaemonMergedProjectionInputs>['inputs'];
    projectionRevision: number | null;
    dialog: unknown;
    candidate: unknown;
}>): DeclaredAskUserQuestionSettingMutation | null {
    if (
        !input.serverId
        || !input.agentId
        || !input.machineId
        || !input.daemonProjection?.pluginProjectionV2
        || input.projectionRevision === null
        || !Number.isSafeInteger(input.projectionRevision)
        || input.projectionRevision < 0
    ) {
        return null;
    }
    const projectionGeneration = input.daemonProjection.pluginProjectionV2.generation;
    if (!Number.isSafeInteger(projectionGeneration) || projectionGeneration < 0) return null;
    const declaration = resolveDeclaredAskUserQuestionDialog(input.behavior, input.dialog);
    const declaredMutation = declaration?.settingMutation;
    const candidate = resolveOptionSettingMutation(input.candidate);
    if (
        !declaredMutation
        || !candidate
        || candidate.settingId !== declaredMutation.settingId.localId
        || !declaredMutation.allowedValues.includes(candidate.value)
    ) {
        return null;
    }

    const projectedAgent = input.daemonProjection.pluginProjectionV2.agentsById[input.agentId];
    if (!projectedAgent || projectedAgent.id !== input.agentId || !projectedAgent.identity) return null;
    const identity = projectedAgent.identity;
    const projectionEntry = input.daemonProjection.pluginProjectionById[identity.pluginId];
    if (!projectionEntry) return null;
    const matchingFieldEntries = projectionEntry.editableSettingsGroups
        .filter((group) => (
            group.pluginId === identity.pluginId
            && group.target.kind === 'agent'
            && group.target.agent.pluginId === identity.pluginId
            && group.target.agent.localId === identity.localId
        ))
        .flatMap((group) => group.fields
            .filter((field) => field.key === candidate.settingId && group.scope.kind === declaredMutation.settingId.scope)
            .map((field) => ({ field, scope: group.scope })));
    if (matchingFieldEntries.length !== 1) return null;
    const { field, scope } = matchingFieldEntries[0]!;
    if (
        field.valueType !== 'string'
        || field.secretCustody !== null
        || field.redaction !== 'none'
        || field.control === 'password'
    ) {
        return null;
    }
    const fieldId = resolveDeclaredAskUserQuestionSettingFieldId(field);
    if (!fieldId) return null;
    try {
        const validator = compilePluginJsonSchema(field.valueSchema);
        if (!isValidPluginJsonSchemaValue(validator, candidate.value)) return null;
    } catch {
        return null;
    }
    return {
        sessionId: input.sessionId,
        serverId: input.serverId,
        agentId: input.agentId,
        machineId: input.machineId,
        pluginId: identity.pluginId,
        agentLocalId: identity.localId,
        dialogId: declaration.dialogId,
        settingId: candidate.settingId,
        fieldId,
        projectionGeneration,
        projectionRevision: input.projectionRevision,
        scope,
        field,
        value: candidate.value,
    };
}

function reportQuestionResponseFailure(error: unknown, requestKey: string): void {
    const disposition = readPermissionActionDisposition(error);
    if (disposition === 'outcomeUnknown') {
        markPermissionAnswerUnconfirmed(requestKey, error);
    } else if (disposition === 'awaitingApproval') {
        Modal.alert(describeQuestionResponseFailure(error));
    } else {
        alertActionFailure({ code: readActionErrorCodeV1(error), reason: describeQuestionResponseFailure(error) });
    }
}

export const projectAskUserQuestionDisplayText: ToolDisplayTextProjector = (tool, metadata, context) => {
    const normalized = normalizeAskUserQuestionInput(tool.input);
    const agentId = resolveAgentIdFromSessionMetadata(metadata);
    const behavior = agentId ? getAgentBehavior(agentId, resolveSessionMachineId(metadata), context?.accountScope) : null;
    const input = applyDeclaredTerminalNoticePresentation(normalized, normalized?.happierDialog,
        resolveDeclaredAskUserQuestionDialog(behavior, normalized?.happierDialog));
    if (!input) return [];
    if (isDismissedQuestion(tool)) return input.questions.flatMap((question, index) =>
        toolTextBlock(`tool-question-${index}-prompt`, question.question));
    if (tool.state === 'completed') {
        const keptAnswer = tool.permission?.questionAnswer ?? readAskUserQuestionResult(tool.result);
        const answers = describeRecordedAnswers(input.questions, keptAnswer);
        return input.questions.flatMap((question, index) => [
            ...toolTextBlock(`tool-question-${index}-answer-label`, context?.questionStandsAlone ? question.header ?? question.question : question.question),
            ...toolTextBlock(`tool-question-${index}-answer`, answers?.[question.answerKey]),
            // Its one line says the answer; what the answer means is read on the card it opens.
            ...(context?.questionStandsAlone ? [] : toolTextBlock(`tool-question-${index}-meaning`, describeChosenMeaning(question, readRecordedChoiceValues(question, keptAnswer)))),
        ]);
    }
    const declaration = resolveDeclaredAskUserQuestionDialog(behavior, normalized?.happierDialog);
    if (declaration?.terminalNotice && isRecord(normalized?.happierDialog) && normalized.happierDialog.mode === 'notice'
        && input.questions[0]?.options.length === 0) {
        const question = input.questions[0];
        return [
            ...toolTextBlock('tool-question-0-header', question.header),
            ...toolTextBlock('tool-question-0-prompt', question.question),
        ];
    }
    return [
        ...toolTextBlock('tool-question-title', input.title),
        ...input.questions.flatMap((question, index) => [
            ...toolTextBlock(`tool-question-${index}-header`, question.header),
            ...toolTextBlock(`tool-question-${index}-prompt`, question.question),
            ...toolTextBlock(`tool-question-${index}-description`, question.description),
            ...toolTextBlock(`tool-question-${index}-freeform-description`, question.freeform?.description),
            ...question.options.flatMap((option, optionIndex) => [
                ...toolTextBlock(`tool-question-${index}-option-${optionIndex}-label`, option.label),
                ...toolTextBlock(`tool-question-${index}-option-${optionIndex}-description`, option.description),
            ]),
        ]),
    ];
};

function formatFooterHint(hint: AskUserQuestionFooterHint): string {
    if (hint.kind === 'progress') return t('tools.askUserQuestion.progress', { answered: hint.answered, total: hint.total });
    return t('tools.askUserQuestion.hintNextStep');
}

/** The one line above the questions: who is handling it, or the assumption a non-blocking ask acts on. */
function AskUserQuestionLeadLine(props: Readonly<{ lead: AskUserQuestionLead; canAnswer: boolean }>) {
    const { lead } = props;
    if (lead.kind === 'not_blocking') {
        return (
            <Text testID="ask-user-question.lead" style={styles.leadText}>
                {t('inbox.work.question.continuing', { assumption: lead.assumption })}
            </Text>
        );
    }
    const text = lead.away === 'offline' ? t('tools.askUserQuestion.handlerOffline', { name: lead.name })
        : lead.away === 'stopped' ? t('tools.askUserQuestion.handlerStopped', { name: lead.name })
        : t(props.canAnswer ? 'askSomebody.help.lookingMayAnswer' : 'askSomebody.help.looking', { name: lead.name });
    return <Text testID="ask-user-question.lead" style={[styles.leadText, lead.away ? styles.leadAttention : null]}>{text}</Text>;
}

// Styles MUST be defined outside the component to prevent infinite re-renders
// with react-native-unistyles. The theme is passed as a function parameter.
const styles = StyleSheet.create((theme) => ({
    container: {
        gap: theme.space.s16,
    },
    questionSection: {
        gap: theme.space.s8,
    },
    headerChip: {
        alignSelf: 'flex-start',
    },
    headerText: {
        ...Typography.variant('meta', 'semiBold'),
        color: theme.colors.text.secondary,
    },
    // The question is what the person answers: it reads as the card's heading (lab session-orchestration A1).
    questionText: {
        ...Typography.variant('heading'),
        color: theme.colors.text.primary,
        marginBottom: theme.space.s8,
    },
    optionButton: {
        flexDirection: 'row',
        alignItems: 'flex-start',
        paddingVertical: theme.space.s12,
        paddingHorizontal: theme.space.s12,
        borderRadius: 8,
        backgroundColor: 'transparent',
        borderWidth: 1,
        borderColor: theme.colors.border.default,
        gap: theme.space.s10,
        // Lab `.q-opt`: a choice row is designed 44 tall (min-height), not a target-derived floor.
        minHeight: 44,
    },
    optionContent: {
        flex: 1,
    },
    optionLabel: {
        ...Typography.variant('label'),
        color: theme.colors.text.primary,
    },
    optionDescription: {
        fontSize: 13,
        color: theme.colors.text.secondary,
        marginTop: theme.space.s2,
    },
    // What answering does, then the ways forward: leaving it at the start, sending it at the end (lab `.qw`, `.q .ft`).
    footer: {
        gap: theme.space.s10,
        marginTop: -theme.space.s10,
    },
    // Lab `.bcf`: below a field of its own the buttons keep 14 from it.
    footerBelowField: {
        marginTop: -theme.space.s2,
    },
    footerWithPage: {
        marginTop: 0,
    },
    footerWithNote: {
        flexWrap: { xs: 'wrap', md: 'nowrap' },
    },
    trayAnchor: {
        flexDirection: 'row',
        alignItems: 'flex-start',
        gap: theme.space.s6,
        minWidth: 0,
    },
    trayAnchorQuestions: {
        flexShrink: 1,
        minWidth: 0,
    },
    trayAnchorQuestion: {
        ...Typography.variant('body'),
        color: theme.colors.text.primary,
    },
    trayAnchorTail: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s4,
        flexShrink: 0,
        marginLeft: 'auto',
        paddingLeft: theme.space.s12,
    },
    trayAnchorTailAlone: {
        marginLeft: 0,
        paddingLeft: 0,
    },
    trayAnchorText: {
        ...Typography.variant('meta', 'medium'),
        color: theme.colors.text.tertiary,
    },
    footerActions: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: theme.space.s10,
    },
    submitButtonTrailing: {
        marginLeft: 'auto',
    },
    footerHint: {
        ...Typography.variant('meta'),
        color: theme.colors.text.secondary,
        flexShrink: 1,
    },
    leadText: {
        ...Typography.variant('body'),
        color: theme.colors.text.secondary,
    },
    leadEmphasis: {
        ...Typography.variant('body', 'semiBold'),
        color: theme.colors.text.primary,
    },
    leadAttention: {
        color: theme.colors.state.attention.textForeground,
    },
    stateHeader: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s6,
    },
    stateTitle: {
        ...Typography.variant('body', 'semiBold'),
        color: theme.colors.text.primary,
    },
    stateByline: {
        ...Typography.variant('body'),
        color: theme.colors.text.secondary,
        flexShrink: 1,
    },
    withdrawnQuestion: {
        ...Typography.variant('body'),
        color: theme.colors.text.secondary,
    },
    answerGrid: {
        gap: theme.space.s12,
    },
    submitButton: {
        backgroundColor: theme.colors.button.primary.background,
        paddingHorizontal: theme.space.s12,
        paddingVertical: theme.space.s6,
        borderRadius: 8,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        gap: theme.space.s6,
        // The shared control height (lab `.uw-btn`); the touch target is the hit area, not this box.
        minHeight: HAPPIER_PAGE_METRICS.controlHeightPx,
    },
    submitButtonQuiet: {
        backgroundColor: 'transparent',
        borderWidth: 1,
        borderColor: theme.colors.border.default,
    },
    dismissButton: {
        backgroundColor: 'transparent',
        paddingHorizontal: theme.space.s8,
        // Its words stand on the card's text edge.
        marginLeft: -theme.space.s8,
    },
    submitButtonDisabled: {
        opacity: 0.5,
    },
    submitButtonText: {
        color: theme.colors.button.primary.tint,
        ...Typography.variant('body', 'semiBold'),
    },
    submitButtonTextQuiet: {
        color: theme.colors.text.primary,
    },
    laterButtonText: {
        ...Typography.variant('label', 'medium'),
        color: theme.colors.text.secondary,
    },
    submittedContainer: {
        gap: theme.space.s8,
    },
    // What was asked, then the answer that leads, then what that answer means.
    submittedItem: {
        gap: theme.space.s2,
    },
    submittedQuestion: {
        ...Typography.variant('body'),
        color: theme.colors.text.secondary,
    },
    submittedValue: {
        ...Typography.variant('label', 'semiBold'),
        color: theme.colors.text.primary,
    },
    submittedMeaning: {
        ...Typography.variant('body'),
        color: theme.colors.text.secondary,
    },
}));

export const AskUserQuestionView = React.memo<ToolViewProps>(({ tool, messageId, sessionId, serverId: explicitServerId, session: suppliedSession, interaction, executionRun }) => {
    const source = useSessionTranscriptSource();
    const sourceInteraction = source.useInteraction();
    const actions = source.actions;
    const isRunning = tool.state === 'running';
    const toolCallId = resolvePermissionRequestId(tool);
    const askedBelow = source.useQuestionAskedBelow?.(isRunning && executionRun === undefined ? toolCallId : null);
    const activeMatchingRequest = source.useAgentStateSelection(
        React.useCallback(
            (state) => (isRunning && toolCallId ? state?.requests?.[toolCallId] ?? null : null),
            [isRunning, toolCallId],
        ),
    );
    const completedRequest = source.useAgentStateSelection(
        React.useCallback(
            (state) => (toolCallId ? state?.completedRequests?.[toolCallId] ?? null : null),
            [toolCallId],
        ),
    );
    const presentedQuestion = React.useContext(PresentedQuestionRequest);
    const standsAlone = React.useContext(QuestionStandsAlone);
    // A question left for later is one line until the person takes it up again.
    const [takenUp, setTakenUp] = React.useState(false);
    const putOff = activeMatchingRequest?.deferred === true && presentedQuestion?.request.deferred !== true && !takenUp;
    const pendingUserActionRequest = source.usePendingUserActionRequest
        ? source.usePendingUserActionRequest(isRunning && executionRun === undefined ? toolCallId : null,
            takenUp || presentedQuestion?.request.deferred === true)
        : (() => {
            const pending = source.usePendingRequests();
            return isRunning && executionRun === undefined && toolCallId
                ? pending.userActionRequests.find((candidate) => candidate.id === toolCallId) ?? null
                : null;
        })();
    const archivedAt = source.useArchivedAt?.();
    const ownerMetadata = source.useMetadata();
    const { theme } = useUnistyles();

    // Parse input
    const cardPermission = tool.permission;
    const recordedInput = React.useMemo(() => {
        if (cardPermission?.requestCreatedAt == null) return undefined;
        return [activeMatchingRequest, completedRequest].find(candidate => candidate
            && pendingRequestOccurrenceFacts(candidate).requestCreatedAt === cardPermission.requestCreatedAt
            && candidate.turnId === cardPermission.turnId)?.arguments;
    }, [activeMatchingRequest, cardPermission?.requestCreatedAt, cardPermission?.turnId, completedRequest]);
    const agentId = resolveAgentIdFromSessionMetadata(ownerMetadata);
    const machineId = resolveSessionMachineId(ownerMetadata);
    const serverId = source.serverId ?? '';
    const accountScopeResolution = useServerCredentialAccountScopeResolution(explicitServerId ?? source.serverId);
    const accountScope = explicitServerId === undefined ? undefined
        : accountScopeResolution.kind === 'bound' ? accountScopeResolution.scope : null;
    const agentBehavior = agentId ? getAgentBehavior(agentId, machineId, accountScope) : null;
    const normalizedInput = React.useMemo(() => {
        const toolInput = normalizeAskUserQuestionInput(tool.input);
        return toolInput?.questions.length ? toolInput : normalizeAskUserQuestionInput(recordedInput) ?? toolInput;
    }, [recordedInput, tool.input]);
    const declaredDialog = resolveDeclaredAskUserQuestionDialog(
        agentBehavior,
        normalizedInput?.happierDialog,
    );
    const hasSettingMutationCandidate = React.useMemo(() => Boolean(
        readDialogId(normalizedInput?.happierDialog)
        && normalizedInput?.questions.some((question) => question.options.some((option) => option.settingMutation !== undefined)),
    ), [normalizedInput]);
    const needsAttachedTerminal = isRunning && Boolean(declaredDialog?.terminalNotice || declaredDialog?.terminalSecondaryAction);
    const attachedSessionTerminal = useOpenAttachedSessionTerminal(
        needsAttachedTerminal ? (sessionId ?? null) : null,
        source.serverId,
        suppliedSession,
    );
    const daemonMergedProjection = useDaemonMergedProjectionInputs({
        // The declared setting mutation reads the Agent and its editable settings groups.
        sections: AGENT_SCOPED_PLUGIN_SETTINGS_SECTIONS,
        machineId,
        serverId: serverId || null,
        enabled: Boolean(isRunning && sessionId && machineId && hasSettingMutationCandidate),
    });
    const daemonProjection = daemonMergedProjection.phase === 'ready'
        ? daemonMergedProjection.inputs
        : null;
    const projectionRevision = machineId && serverId
        ? getMachineContributionRegistryProjectionRevision({ machineId, serverId })
        : null;
    // This ref owns no projection or descriptor state. It lets the post-answer
    // write predicate re-resolve its declaration from the current render while
    // the canonical machine revision fences an invalidation before React can
    // render its successor projection.
    const declarationAuthorityRef = React.useRef<AskUserQuestionDeclarationAuthority | null>(null);
    declarationAuthorityRef.current = {
        accountScope,
        serverId,
        agentId,
        machineId,
        daemonProjection,
        projectionRevision,
    };
    const input = applyDeclaredTerminalNoticePresentation(
        normalizedInput,
        normalizedInput?.happierDialog,
        declaredDialog,
    );
    const questions = input?.questions ?? EMPTY_QUESTIONS;

    const presentation = presentedQuestion?.presentation ?? 'transcript';
    const transcriptTurnId = tool.permission?.turnId;
    const request = executionRun === undefined && pendingUserActionRequest
        && (presentedQuestion ? matchesQuestionFormRequest(pendingUserActionRequest, presentedQuestion.request)
            : transcriptTurnId === undefined || pendingUserActionRequest.turnId === transcriptTurnId)
        ? pendingUserActionRequest
        : undefined;
    const answeredAfterResume = request !== undefined && isQuestionAnsweredAfterResume(sourceInteraction, request);
    // Agent questions are conversational Send authority; Execution Runs keep
    // their own responder contract rather than borrowing Session actions.
    const canApprovePermissions = executionRun !== undefined
        ? executionRun.respond !== undefined && interaction?.canApprovePermissions !== false
        : actions !== null && sourceInteraction.canSendMessages && interaction?.canSendMessages !== false
            && (answeredAfterResume || (sourceInteraction.permissionDisabledReason !== 'inactive'
                && interaction?.permissionDisabledReason !== 'inactive'));
    // This exact request's place in a set's one Send.
    const requestAccountId = accountScopeResolution.kind === 'bound' ? accountScopeResolution.scope.accountId : undefined;
    const groupedQuestionId = request && sessionId ? pendingRequestOccurrenceKey({
        serverId: source.serverId, accountId: requestAccountId, sessionId, requestId: request.id, ...pendingRequestOccurrenceFacts(request),
    }) : null;
    const currentFacts = React.useRef({ request, ownerMetadata });
    currentFacts.current = { request, ownerMetadata };
    const inTray = presentation === 'tray';
    const isPhone = useDeviceType() === 'phone';
    const approvedPermission = tool.permission?.status === 'approved' ? tool.permission : undefined;
    // A request row without a native call has the request's creation time. A native
    // tool's creation time can instead be the call time, so use its completed request.
    const requestRow = toolCallId && approvedPermission && tool.startedAt == null && tool.id === toolCallId
        ? { id: toolCallId, turnId: transcriptTurnId, createdAt: tool.createdAt } : undefined;
    const knownOccurrence = request ?? requestRow;
    const knownOccurrenceCreatedAt = pendingRequestOccurrenceFacts(knownOccurrence).requestCreatedAt;
    const matchedCompletion = toolCallId && completedRequest?.status === 'approved'
        && (transcriptTurnId === undefined || transcriptTurnId === completedRequest.turnId)
        && (!knownOccurrence || (knownOccurrenceCreatedAt === undefined
            || knownOccurrenceCreatedAt === (completedRequest.createdAt ?? null))
            && (knownOccurrence.turnId === undefined || knownOccurrence.turnId === completedRequest.turnId))
        ? completedRequest : null;
    const tellLeadRequest = request ?? (matchedCompletion && toolCallId
        ? { id: toolCallId, turnId: matchedCompletion.turnId, createdAt: matchedCompletion.createdAt ?? null }
        : requestRow);
    // An answer whose result was lost may already be applied: the form is withheld until a re-read says otherwise.
    const answerRequestKey = permissionAnswerRequestKey({
        originId: executionRun === undefined ? `session:${sessionId ?? ''}` : `executionRun:${executionRun.executionRunId}`,
        serverId: source.serverId,
        permissionId: toolCallId ?? '',
        turnId: request?.turnId,
    });
    const answerUnconfirmed = usePermissionAnswerUnconfirmed(answerRequestKey) && isRunning;
    React.useEffect(() => {
        if (!isRunning) clearPermissionAnswerUnconfirmed(answerRequestKey);
    }, [isRunning, answerRequestKey]);
    // An Execution Run's caller vouches for the request by supplying a
    // responder; an answer it still holds keeps the form withdrawn.
    const hasActiveAskUserQuestionRequest = executionRun !== undefined
        ? executionRun.respond !== undefined && toolCallId !== null && !executionRun.pendingRequestIds.has(toolCallId)
        : request !== undefined;
    const withdrawn = executionRun === undefined && isRunning && activeMatchingRequest != null
        && !putOff && !hasActiveAskUserQuestionRequest;
    const waitsForMachine = executionRun === undefined && request !== undefined && requestWaitsForMachine(sourceInteraction, request);
    const eligible = isRunning && canApprovePermissions && hasActiveAskUserQuestionRequest && !waitsForMachine;
    const questionScope = accountScopeResolution.kind === 'bound' ? accountScopeResolution.scope : null;
    const runId = executionRun?.executionRunId;
    const runRequestDate = tool.permission?.date ?? null;
    const handoverRoute = React.useContext(SessionQuestionHandoverRouteContext);
    const formRequest = React.useMemo(() => {
        if (runId && toolCallId) return { id: toolCallId, turnId: transcriptTurnId, createdAt: runRequestDate };
        const claim = readSessionQuestionHandoverClaim(handoverRoute, { sessionId, serverId: source.serverId }, request);
        return request && claim ? { ...request, ...claim } : request;
    }, [handoverRoute, request, runId, runRequestDate, sessionId, source.serverId, toolCallId, transcriptTurnId]);
    const questionForm = useQuestionForm(questionScope, runId ? { runId } : sessionId, formRequest ?? tellLeadRequest, eligible, presentation);
    const { state: form, previousDraft, update: updateForm, applyPageProposal, takeHeldProposal, markPersonEdit, canEdit, isEditor, otherPresentation } = questionForm;
    // The form leaves this row for the composer or Work after it was laid out here: the row gives back its room.
    const mutateRowLayout = useTranscriptRowLayoutMutation();
    const drawnElsewhere = isRunning && otherPresentation !== undefined;
    const wasDrawnElsewhere = React.useRef(drawnElsewhere);
    React.useLayoutEffect(() => {
        if (wasDrawnElsewhere.current === drawnElsewhere) return;
        wasDrawnElsewhere.current = drawnElsewhere;
        if (drawnElsewhere) mutateRowLayout({ reason: 'content-change', sourceId: `question:${toolCallId ?? 'unknown'}` });
    }, [drawnElsewhere, mutateRowLayout, toolCallId]);
    const { selections, freeformAnswers, busy: isSubmitting, outcome: submissionOutcome } = form;
    const sendFooter = useQuestionSendGroup();
    const grouped = sendFooter !== null && executionRun === undefined;
    const settleGroupedQuestion = sendFooter?.group.settle;
    // Kept by the Home until the computer is back; the row says so on every device and after a reload.
    const containsSecret = questions.some(question => question.isSecret);
    const answerRequest = !containsSecret && toolCallId
        ? { id: toolCallId, turnId: transcriptTurnId ?? request?.turnId,
            createdAt: tool.permission?.requestCreatedAt ?? pendingRequestOccurrenceFacts(request).requestCreatedAt } : null;
    const waitingAnswerState = source.useWaitingAnswer?.(isRunning ? answerRequest : null) ?? null;
    const requestEnded = tool.permission?.status === 'canceled' || withdrawn;
    const terminalAnswer = useTranscriptRetainedAnswer(source,
        !isRunning || requestEnded ? answerRequest : null);
    const retainedAnswer = terminalAnswer ?? (waitingAnswerState && waitingAnswerState !== 'loading'
        ? { state: 'waiting' as const, answer: waitingAnswerState } : null);
    const waitingAnswer = retainedAnswer?.state === 'waiting' && !approvedPermission ? retainedAnswer.answer : null;
    const sleepingComputer = source.useSleepingComputer?.(!containsSecret && eligible && executionRun === undefined && !waitingAnswerState) ?? null;
    const unsentAnswer = (requestEnded || !isRunning) && retainedAnswer?.state === 'notSent' ? retainedAnswer.answer : null;
    const computerAway = sleepingComputer !== null
        || (!containsSecret && eligible && executionRun === undefined && !waitingAnswerState && (sourceInteraction.machineOffline === true || answeredAfterResume));
    const answersHeld = source.useAnswersHeld?.(eligible && executionRun === undefined && !waitingAnswerState) === true;
    const canInteract = eligible && !answersHeld && !waitingAnswerState && canEdit && !submissionOutcome && !isSubmitting && !answerUnconfirmed;
    const primaryAnswerRef = usePendingPromptPrimaryFocus(toolCallId, executionRun === undefined && canInteract, messageId, pendingRequestOccurrenceFacts(formRequest ?? request));
    const questionV1 = activeMatchingRequest?.questionV1 ?? completedRequest?.questionV1;
    // Whoever a person gave the question to stands on its own strip below the choices.
    const givenAway = readSessionQuestionHandoverV1(activeMatchingRequest?.currentHandler) !== undefined;
    const handler = useAskUserQuestionHandler(isRunning && !givenAway ? activeMatchingRequest?.currentHandler : undefined, source.serverId ?? null,
        isRunning && !givenAway && activeMatchingRequest?.questionV1 && sessionId
            ? { sessionId, questionV1: activeMatchingRequest.questionV1 } : undefined);
    const answeredByLabel = useAskUserQuestionAnsweredByLabel(tool.permission?.status === 'approved' ? tool.permission.answeredBy : undefined, source.serverId ?? null);
    const rememberAnchorRef = React.useRef<View>(null);
    const ownAnswerFieldRef = React.useRef<React.ComponentRef<typeof QuestionOwnAnswerField>>(null);
    const [rememberOpen, setRememberOpen] = React.useState(false);
    const [remembered, setRemembered] = React.useState(false);
    /** What became of keeping the answer that was just sent with Remember this. */
    const [keptOutcome, setKeptOutcome] = React.useState<MemoryActionOutcome | null>(null);
    const memoryScope = accountScopeResolution.kind === 'bound' ? accountScopeResolution.scope : null;
    const memorySource = React.useMemo(() => (executionRun === undefined && questionV1?.lasting === true
        && !containsSecret && memoryScope && sessionId && messageId ? { scope: memoryScope, sessionId, messageId } : null),
        [executionRun, questionV1?.lasting, containsSecret, memoryScope, sessionId, messageId]);
    const memoryDestination = React.useMemo(() => readBotQuestionMemoryDestination(memorySource ? ownerMetadata : null),
        [memorySource, ownerMetadata]);
    const correction = React.useMemo((): QuestionCorrectionTarget | null => {
        if (!memorySource || !matchedCompletion || !tellLeadRequest || !toolCallId) return null;
        const stopped = readSessionExplicitStopV1FromMetadata(ownerMetadata);
        const { values, details } = readCompletedQuestionAnswer(matchedCompletion);
        return {
            kind: 'question', source: memorySource, questions,
            occurrence: { ...memorySource.scope, sessionId: memorySource.sessionId, requestId: toolCallId,
                ...pendingRequestOccurrenceFacts(tellLeadRequest) },
            answer: values || details != null ? { values: values ?? undefined, details } : undefined,
            askingSession: {
                archivedAt: archivedAt ?? undefined, machineId: machineId ?? undefined,
                canWrite: actions !== null && sourceInteraction.canSendMessages && interaction?.canSendMessages !== false,
                workEnded: stopped != null && 'requestedAtMs' in stopped,
            },
        };
    }, [memorySource, matchedCompletion, tellLeadRequest, toolCallId, ownerMetadata, questions, archivedAt, machineId, actions,
        sourceInteraction.canSendMessages, interaction?.canSendMessages]);
    const botMemory = useBotQuestionMemory(memorySource, memoryDestination,
        submissionOutcome === 'answered' || tool.permission?.status === 'approved', correction);
    const { state: botMemoryState, refresh: refreshBotMemory } = botMemory;
    const hasBotMemory = memoryDestination.kind !== 'unavailable' || memoryDestination.reason !== 'not_bot';
    const rememberedInCard = hasBotMemory ? botMemoryState.kind === 'saved' : remembered;

    // A Run's card answers through its own responder, so the transcript around it (read-only) can't say why it waits.
    const disabledReason = canApprovePermissions && waitsForMachine ? 'machineAway'
        : interaction?.permissionDisabledReason ?? (executionRun === undefined ? sourceInteraction.permissionDisabledReason : undefined);
    const disabledMessage = executionRun !== undefined && disabledReason === undefined
        ? undefined
        : resolvePermissionDisabledMessage(disabledReason, 'question');
    const attachedTerminalNotice = Boolean(
        declaredDialog?.terminalNotice
        && isRecord(normalizedInput?.happierDialog)
        && normalizedInput.happierDialog.mode === 'notice'
        && questions[0]?.options.length === 0,
    );
    const transcriptContentDemanded = useTranscriptRowContentDemand();
    const showsQuestionHelp = transcriptContentDemanded && eligible && canEdit && !attachedTerminalNotice && !submissionOutcome
        && !waitingAnswerState && !isDismissedQuestion(tool);
    const occurrence = React.useMemo(() => {
        if (!showsQuestionHelp || !questionScope || !formRequest) return null;
        const asker = runId ? { runId } : sessionId ? { sessionId } : null;
        return asker ? { ...questionScope, ...asker, requestId: formRequest.id, ...pendingRequestOccurrenceFacts(formRequest) } : null;
    }, [formRequest, questionScope, runId, sessionId, showsQuestionHelp]);
    const questionHelp = useQuestionHelp({
        scope: occurrence ? questionScope : null, occurrence, questions, editor: questionForm, canAnswer: canInteract, request: sessionId ? activeMatchingRequest : null,
    });
    const attachedTerminalSecondaryAction = declaredDialog?.terminalSecondaryAction;
    const canOpenAttachedTerminal = Boolean(
        source.navigate !== null && source.actions !== null && sessionId && isRunning && canApprovePermissions && attachedSessionTerminal.available,
    );
    const attachedTerminalUnavailableMessage = resolveAttachedTerminalUnavailableMessage(
        attachedSessionTerminal.unavailableReason,
    );

    const firstQuestion = questions[0];
    const keyChoiceIndex = input?.projectSecret
        ? firstQuestion?.options.findIndex(option => option.answerValue === input.projectSecret?.choiceId) ?? -1 : -1;
    // Advice or the question's page can select the choice that gives a key; only its row, which saves the key, answers with it.
    const isAnswered = React.useCallback((candidate: QuestionFormState, givenChoiceIndex?: number) => areAllQuestionsAnswered(questions, candidate)
        && (givenChoiceIndex === keyChoiceIndex || !candidate.selections.get(0)?.has(keyChoiceIndex)), [keyChoiceIndex, questions]);
    const allQuestionsAnswered = isAnswered(form);
    const composerQuestion = canInteract && inTray && sendFooter?.single && !attachedTerminalNotice
        && questions.length === 1 && firstQuestion?.freeform && firstQuestion.selection !== 'multiple'
        && !firstQuestion.isSecret ? firstQuestion : null;

    const editForm = React.useCallback((produce: (current: QuestionFormState) => QuestionFormState) => {
        if (!canInteract || !isEditor()) return;
        updateForm(produce);
    }, [canInteract, isEditor, updateForm]);

    const watchWithdrawal = React.useMemo(() => {
        const home = source.serverId;
        if (!grouped || !home || !sessionId || !request || accountScopeResolution.kind !== 'bound') return undefined;
        const { accountId } = accountScopeResolution.scope;
        return (withdraw: () => void) => watchQuestionWithdrawal({ serverId: home, sessionId }, accountId, request, withdraw);
    }, [grouped, source.serverId, sessionId, accountScopeResolution, request]);
    const handleSubmit = React.useCallback(async (composerText?: string, detached = false, remember?: Readonly<{
        decision: BotQuestionMemoryDecision;
        onSettled: (result: ActionExecuteResult) => void;
    }>, choiceIndex?: number): Promise<GroupedQuestionResult> => {
        if ((!sessionId && executionRun === undefined) || !canInteract || !isEditor(detached)) return 'replaced';
        if (composerText !== undefined && !composerQuestion) return 'replaced';
        const answerForm = composerText !== undefined && composerQuestion
            ? editFreeformAnswer(form, composerQuestion, 0, composerText)
            : choiceIndex !== undefined ? toggleQuestionOption(form, 0, choiceIndex, false) : form;
        if (!isAnswered(answerForm, choiceIndex)) return 'replaced';
        const { selections, freeformAnswers, notes } = answerForm;

        const { answers, answerDetails } = buildQuestionFormAnswers(questions, answerForm);

        const ordinaryDraft = containsSecret ? {
            selections: new Map<number, ReadonlySet<number>>([...selections].filter(([index]) => !questions[index]?.isSecret)),
            freeformAnswers: new Map<number, string>([...freeformAnswers].filter(([index]) => !questions[index]?.isSecret)),
            notes: new Map<number, string>([...notes].filter(([index]) => !questions[index]?.isSecret)),
        } : undefined;

        try {
            if (!toolCallId) {
                Modal.alert(t('common.error'), t('errors.missingPermissionId'));
                return 'replaced';
            }

            if (executionRun !== undefined) {
                const respond = executionRun.respond;
                if (respond === undefined || executionRun.pendingRequestIds.has(toolCallId)) return 'replaced';
                updateForm(current => ({ ...current, ...ordinaryDraft, busy: true }));
                await respond({ requestId: toolCallId, answers,
                    ...(Object.keys(answerDetails).length > 0 ? { answerDetails } : {}) });
                updateForm(current => ({ ...current, outcome: 'answered' }));
                return 'sent';
            }
            if (!sessionId || !actions) return 'replaced';

            if (!request || !currentFacts.current.request || !matchesQuestionFormRequest(currentFacts.current.request, request)) {
                return 'replaced';
            }

            const selectedSettingMutationCandidates = [...selections].flatMap(([questionIndex, selectedIndexes]) => (
                [...selectedIndexes]
                    .map((optionIndex) => questions[questionIndex]?.options?.[optionIndex]?.settingMutation)
                    .filter((candidate): candidate is unknown => candidate !== undefined)
            ));
            const submittingDeclarationAuthority = declarationAuthorityRef.current;
            const declaredMutation = selectedSettingMutationCandidates.length === 1 && submittingDeclarationAuthority
                ? resolveDeclaredAskUserQuestionSettingMutation({
                    sessionId,
                    serverId: submittingDeclarationAuthority.serverId,
                    agentId: submittingDeclarationAuthority.agentId,
                    machineId: submittingDeclarationAuthority.machineId,
                    behavior: submittingDeclarationAuthority.agentId
                        ? getAgentBehavior(
                            submittingDeclarationAuthority.agentId,
                            submittingDeclarationAuthority.machineId,
                            submittingDeclarationAuthority.accountScope,
                        )
                        : null,
                    daemonProjection: submittingDeclarationAuthority.daemonProjection,
                    projectionRevision: submittingDeclarationAuthority.projectionRevision,
                    dialog: input?.happierDialog,
                    candidate: selectedSettingMutationCandidates[0],
                })
                : null;
            updateForm(current => ({ ...current, ...ordinaryDraft, busy: true }));

            const outcome = await sendQuestionAnswer({
                answer: actions.answerUserAction,
                request: formRequest ?? request,
                payload: { answers, answerDetails },
                ...(containsSecret ? { liveQuestionAnswer: true } : {}),
                requestKey: answerRequestKey,
                reportFailure: grouped ? undefined : error => reportQuestionResponseFailure(error, answerRequestKey),
                ...(remember && memorySource ? { remember: {
                    save: async () => {
                        const reviewed = await botQuestionMemory.read(memorySource, memoryDestination);
                        return botQuestionMemory.save(memorySource, reviewed, remember.decision);
                    },
                    onSettled: result => {
                        refreshBotMemory();
                        remember.onSettled(result);
                    },
                } } : {}),
                onAccepted: () => markTranscriptPromptAnswered(source, toolCallId, {
                    ...pendingRequestOccurrenceFacts(request), accountId: requestAccountId,
                }),
            });
            if (outcome !== 'sent' && outcome !== 'waiting') return outcome;
            // The requester has accepted this answer, so the interaction is
            // terminal here. Remembering the choice is a SEPARATE outcome: a
            // failed preference write must be reported as such and must never
            // re-offer submit for a request that has already been answered.
            // An answer the Home still keeps isn't terminal: the Agent may refuse it, and then the form is open again.
            if (outcome !== 'waiting') updateForm(current => ({
                ...current,
                ...(ordinaryDraft ?? { selections, freeformAnswers, notes }),
                outcome: 'answered',
            }));
            const currentOwnerMetadata = currentFacts.current.ownerMetadata;
            const currentServerId = source.serverId ?? '';
            const currentAgentId = resolveAgentIdFromSessionMetadata(currentOwnerMetadata);
            const currentMachineId = resolveSessionMachineId(currentOwnerMetadata);
            if (
                declaredMutation
                && currentServerId === declaredMutation.serverId
                && currentAgentId === declaredMutation.agentId
                && currentMachineId === declaredMutation.machineId
            ) {
                try {
                    await persistDeclaredAskUserQuestionSetting({
                        ...declaredMutation,
                        resolveCurrentDeclaration: () => {
                            const currentAuthority = declarationAuthorityRef.current;
                            if (!currentAuthority) return null;
                            return resolveDeclaredAskUserQuestionSettingMutation({
                                sessionId,
                                serverId: currentAuthority.serverId,
                                agentId: currentAuthority.agentId,
                                machineId: currentAuthority.machineId,
                                behavior: currentAuthority.agentId
                                    ? getAgentBehavior(currentAuthority.agentId, currentAuthority.machineId, currentAuthority.accountScope)
                                    : null,
                                daemonProjection: currentAuthority.daemonProjection,
                                projectionRevision: currentAuthority.projectionRevision,
                                dialog: input?.happierDialog,
                                candidate: selectedSettingMutationCandidates[0],
                            });
                        },
                    });
                } catch (preferenceError) {
                    Modal.alert(
                        t('common.error'),
                        preferenceError instanceof Error
                            ? preferenceError.message
                            : t('errors.failedToSendMessage'),
                    );
                }
            }
            return outcome;
        } catch (error) {
            return readQuestionSendFailure(error, answerRequestKey,
                grouped ? undefined : failure => reportQuestionResponseFailure(failure, answerRequestKey));
        } finally {
            updateForm(current => ({ ...current, busy: false }));
        }
    }, [
        sessionId,
        executionRun,
        requestAccountId,
        source,
        actions,
        canInteract,
        explicitServerId,
        suppliedSession,
        questions,
        form,
        isAnswered,
        composerQuestion,
        input?.happierDialog,
        toolCallId,
        answerRequestKey,
        request,
        formRequest,
        isEditor,
        updateForm,
        containsSecret,
        grouped,
        memorySource,
        memoryDestination,
        refreshBotMemory,
    ]);

    const handleDismiss = React.useCallback(async () => {
        if (!toolCallId || !canInteract || !isEditor()) return;
        const respond = (() => {
            if (executionRun !== undefined) {
                const send = executionRun.respond;
                if (!send || executionRun.pendingRequestIds.has(toolCallId)) return null;
                return () => send({ requestId: toolCallId, approved: false });
            }
            if (!sessionId || !actions || !request || !currentFacts.current.request || !matchesQuestionFormRequest(currentFacts.current.request, request)) return null;
            const decline = formRequest ?? request;
            return () => actions.answerUserAction({ id: toolCallId, decision: 'reject',
                ...questionHandoverClaim(decline),
                ...(decline.turnId ? { turnId: decline.turnId } : {}),
                ...(pendingRequestOccurrenceFacts(decline).requestCreatedAt === undefined
                    ? {} : { requestCreatedAt: pendingRequestOccurrenceFacts(decline).requestCreatedAt }) });
        })();
        if (!respond) return;
        updateForm(current => ({ ...current, busy: true }));
        try {
            const outcome = await respond();
            if (executionRun === undefined) markTranscriptPromptAnswered(source, toolCallId, {
                ...pendingRequestOccurrenceFacts(request), accountId: requestAccountId,
            });
            if (grouped && groupedQuestionId) settleGroupedQuestion?.([groupedQuestionId]);
            if (outcome !== 'waiting') updateForm(current => ({ ...current, outcome: 'dismissed' }));
        } catch (error) {
            reportQuestionResponseFailure(error, answerRequestKey);
        } finally {
            updateForm(current => ({ ...current, busy: false }));
        }
    }, [sessionId, toolCallId, actions, executionRun, canInteract, source, answerRequestKey, request, formRequest, isEditor, updateForm, grouped, groupedQuestionId, settleGroupedQuestion, requestAccountId]);

    // A Bot asks again only when the person comes back to it: its question can wait, where another one is dismissed.
    const laterCreatedAt = pendingRequestOccurrenceFacts(request).requestCreatedAt;
    const canPutOff = standsAlone && !grouped && !presentedQuestion?.request.deferred && request?.source === SESSION_NEEDS_YOU_RAISE_ACTION_ID_V1
        && laterCreatedAt != null && !givenAway && activeMatchingRequest?.currentHandler?.kind === 'person' && readSessionBotV1(ownerMetadata?.bot) !== null;
    const handleLater = async () => {
        if (!canInteract || !isEditor() || !actions || !request || laterCreatedAt == null) return;
        updateForm(current => ({ ...current, busy: true }));
        try {
            await actions.answerUserAction({ id: request.id, disposition: 'later', requestCreatedAt: laterCreatedAt,
                ...(request.turnId ? { turnId: request.turnId } : {}) });
            setTakenUp(false);
        } catch (error) {
            reportQuestionResponseFailure(error, answerRequestKey);
        } finally {
            updateForm(current => ({ ...current, busy: false }));
        }
    };

    // An agent asks whether its answers to somebody outside may go out without asking (lab agents-at-work-1227).
    const answerConsent = questionV1?.proposal?.actionRef === SEND_CHANNEL_ANSWER_ACTION_REF ? questionV1.proposal : null;
    const [consentOutcome, setConsentOutcome] = React.useState<SessionAnswerConsentOutcomeV1 | null>(null);
    const ownsSession = useSessionOwnedByViewer(answerConsent && sessionId ? sessionId : null, source.serverId);
    const consentTarget = React.useMemo(() => normalizeSessionAddress(source.serverId, sessionId), [source.serverId, sessionId]);
    const onConsentAnswered = (outcome: SessionAnswerConsentOutcomeV1) => {
        setConsentOutcome(outcome);
        updateForm(current => ({ ...current, outcome: 'answered' }));
        if (toolCallId) markTranscriptPromptAnswered(source, toolCallId, { ...pendingRequestOccurrenceFacts(request), accountId: requestAccountId });
    };

    const answerOff = isSubmitting || answerUnconfirmed;
    // In a set the window has the one Send, and leaving a question out needs no button of its own.
    const showActions = presentation !== 'set' && (canInteract || isSubmitting || answerUnconfirmed);
    const dismissInBar = grouped && sendFooter.single && groupedQuestionId !== null;
    // Asking somebody, and dismissing once more, stand in the "…" of the card's head.
    // The head keeps the node it is given, so what the menu calls stays the same function from one render to the next.
    const askFromMenu = useEventCallback(questionHelp.open);
    const dismissFromMenu = useEventCallback(() => { void handleDismiss(); });
    const answersInFoot = presentedQuestion?.answersInFoot === true;
    const mayAsk = questionHelp.mayAsk;
    const offersMenu = showActions && !answerConsent && (mayAsk || answersInFoot || canPutOff);
    const questionMenu = React.useMemo(() => offersMenu
        ? <QuestionMenu onAsk={mayAsk ? askFromMenu : undefined} onDismiss={dismissFromMenu} disabled={answerOff} />
        : null, [offersMenu, mayAsk, askFromMenu, dismissFromMenu, answerOff]);
    // A question in the conversation, or on a page of its own, has no card head.
    const hasCardHead = React.useContext(ToolHeaderActionsContext) !== null;
    useToolHeaderActions(questionMenu);
    const dismissAction = React.useMemo(() => showActions ? (
        <PermissionDecisionButton
            testID="ask-user-question.dismiss"
            hitReach={theme.space.s12 / 2}
            accessibilityRole="button"
            accessibilityLabel={t('tools.askUserQuestion.dismiss')}
            accessibilityState={{ disabled: answerOff, busy: isSubmitting }}
            // Dismissing is the rare way out: words, beside the one button that answers.
            style={[styles.submitButton, styles.dismissButton, answerOff && styles.submitButtonDisabled]}
            onPress={handleDismiss}
            disabled={answerOff}
            activeOpacity={0.7}
        >
            <Text style={[styles.submitButtonText, styles.submitButtonTextQuiet]}>{t('tools.askUserQuestion.dismiss')}</Text>
        </PermissionDecisionButton>
    ) : null, [showActions, theme, isSubmitting, answerOff, handleDismiss]);

    // A small page is answered at one glance: what the person adds stands in the foot instead of the hint. A phone's
    // tray keeps that room for the answer, so there the note follows the answer.
    const pageAlone = (!grouped || sendFooter.single) && questions.length === 1 && questions[0]?.page !== undefined;
    const noteInFoot = pageAlone && showActions && questions[0]?.canonical === true && questions[0].allowNote === true && !questions[0].isSecret
        && !(dismissInBar && isPhone);
    // A small page suggests the answer; the button says that Happier is what sends it.
    const submitLabel = t(questions.some(question => question.page) ? 'tools.askUserQuestion.sendAnswer' : 'tools.askUserQuestion.submit');
    const noteField = React.useMemo(() => noteInFoot
        ? <QuestionNoteField form={form} questionIndex={0} canInteract={canInteract} onChange={editForm} onPersonEdit={markPersonEdit} />
        : null, [noteInFoot, form, canInteract, editForm, markPersonEdit]);
    // The tray's Send stands in its own foot, so the note goes there with it.
    useQuestionFootNote(dismissInBar ? noteField : null);

    const rememberAnswer: RememberQuestionAnswer | undefined = memorySource && memoryDestination.kind !== 'unavailable' ? {
        destination: memoryDestination,
        send: (decision, onSettled) => handleSubmit(undefined, false, { decision, onSettled }),
    } : undefined;

    // A proposal stands for its own question: it can come without any other, and its two buttons answer all of it.
    const recordedConsent = consentOutcome ?? tool.permission?.questionAnswer?.answerConsentOutcome ?? matchedCompletion?.answerConsentOutcome;
    if (recordedConsent || answerConsent) {
        if (recordedConsent || isDismissedQuestion(tool) || tool.state === 'completed') {
            return <ToolSectionView><AnswerConsentSettled allowed={recordedConsent === 'allowed'} sentence={answerConsent?.sentence ?? null} /></ToolSectionView>;
        }
        if (!requestEnded && answerConsent && request && request.createdAt !== null && consentTarget) {
            return (
                <ToolSectionView>
                    {/* A set's one Send leaves it out. */}
                    {grouped ? <WaitingQuestionEntry /> : null}
                    <AnswerConsentProposal proposal={answerConsent} request={{ id: request.id, createdAt: request.createdAt }}
                        target={consentTarget} owned={ownsSession} disabled={!canInteract || answerOff} onAnswered={onConsentAnswered} />
                </ToolSectionView>
            );
        }
    }

    if (questions.length === 0 && !(answerConsent && requestEnded)) return null;

    if (attachedTerminalNotice && tool.state !== 'completed') {
        const question = questions[0];
        return (
            <ToolSectionView>
                <View testID="ask-user-question" style={styles.container}>
                    <View style={styles.questionSection}>
                        <View style={styles.headerChip}>
                            <ToolFindText messageId={messageId} blockId="tool-question-0-header" text={question?.header ?? ''} style={styles.headerText} />
                        </View>
                        <ToolFindText messageId={messageId} blockId="tool-question-0-prompt" text={question?.question ?? ''} style={styles.questionText} />
                        {canOpenAttachedTerminal && attachedTerminalSecondaryAction ? (
                            <TouchableOpacity
                                testID="ask-user-question.open-attached-terminal"
                                accessibilityRole="button"
                                accessibilityLabel={t(attachedTerminalSecondaryAction!.labelKey)}
                                style={styles.optionButton}
                                onPress={attachedSessionTerminal.open}
                                activeOpacity={0.7}
                            >
                                <Icon name="terminal" size={20} color={theme.colors.text.secondary} />
                                <View style={styles.optionContent}>
                                    <Text style={styles.optionLabel}>{t(attachedTerminalSecondaryAction!.labelKey)}</Text>
                                    <Text style={styles.optionDescription}>{t(attachedTerminalSecondaryAction!.descriptionKey)}</Text>
                                </View>
                            </TouchableOpacity>
                        ) : !canApprovePermissions ? (
                            disabledMessage === undefined ? null : <Text style={styles.optionDescription}>{disabledMessage}</Text>
                        ) : attachedTerminalSecondaryAction && isRunning && attachedTerminalUnavailableMessage ? (
                            <Text
                                testID="ask-user-question.attached-terminal-unavailable"
                                style={styles.optionDescription}
                            >
                                {attachedTerminalUnavailableMessage}
                            </Text>
                        ) : null}
                    </View>
                </View>
            </ToolSectionView>
        );
    }

    if (putOff && isRunning) {
        return (
            <ToolSectionView>
                <QuestionLine testID="ask-user-question.for-later" icon="circle"
                    action={canApprovePermissions ? { testID: 'ask-user-question.take-up', label: t('tools.askUserQuestion.doItNow'), onPress: () => setTakenUp(true) } : undefined}>
                    {`${t('tools.askUserQuestion.forLater')}: ${questions.map(question => question.header ?? question.question).join(' · ')}`}
                </QuestionLine>
            </ToolSectionView>
        );
    }

    // The asker withdrew it: the reason replaces the form; nothing is left to answer. An answer given before that stays below.
    if (!submissionOutcome && !waitingAnswer && !unsentAnswer && requestEnded) {
        const reason = tool.permission?.status === 'canceled'
            ? tool.permission.canceledCause === 'run_ended' ? t('tools.askUserQuestion.withdrawnHelperEnded')
                : tool.permission.canceledCause === 'run_turn_stopped' ? t('tools.askUserQuestion.withdrawnHelperStopped')
                : tool.permission.reason
            : archivedAt != null ? t('workflows.events.sessionArchived') : null;
        return (
            <ToolSectionView>
                <View testID="ask-user-question.withdrawn" style={styles.submittedContainer}>
                    <View style={styles.stateHeader}>
                        <Text style={styles.stateTitle}>{t('tools.askUserQuestion.withdrawn')}</Text>
                        {reason ? <Text style={styles.stateByline} numberOfLines={1}>{` · ${reason}`}</Text> : null}
                    </View>
                    {answerConsent ? <Text style={styles.withdrawnQuestion}>{answerConsent.sentence}</Text> : null}
                    {questions.map((q, qIndex) => (
                        <ToolFindText key={`${q.answerKey}:${qIndex}`} messageId={messageId} blockId={`tool-question-${qIndex}-prompt`} text={q.question} style={styles.withdrawnQuestion} />
                    ))}
                </View>
            </ToolSectionView>
        );
    }

    // An ended question shows the person's answer itself; beside somebody else's answer, this line names the person's own.
    const unsentNotice = unsentAnswer ? (
        <PermissionAnswerWaitingNotice question notSent={requestEnded ? 'ended' : 'overtaken'} testIDPrefix="ask-user-question"
            answer={requestEnded ? undefined : Object.values(describeRecordedAnswers(questions, unsentAnswer) ?? {}).join('; ') || undefined} />
    ) : null;
    if (submissionOutcome === 'dismissed' || isDismissedQuestion(tool) || waitingAnswer?.approved === false
        || (requestEnded && unsentAnswer?.approved === false)) {
        return (
            <ToolSectionView>
                <View testID="ask-user-question.dismissed" style={styles.submittedContainer}>
                    <Text style={styles.stateTitle}>{t('tools.askUserQuestion.dismissed')}</Text>
                    {questions.map((q, qIndex) => (
                        <ToolFindText key={`${q.answerKey}:${qIndex}`} messageId={messageId} blockId={`tool-question-${qIndex}-prompt`} text={q.question} style={styles.withdrawnQuestion} />
                    ))}
                    {waitingAnswer ? <WaitingQuestionEntry /> : null}
                    {/* Resuming the Session just closes a dismissed question: the agent gets no word of it. */}
                    {waitingAnswer && !sourceInteraction.processLost ? <PermissionAnswerWaitingNotice question testIDPrefix="ask-user-question" /> : null}
                    {unsentNotice}
                </View>
            </ToolSectionView>
        );
    }

    if ((answersHeld || waitingAnswerState === 'loading') && !submissionOutcome) {
        return (
            <ToolSectionView>
                <View style={styles.submittedContainer}>
                    {questions.map((q, qIndex) => (
                        <ToolFindText key={`${q.answerKey}:${qIndex}`} messageId={messageId} blockId={`tool-question-${qIndex}-prompt`} text={q.question} style={styles.withdrawnQuestion} />
                    ))}
                    <PermissionAnswerWaitingNotice loading testIDPrefix="ask-user-question" />
                </View>
            </ToolSectionView>
        );
    }

    // Show submitted state
    if (submissionOutcome === 'answered' || waitingAnswer || unsentAnswer || tool.state === 'completed') {
        // A question the agent stopped asking shows what the person chose; one somebody else answered keeps that answer.
        const recordedAnswer = waitingAnswer ?? (requestEnded ? unsentAnswer : null) ?? tool.permission?.questionAnswer ?? readAskUserQuestionResult(tool.result);
        const answersFromResult = describeRecordedAnswers(questions, recordedAnswer);
        const recordedDetails = readRecordedAnswerDetails(recordedAnswer);
        const secretAnswers = tool.permission?.questionAnswer?.secretAnsweredQuestionIds;
        const answerRows = questions.map((q, qIndex) => {
            // Only that it was given; the form can't be sent without it, so this device knows before the receipt arrives.
            if (q.isSecret) return { key: `${q.answerKey}:${qIndex}`, qIndex, label: q.header ?? q.question, header: q.header, question: q.question,
                value: submissionOutcome === 'answered' || secretAnswers?.includes(q.answerKey) ? t('tools.askUserQuestion.secretGiven') : '', meaning: undefined, choiceValue: undefined };
            // A recorded answer comes from the Home, where another device may have answered.
            const selected = recordedAnswer ? undefined : selections.get(qIndex);
            const options = Array.isArray(q.options) ? q.options : [];
            const freeform = recordedAnswer ? { value: '', present: false } : resolveFreeformAnswer(q, qIndex, freeformAnswers);
            const selectedLabels =
                options.length === 0
                    ? (freeform.value.length > 0 || freeform.present
                        ? freeform.value
                        : answersFromResult?.[q.answerKey])
                    : (q.selection === 'multiple' && (selected?.size || freeform.value.length > 0)
                        ? [
                            ...Array.from(selected ?? [])
                                .map(optIndex => options[optIndex]?.label)
                                .filter((label): label is string => Boolean(label)),
                            ...(freeform.value.length > 0 ? [freeform.value] : []),
                        ].join(', ')
                        : freeform.value.length > 0
                        ? freeform.value
                        : (selected && selected.size > 0
                            ? Array.from(selected)
                                .map(optIndex => options[optIndex]?.label)
                                .filter(Boolean)
                                .join(', ')
                            : answersFromResult?.[q.answerKey]));
            const chosenValues = selected && selected.size > 0
                ? Array.from(selected).map(optIndex => options[optIndex]?.answerValue).filter((value): value is string => Boolean(value))
                : readRecordedChoiceValues(q, recordedAnswer);
            const hasAnswer = chosenValues.some(value => value.trim())
                || Boolean((recordedAnswer ? recordedDetails?.[q.answerKey]?.freeText : freeform.value)?.trim());
            return { key: `${q.answerKey}:${qIndex}`, qIndex, label: q.header ?? q.question, header: q.header, question: q.question,
                value: selectedLabels ?? '', answer: hasAnswer ? selectedLabels : undefined,
                meaning: describeChosenMeaning(q, chosenValues), choiceValue: chosenValues.length === 1 ? chosenValues[0] : undefined };
        });
        const thisClient = readAnsweringClientCategory();
        const answeredElsewhere = submissionOutcome !== 'answered' && completedRequest?.answeringClientCategory !== undefined
            && thisClient !== undefined && completedRequest.answeringClientCategory !== thisClient;
        const canRemember = !containsSecret && questionV1?.lasting === true && !waitingAnswer && !unsentAnswer && Boolean(messageId && sessionId && source.serverId);
        const rememberSeed: SaveMemoryDecisionSeed | null = canRemember && messageId && sessionId && source.serverId ? {
            sourceMessageRef: { kind: 'session', session: { serverId: source.serverId, sessionId }, messageId },
            text: answerRows.map((row) => answerRows.length > 1 ? `${row.label}: ${row.value}` : row.value).join('; '),
            reason: answerRows.find((row) => row.meaning)?.meaning ?? '',
        } : null;
        const tellableRows = !waitingAnswer && !(requestEnded && unsentAnswer) && !questions.some((q) => q.isSecret)
            ? answerRows.flatMap(row => row.answer?.trim()
                ? [{ question: row.question, answer: row.answer, choiceValue: row.choiceValue }] : [])
            : [];
        const tellableAnswer = tellableRows.length > 0 ? {
            question: tellableRows.map(row => row.question).join(' · '),
            answer: tellableRows.map(row => row.answer).join('; '),
            decisions: tellableRows,
        } : null;
        const answerer = tool.permission?.answeredBy;
        const answeredByReader = answerer?.kind === 'person' && answerer.accountId === requestAccountId;
        const keepable = rememberSeed && !rememberedInCard && !(hasBotMemory && (botMemoryState.kind === 'reading' || keptOutcome === 'applied' || keptOutcome === 'pending'));
        const changeable = botMemoryState.kind === 'saved' && correction !== null && canCorrect(correction).ok;
        return (
            <ToolSectionView>
                <View
                    style={standsAlone ? undefined : styles.submittedContainer}
                    accessibilityLiveRegion="polite"
                >
                    {standsAlone ? <>
                        <AnsweredQuestion rows={answerRows} questions={questions} messageId={messageId} byline={answeredByReader ? null : answeredByLabel}
                            recorded={recordedAnswer ?? buildQuestionFormAnswers(questions, form)}
                            kept={botMemoryState.kind === 'saved' ? botMemoryState : null}
                            onChange={changeable ? botMemory.change : undefined}
                            onRemember={keepable ? () => setRememberOpen(true) : undefined} rememberRef={rememberAnchorRef}
                            renderPicture={(picture, role, testID) => <QuestionKeptPicture serverId={source.serverId ?? undefined} picture={picture} role={role} testID={testID} />} />
                        {keptOutcome === null || keptOutcome === 'applied' || rememberedInCard ? null : (
                            <Text testID="ask-user-question.not-remembered" style={styles.stateByline}>
                                {t(keptOutcome === 'pending' ? 'memoryContext.memory.pending' : 'tools.askUserQuestion.notRemembered')}
                            </Text>
                        )}
                    </> : <View style={styles.answerGrid}>
                        {answerRows.map((row) => (
                            <View key={row.key} style={styles.submittedItem}>
                                <ToolFindText messageId={messageId} blockId={`tool-question-${row.qIndex}-answer-label`} text={row.question} style={styles.submittedQuestion} />
                                {row.value ? <ToolFindText messageId={messageId} blockId={`tool-question-${row.qIndex}-answer`} text={row.value} style={styles.submittedValue} /> : null}
                                {row.meaning ? <ToolFindText messageId={messageId} blockId={`tool-question-${row.qIndex}-meaning`}
                                    testID={`ask-user-question.meaning:${row.qIndex}`} text={row.meaning} style={styles.submittedMeaning} /> : null}
                            </View>
                        ))}
                    </View>}
                    {standsAlone || (requestEnded && unsentAnswer) ? null : (
                        <View style={styles.stateHeader}>
                            <Icon name="check" size={14} color={theme.colors.text.tertiary} />
                            <Text style={styles.stateByline}>{answeredByLabel ?? t('tools.askUserQuestion.answered')}</Text>
                            {answeredElsewhere ? <Text style={styles.stateByline}>{` · ${t('tools.askUserQuestion.answeredElsewhere')}`}</Text> : null}
                        </View>
                    )}
                    {waitingAnswer ? <><WaitingQuestionEntry /><PermissionAnswerWaitingNotice question testIDPrefix="ask-user-question" /></> : null}
                    {unsentNotice}
                    {rememberSeed && !standsAlone ? (
                        <View style={styles.footer}>
                            <Text style={styles.footerHint}>{t('tools.askUserQuestion.lasting')}</Text>
                            <View ref={rememberAnchorRef} collapsable={false}>
                                <RoundButton
                                    testID="ask-user-question.remember"
                                    size="small"
                                    display="secondary"
                                    title={rememberedInCard ? t('tools.askUserQuestion.remembered') : t('tools.askUserQuestion.rememberThis')}
                                    disabled={rememberedInCard}
                                    onPress={() => setRememberOpen(true)}
                                />
                            </View>
                        </View>
                    ) : null}
                    {!inTray && executionRun === undefined && sessionId && tellLeadRequest && tellableAnswer ? (
                        <TellLeadNote
                            home={accountScopeResolution.kind === 'bound' ? accountScopeResolution.scope : null}
                            workerSessionId={sessionId}
                            request={tellLeadRequest}
                            context={matchedCompletion?.questionV1 ?? (request ? activeMatchingRequest?.questionV1 : undefined)}
                            answer={tellableAnswer}
                            answerCommittedAt={matchedCompletion?.completedAt}
                            answeredBy={approvedPermission?.answeredBy ?? matchedCompletion?.answeredBy}
                            answeredHere={submissionOutcome === 'answered'}
                            presentation={presentation}
                        />
                    ) : null}
                    {rememberOpen && rememberSeed ? (
                        <SaveMemoryDecisionSheet
                            seed={rememberSeed}
                            anchorRef={rememberAnchorRef}
                            onClose={() => setRememberOpen(false)}
                            onSaved={() => {
                                setRememberOpen(false);
                                if (hasBotMemory) refreshBotMemory();
                                else setRemembered(true);
                            }}
                        />
                    ) : null}
                </View>
            </ToolSectionView>
        );
    }

    if (isRunning && otherPresentation && (otherPresentation !== 'tray' || inTray)) {
        return (
            <ToolSectionView>
                <Text testID="ask-user-question.answering-elsewhere" style={styles.trayAnchorText}>
                    {t('sessionWork.questionOpenElsewhere')}
                </Text>
            </ToolSectionView>
        );
    }

    // Asked outside this row: in the composer's tray, or in a Run's own card.
    const askedOutside = isRunning && executionRun === undefined && askedBelow !== undefined;
    if (askedOutside || (isRunning && otherPresentation === 'tray')) {
        const pointsBelow = !askedOutside || askedBelow;
        const anchorTestID = askedOutside ? 'ask-user-question.asked-outside' : 'ask-user-question.answering-in-tray';
        const showsQuestions = !isPhone || !pointsBelow;
        return (
            <ToolSectionView>
                {/* What was asked stays where it was asked, whole, beside where it is answered (lab R6 A1).
                    A phone shows the row right above the tray, so there only the pointer stays. */}
                <View testID={anchorTestID} style={styles.trayAnchor}>
                    {!showsQuestions ? null : <View style={styles.trayAnchorQuestions}>
                        {questions.map((question, index) => (
                            <ToolFindText key={`${question.answerKey}:${index}`} messageId={messageId} blockId={`tool-question-${index}-prompt`}
                                testID={`${anchorTestID}.question`} text={question.question} style={styles.trayAnchorQuestion} />
                        ))}
                    </View>}
                    {pointsBelow ? <View style={[styles.trayAnchorTail, isPhone && styles.trayAnchorTailAlone]}>
                        <Text style={styles.trayAnchorText}>{t('tools.askUserQuestion.answeringBelow')}</Text>
                        <Icon name="arrow-down" size={14} color={theme.colors.text.tertiary} />
                    </View> : null}
                </View>
            </ToolSectionView>
        );
    }

    const lead = resolveAskUserQuestionLead({ questionV1, handler });
    const answeredCount = questions.filter((q, qIndex) => {
        const freeform = resolveFreeformAnswer(q, qIndex, freeformAnswers);
        return freeform.value.length > 0 || Boolean(selections.get(qIndex)?.size);
    }).length;
    const footerHint = resolveAskUserQuestionFooterHint({ total: questions.length, answered: answeredCount });
    // A grouped question goes out with the set's one Send, so its own line would describe a button it lacks; while
    // the computer is away the agent has no next step. In the conversation the next step is what is read below.
    const showsFooterHint = !pageAlone && (footerHint.kind === 'progress' || presentation !== 'transcript' && !computerAway && (!grouped || sendFooter?.single === true));
    // A question with several parts says in the tray's fixed foot how many are answered: here it would scroll away.
    const hintInBar = dismissInBar && questions.length > 1;
    // The person's own words always have a field in sight: the message field (the tray's one question), the foot, or below
    // the choices where the foot has no room for it (a phone, several questions) or it needs its own line of help.
    const answerFieldInFoot = showActions
        && (answersInFoot || !grouped && !isPhone && Boolean(firstQuestion?.options.length) && !firstQuestion?.freeform?.description) && questions.length === 1 && firstQuestion !== undefined
        && answerFitsFoot(firstQuestion);
    const composerAnswer = composerQuestion ? sendFooter?.composer : undefined;
    const ownAnswer: OwnAnswerPlace | undefined = answerFieldInFoot
        ? { place: 'foot', ...(answersInFoot ? { write: () => { ownAnswerFieldRef.current?.focus(); } } : {}) }
        : composerAnswer ? { place: 'message', typed: composerAnswer.typed, write: composerAnswer.write } : undefined;
    const recommendation = resolveAskUserQuestionRecommendation({ recommendation: questionV1?.recommendation, questions });
    // A lasting question to a Bot is answered and kept in one press (lab agents-at-work-1227, story 5).
    const remembers = standsAlone && !grouped ? rememberAnswer : undefined;
    const sendAnswer = () => {
        if (!remembers) return handleSubmit();
        const payload = buildQuestionFormAnswers(questions, form);
        const reason = questions.map(question => describeChosenMeaning(question, readRecordedChoiceValues(question, payload)) ?? question.description ?? question.question).join('\n');
        return remembers.send({ text: describeAnswersWithQuestions(questions, describeRecordedAnswers(questions, payload)), reason },
            result => setKeptOutcome(readMemoryActionOutcome(result)));
    };
    const quietSubmit = questionV1?.mode === 'continue' && !standsAlone;
    const submitWords = remembers ? t('tools.askUserQuestion.rememberThis') : submitLabel;
    // Enter on a chosen answer or in a one-line typed answer sends a complete form; in a group the group's one Send does.
    const submitFromKeyboard = () => {
        if (!canInteract || !allQuestionsAnswered) return false;
        if (grouped && sendFooter) {
            if (!sendFooter.single) return false;
            void sendFooter.group.send();
        } else {
            void sendAnswer();
        }
        return true;
    };

    const keyChoice = firstQuestion?.options[keyChoiceIndex];
    const keyRow = input?.projectSecret && keyChoice ? {
        choiceIndex: keyChoiceIndex,
        row: <QuestionProjectKeyRow sessionId={executionRun === undefined ? sessionId ?? null : null} serverId={source.serverId ?? null}
            messageId={messageId} secret={input.projectSecret} choice={keyChoice} choiceIndex={keyChoiceIndex} canInteract={canInteract}
            onKept={async () => {
                const outcome = await handleSubmit(undefined, false, undefined, keyChoiceIndex);
                const answered = outcome === 'sent' || outcome === 'waiting';
                if (answered && grouped && groupedQuestionId) settleGroupedQuestion?.([groupedQuestionId]);
                return answered;
            }} />,
    } : null;

    const submitAction = grouped ? null : (
        <PermissionDecisionButton
            testID="ask-user-question.submit"
            hitReach={theme.space.s12 / 2}
            accessibilityRole="button"
            accessibilityLabel={submitWords}
            accessibilityState={{
                disabled: !allQuestionsAnswered || answerOff,
                busy: isSubmitting,
            }}
            style={[
                styles.submitButton,
                styles.submitButtonTrailing,
                quietSubmit && styles.submitButtonQuiet,
                (!allQuestionsAnswered || answerOff) && styles.submitButtonDisabled,
            ]}
            onPress={() => { void sendAnswer(); }}
            disabled={!allQuestionsAnswered || answerOff}
            activeOpacity={0.7}
        >
            {isSubmitting ? (
                <ActivitySpinner size="small" color={quietSubmit ? theme.colors.text.primary : theme.colors.button.primary.tint} />
            ) : (
                <Text style={[styles.submitButtonText, quietSubmit && styles.submitButtonTextQuiet]}>{submitWords}</Text>
            )}
        </PermissionDecisionButton>
    );

    const laterAction = canPutOff && showActions && sessionId ? (
        <ForSessionOwner sessionId={sessionId} serverId={source.serverId} otherwise={dismissAction}>
            <PermissionDecisionButton testID="ask-user-question.later" hitReach={theme.space.s12 / 2} accessibilityRole="button"
                accessibilityLabel={t('tools.askUserQuestion.later')} accessibilityState={{ disabled: answerOff, busy: isSubmitting }}
                style={[styles.submitButton, styles.dismissButton, answerOff && styles.submitButtonDisabled]}
                onPress={() => { void handleLater(); }} disabled={answerOff} activeOpacity={0.7}>
                <Text style={styles.laterButtonText}>{t('tools.askUserQuestion.later')}</Text>
            </PermissionDecisionButton>
        </ForSessionOwner>
    ) : dismissAction;

    return (
        <QuestionCard>
        <ToolSectionView>
            <View testID="ask-user-question" style={styles.container}>
                {input?.title ? (
                    <View style={styles.headerChip}>
                        <ToolFindText messageId={messageId} blockId="tool-question-title" text={input.title} style={styles.headerText} />
                    </View>
                ) : null}
                {(!canApprovePermissions || waitsForMachine) && isRunning && disabledMessage !== undefined ? (
                    <Text style={{ color: theme.colors.text.secondary }}>
                        {disabledMessage}
                    </Text>
                ) : null}
                {attachedTerminalSecondaryAction && canOpenAttachedTerminal ? (
                    <TouchableOpacity
                        testID="ask-user-question.open-attached-terminal"
                        accessibilityRole="button"
                        accessibilityLabel={t(attachedTerminalSecondaryAction.labelKey)}
                        style={styles.optionButton}
                        onPress={attachedSessionTerminal.open}
                        activeOpacity={0.7}
                    >
                        <Icon name="terminal" size={20} color={theme.colors.text.secondary} />
                        <View style={styles.optionContent}>
                            <Text style={styles.optionLabel}>{t(attachedTerminalSecondaryAction.labelKey)}</Text>
                            <Text style={styles.optionDescription}>{t(attachedTerminalSecondaryAction.descriptionKey)}</Text>
                        </View>
                    </TouchableOpacity>
                ) : attachedTerminalSecondaryAction && isRunning && canApprovePermissions
                    && (attachedSessionTerminal.unavailableReason !== 'open_in_herdr'
                        || (isRecord(input?.happierDialog) && input.happierDialog.hasTerminalOnlyOptions === true))
                    && attachedTerminalUnavailableMessage ? (
                    <Text
                        testID="ask-user-question.attached-terminal-unavailable"
                        style={styles.optionDescription}
                    >
                        {attachedTerminalUnavailableMessage}
                    </Text>
                ) : null}
                {computerAway ? <SleepingComputerNotice computer={sleepingComputer} testIDPrefix="ask-user-question" /> : null}
                {lead && (presentation !== 'set' || questionV1?.mode === 'continue') ? <AskUserQuestionLeadLine lead={lead} canAnswer={canInteract} /> : null}
                {recommendation?.kind === 'note' ? (
                    <Text testID="ask-user-question.recommendation" style={styles.leadText}>
                        <Text style={styles.leadEmphasis}>{t('tools.askUserQuestion.suggested')}</Text>
                        {` · ${recommendation.text}`}
                    </Text>
                ) : null}
                {canInteract && !previousDraft.outcome && (previousDraft.freeformAnswers.size + previousDraft.notes.size > 0) ? (
                    <View testID="ask-user-question.previous-draft">
                        <Text style={styles.stateTitle}>{t('sessionWork.questions.previousDraft')}</Text>
                        {[...previousDraft.freeformAnswers.values(), ...previousDraft.notes.values()].map((text, index) => (
                            <Text key={index} selectable style={styles.withdrawnQuestion}>{text}</Text>
                        ))}
                    </View>
                ) : null}
                {grouped && groupedQuestionId ? <ReadyQuestionEntry ready={canInteract && allQuestionsAnswered}
                    question={{ id: groupedQuestionId,
                        dismissAction: dismissInBar ? dismissAction : null,
                        sendLabel: submitLabel,
                        ...(hintInBar && showActions && showsFooterHint ? { hint: formatFooterHint(footerHint) } : {}),
                        label: questions[0]?.question ?? '', send: handleSubmit,
                        ...(rememberAnswer ? { remember: rememberAnswer } : {}),
                        ...(watchWithdrawal ? { watchWithdrawal, sendDetached: () => handleSubmit(undefined, true) } : {}),
                        ...(composerQuestion ? { replyFromComposer: handleSubmit } : {}) }} /> : null}
                <QuestionFields
                    ownRow={keyRow}
                    leftToYou={presentedQuestion?.leftToYou}
                    // Somebody who may not answer still reads the choices, but gets no field to write in.
                    questions={canApprovePermissions ? questions : questions.map(q => q.options?.length ? { ...q, freeform: undefined } : q)}
                    form={form}
                    canInteract={canInteract}
                    listed={presentation === 'set'}
                    messageId={messageId}
                    recommended={recommendation?.kind === 'choice' ? recommendation : null}
                    onChange={editForm}
                    onPersonEdit={(index, field) => { if (questions[index]?.page) markPersonEdit(index, field); }}
                    renderPicture={(picture, role, testID) => (
                        <QuestionKeptPicture serverId={source.serverId ?? undefined} picture={picture} role={role} testID={testID} />
                    )}
                    renderPage={(question, index) => question.page && sessionId && source.serverId && canInteract ? (
                        <QuestionAnswerPage
                            key={`${groupedQuestionId ?? answerRequestKey}:${question.answerKey}`}
                            sessionId={sessionId}
                            serverId={source.serverId}
                            question={question}
                            page={question.page}
                            agentName={agentId ? resolveAgentCatalogTitle(agentId) : null}
                            questionIndex={index}
                            form={form}
                            onProposal={applyPageProposal}
                            onChange={editForm}
                        />
                    ) : null}
                    renderHeldProposal={(question, index) => {
                        const proposal = form.heldProposal?.get(index);
                        return proposal ? (
                            <QuestionHeldAnswer question={question} proposal={proposal} onTake={() => { takeHeldProposal(question, index); }} />
                        ) : null;
                    }}
                    ownAnswer={ownAnswer}
                    noteInFoot={noteInFoot}
                    titleAction={hasCardHead ? null : questionMenu}
                    onSubmitKey={submitFromKeyboard}
                    primaryAnswerRef={primaryAnswerRef}
                    renderAfterFields={index => {
                        const help = questionHelp.help[index];
                        return help ? <QuestionHelpLine help={help} questionIndex={index} listed={presentation === 'set'} {...questionHelp.actions} /> : null;
                    }}
                />

                {answerUnconfirmed ? (
                    <PermissionAnswerUnconfirmedNotice
                        requestKey={answerRequestKey}
                        requestId={toolCallId ?? ''}
                        readRequestOutcome={executionRun === undefined ? actions?.readRequestOutcome : executionRun.readRequestOutcome}
                        testIDPrefix="ask-user-question"
                    />
                ) : null}
                {showActions && !hintInBar && (showsFooterHint || !dismissInBar) && (
                    <View style={[styles.footer, !answerFieldInFoot && !showsFooterHint && styles.footerBelowField, pageAlone && styles.footerWithPage]}>
                        {showsFooterHint ? (
                            <Text testID="ask-user-question.hint" style={styles.footerHint}>{formatFooterHint(footerHint)}</Text>
                        ) : null}
                        {!dismissInBar ? <View style={[styles.footerActions, noteInFoot && styles.footerWithNote]}>
                            {noteInFoot ? <QuestionNoteField form={form} questionIndex={0} canInteract={canInteract} onChange={editForm} onPersonEdit={markPersonEdit} /> : null}
                            {answersInFoot ? null : laterAction}
                            {answerFieldInFoot && firstQuestion ? <QuestionOwnAnswerField ref={ownAnswerFieldRef} form={form} question={firstQuestion}
                                placeholder={t(answersInFoot ? 'tools.askUserQuestion.writeAnswer' : 'tools.askUserQuestion.replyInOwnWords')}
                                canInteract={canInteract} onChange={editForm} onSubmitKey={submitFromKeyboard} /> : null}
                            {submitAction}
                        </View> : null}
                    </View>
                )}
            </View>
        </ToolSectionView>
        </QuestionCard>
    );
});
