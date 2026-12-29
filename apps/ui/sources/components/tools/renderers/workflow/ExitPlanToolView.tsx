import { Typography } from '@/constants/Typography';
import type { PlanOutputTaskV1 } from '@happier-dev/protocol/messages/structured/planOutputV1';
import * as React from 'react';
import { pendingRequestOccurrenceFacts } from '@happier-dev/session-core/pending';
import { View, TouchableOpacity } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { ToolViewProps } from '../core/_registry';
import { ToolSectionView } from '../../shell/presentation/ToolSectionView';
import { MarkdownView } from '@/components/markdown/MarkdownView';
import { resolvePermissionRequestId } from '../core/resolvePermissionRequestId';
import { normalizeToolNameForView } from '@/components/tools/normalization/policy/normalizeToolNameForView';
import { useSessionTranscriptSource } from '@/components/sessions/transcript/source/SessionTranscriptSourceContext';
import { Modal } from '@/modal';
import { t } from '@/text';
import { Text } from '@/components/ui/text/Text';
import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { Icon } from '@/components/ui/icons/Icon';
import { resolvePermissionDisabledMessage } from '@/components/tools/shell/permissions/permissionDisabledMessage';
import { usePendingPromptPrimaryFocus, markTranscriptPromptAnswered } from '@/components/tools/shell/permissions/usePendingPromptPrimaryFocus';
import { toolTextBlock, type ToolDisplayTextProjector } from '../core/toolDisplayTextTypes';
import { ToolFindText, useToolFindState } from '../core/ToolFindText';
import { useTranscriptFindActive } from '@/components/sessions/transcript/find/TranscriptFindContext';
import { PermissionAnswerWaitingNotice } from '@/components/tools/shell/permissions/PermissionAnswerWaitingNotice';
import { PermissionFeedbackInput } from '@/components/tools/shell/permissions/PermissionFeedbackInput';
import { readExitPlanInput, useExitPlanApproval, type ExitPlanApproval } from '@/components/sessions/plans/exitPlanApproval';
import { shouldShowGenericPermissionPromptForRequest } from '@/utils/sessions/permissions/permissionPromptPolicy';
import { useMountedPermissionDecision } from '@/components/sessions/composer/sessionPermissionComposer';

function resolvePlan(tool: ToolViewProps['tool']) {
    const input = readExitPlanInput(tool.input);
    return { ...input, plan: input.plan ?? t('tools.exitPlanMode.planMissing') };
}

export const projectExitPlanDisplayText: ToolDisplayTextProjector = (tool) => {
    const { plan, tasks } = resolvePlan(tool);
    return [
        ...toolTextBlock('tool-plan', plan, 'markdown'),
        ...(tasks ? [
            ...toolTextBlock('tool-plan-tasks-title', t('tools.names.todoList')),
            ...tasks.flatMap(task => toolTextBlock(`tool-plan-task-${task.id}`, task.title)),
        ] : []),
    ];
};

const stylesheet = StyleSheet.create((theme) => ({
    container: {
        gap: theme.space.s16,
    },
    planContainer: {
        paddingHorizontal: theme.space.s8,
    },
    planTasks: {
        gap: theme.space.s4,
        marginTop: theme.space.s8,
    },
    actionsContainer: {
        flexDirection: 'row',
        gap: theme.space.s12,
        marginTop: theme.space.s16,
        paddingHorizontal: theme.space.s8,
        justifyContent: 'flex-end',
    },
    feedbackContainer: {
        paddingHorizontal: theme.space.s8,
        gap: theme.space.s10,
    },
    feedbackActions: {
        flexDirection: 'row',
        gap: theme.space.s12,
        justifyContent: 'flex-end',
    },
    approveButton: {
        backgroundColor: theme.colors.button.primary.background,
        paddingHorizontal: theme.space.s20,
        paddingVertical: theme.space.s12,
        borderRadius: 8,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        gap: theme.space.s6,
        minHeight: 44,
        flexGrow: 1,
    },
    approveMenuButton: {
        backgroundColor: theme.colors.button.primary.background,
        paddingHorizontal: theme.space.s12,
        paddingVertical: theme.space.s12,
        borderRadius: 8,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        minHeight: 44,
    },
    rejectButton: {
        backgroundColor: 'transparent',
        borderWidth: 1,
        borderColor: theme.colors.border.default,
        paddingHorizontal: theme.space.s20,
        paddingVertical: theme.space.s12,
        borderRadius: 8,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        gap: theme.space.s6,
        minHeight: 44,
    },
    buttonDisabled: {
        opacity: 0.5,
    },
    approveButtonText: {
        color: theme.colors.button.primary.tint,
        ...Typography.variant('label', 'semiBold'),
    },
    rejectButtonText: {
        color: theme.colors.text.primary,
        ...Typography.variant('label', 'semiBold'),
    },
    requestChangesButton: {
        backgroundColor: 'transparent',
        borderWidth: 1,
        borderColor: theme.colors.border.default,
        paddingHorizontal: theme.space.s16,
        paddingVertical: theme.space.s12,
        borderRadius: 8,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        gap: theme.space.s6,
        minHeight: 44,
    },
    requestChangesButtonText: {
        color: theme.colors.text.primary,
        ...Typography.variant('label', 'semiBold'),
    },
    respondedContainer: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s8,
        paddingHorizontal: theme.space.s8,
        marginTop: theme.space.s12,
    },
    respondedText: {
        fontSize: 14,
        color: theme.colors.text.secondary,
    },
}));

export const ExitPlanToolView = React.memo<ToolViewProps>((props) => {
    const { plan, tasks, invalidTasks } = resolvePlan(props.tool);
    return tasks || invalidTasks
        ? <StructuredExitPlanToolView {...props} plan={plan} tasks={tasks} invalidTasks={invalidTasks} />
        : <ExitPlanToolContent {...props} plan={plan} tasks={null} />;
});

function StructuredExitPlanToolView(props: ToolViewProps & Readonly<{ plan: string; tasks: PlanOutputTaskV1[] | null; invalidTasks: boolean }>) {
    const source = useSessionTranscriptSource();
    const approval = useExitPlanApproval({ sessionId: source.sessionId, serverId: source.serverId, tasks: props.tasks, invalidTasks: props.invalidTasks });
    return <ExitPlanToolContent {...props} approval={approval} />;
}

function ExitPlanToolContent({ tool, sessionId, messageId, interaction, executionRun, plan, tasks, approval }: ToolViewProps & Readonly<{
    plan: string;
    tasks: PlanOutputTaskV1[] | null;
    approval?: ExitPlanApproval;
}>) {
    const find = useToolFindState(messageId);
    const findActive = useTranscriptFindActive();
    const source = useSessionTranscriptSource();
    const sourceInteraction = source.useInteraction();
    const agentState = source.useAgentState();
    const currentAgentState = React.useRef(agentState);
    currentAgentState.current = agentState;
    const actions = source.actions;
    const { theme } = useUnistyles();
    const styles = stylesheet;
    const [isApproving, setIsApproving] = React.useState(false);
    const [isRejecting, setIsRejecting] = React.useState(false);
    const [isResponded, setIsResponded] = React.useState(false);
    const [isRequestingChanges, setIsRequestingChanges] = React.useState(false);
    const [changeRequestText, setChangeRequestText] = React.useState('');
    const isSendingChangeRequest = isRequestingChanges && isRejecting;

    const isRunning = tool.state === 'running';
    const canApprovePermissions = actions !== null && sourceInteraction.canApprovePermissions && interaction?.canApprovePermissions !== false;
    const permissionRequestId = resolvePermissionRequestId(tool);
    const activeRequest = permissionRequestId ? agentState?.requests?.[permissionRequestId] : null;
    // A plan asked as a permission (an Agent that offers its own choices) is answered by its permission row, like any other tool.
    const answersHere = !shouldShowGenericPermissionPromptForRequest({ toolName: tool.name,
        requestKind: tool.permission?.kind ?? activeRequest?.kind });
    const hasActivePlanRequest = typeof activeRequest?.tool === 'string'
        && normalizeToolNameForView(activeRequest.tool) === 'ExitPlanMode';
    const turnId = (tool.permission?.turnId ?? activeRequest?.turnId)?.trim() || undefined;
    const requestCreatedAt = turnId === activeRequest?.turnId ? activeRequest?.createdAt : undefined;
    const accountId = source.useAuthorship().viewerScope?.accountId;
    const occurrenceFacts = React.useMemo(() => ({ ...pendingRequestOccurrenceFacts({ turnId, createdAt: requestCreatedAt }),
        accountId }), [accountId, requestCreatedAt, turnId]);
    const waitingAnswer = source.useWaitingAnswer?.(isRunning && executionRun === undefined && permissionRequestId
        ? { id: permissionRequestId, turnId } : null) ?? null;
    const canInteract = answersHere && isRunning && !isResponded && !waitingAnswer && sessionId && canApprovePermissions && hasActivePlanRequest;
    const { mountedComposer, redirectTarget, hasRedirectDraft, redirectsDraft } = useMountedPermissionDecision(
        executionRun === undefined && source.kind === 'app' ? sessionId : null,
        canInteract && permissionRequestId && turnId ? { requestId: permissionRequestId, turnId } : null,
    );
    const declineOnly = hasRedirectDraft && !redirectsDraft;
    const hasLivePlanRequest = React.useCallback(() => {
        const request = permissionRequestId ? currentAgentState.current?.requests?.[permissionRequestId] : null;
        return typeof request?.tool === 'string' && normalizeToolNameForView(request.tool) === 'ExitPlanMode';
    }, [permissionRequestId]);
    const disabledMessage =
        resolvePermissionDisabledMessage(interaction?.permissionDisabledReason ?? sourceInteraction.permissionDisabledReason);
    const primaryAnswerRef = usePendingPromptPrimaryFocus(permissionRequestId,
        Boolean(canInteract) && !isApproving && !isRejecting && !isRequestingChanges, messageId, occurrenceFacts);
    const handleApprove = React.useCallback(async (mode?: 'default' | 'acceptEdits' | 'bypassPermissions' | 'plan', opts?: { updatedPermissions?: unknown }) => {
        if (!sessionId || isApproving || isRejecting || !canInteract || !hasLivePlanRequest()) return;
        const permissionId = permissionRequestId;
        if (!permissionId) {
            Modal.alert(t('common.error'), t('errors.missingPermissionId'));
            return;
        }
        if (approval && !approval.admit()) return;

        setIsApproving(true);
        try {
            if (!actions) return;
            const outcome = await actions.respondToPermission({
                id: permissionId, approved: true,
                ...(mode !== undefined ? { mode } : {}),
                ...(opts?.updatedPermissions !== undefined ? { updatedPermissions: opts.updatedPermissions } : {}),
            });
            markTranscriptPromptAnswered(source, permissionId, occurrenceFacts);
            setIsResponded(outcome !== 'waiting');
            await approval?.adopt(permissionId);
        } catch (error) {
            console.error('Failed to approve plan:', error);
        } finally {
            setIsApproving(false);
        }
    }, [actions, source, sessionId, permissionRequestId, canInteract, hasLivePlanRequest, isApproving, isRejecting, approval, occurrenceFacts]);

    const handleApproveOptions = React.useCallback(() => {
        if (!canInteract || isApproving || isRejecting || !hasLivePlanRequest()) return;

        const suggestionsRaw = tool.permission?.suggestions;
        const suggestionList = Array.isArray(suggestionsRaw) ? suggestionsRaw : [];

        type SetModeSuggestion = Readonly<{
            type: 'setMode';
            mode: string;
            destination: 'session';
        }>;

        const isSetModeSuggestion = (value: unknown): value is SetModeSuggestion => {
            if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
            const rec = value as Record<string, unknown>;
            return (
                rec.type === 'setMode' &&
                typeof rec.mode === 'string' &&
                rec.destination === 'session'
            );
        };

        const setModeSuggestions = suggestionList.filter(isSetModeSuggestion);
        const suggestionByMode = new Map<string, SetModeSuggestion>();
        for (const suggestion of setModeSuggestions) {
            // Prefer first suggestion for a given mode to preserve provider ordering.
            if (!suggestionByMode.has(suggestion.mode)) {
                suggestionByMode.set(suggestion.mode, suggestion);
            }
        }

        const labelForMode = (mode: string): string => {
            if (mode === 'default') return t('agentInput.permissionMode.default');
            if (mode === 'acceptEdits') return t('agentInput.permissionMode.acceptEdits');
            if (mode === 'bypassPermissions') return t('agentInput.permissionMode.badgeBypassAllPermissions');
            return mode;
        };

        const standardModes = new Set(['default', 'acceptEdits', 'bypassPermissions']);
        const extraSetModeSuggestions = setModeSuggestions.filter((s) => !standardModes.has(s.mode));

        Modal.alert(t('tools.exitPlanMode.approve'), undefined, [
            ...extraSetModeSuggestions.map((suggestion) => ({
                text: `${t('tools.exitPlanMode.approve')} (${labelForMode(suggestion.mode)})`,
                onPress: () => handleApprove(undefined, { updatedPermissions: [suggestion] }),
            })),
            {
                text: `${t('tools.exitPlanMode.approve')} (${t('agentInput.permissionMode.default')})`,
                onPress: () => handleApprove('default', { updatedPermissions: [suggestionByMode.get('default') ?? { type: 'setMode', mode: 'default', destination: 'session' }] }),
            },
            {
                text: `${t('tools.exitPlanMode.approve')} (${t('agentInput.permissionMode.acceptEdits')})`,
                onPress: () => handleApprove('acceptEdits', { updatedPermissions: [suggestionByMode.get('acceptEdits') ?? { type: 'setMode', mode: 'acceptEdits', destination: 'session' }] }),
            },
            {
                text: `${t('tools.exitPlanMode.approve')} (${t('agentInput.permissionMode.badgeBypassAllPermissions')})`,
                onPress: () => handleApprove('bypassPermissions', { updatedPermissions: [suggestionByMode.get('bypassPermissions') ?? { type: 'setMode', mode: 'bypassPermissions', destination: 'session' }] }),
                style: 'destructive',
            },
            {
                text: t('common.cancel'),
                style: 'cancel',
            },
        ]);
    }, [canInteract, hasLivePlanRequest, isApproving, isRejecting, handleApprove, tool.permission?.suggestions]);

    const handleReject = React.useCallback(async () => {
        if (!sessionId || isApproving || isRejecting || !canInteract || !hasLivePlanRequest()) return;
        if (redirectTarget && redirectsDraft) {
            mountedComposer?.redirect([redirectTarget]);
            return;
        }
        const permissionId = permissionRequestId;
        if (!permissionId) {
            Modal.alert(t('common.error'), t('errors.missingPermissionId'));
            return;
        }

        setIsRejecting(true);
        try {
            if (!actions) return;
            const outcome = await actions.respondToPermission({ id: permissionId, approved: false, ...(turnId ? { turnId } : {}) });
            markTranscriptPromptAnswered(source, permissionId, occurrenceFacts);
            setIsResponded(outcome !== 'waiting');
        } catch (error) {
            console.error('Failed to reject plan:', error);
        } finally {
            setIsRejecting(false);
        }
    }, [actions, source, sessionId, permissionRequestId, canInteract, hasLivePlanRequest, isApproving, isRejecting,
        redirectTarget, redirectsDraft, mountedComposer, turnId, occurrenceFacts]);

    const handleRequestChanges = React.useCallback(() => {
        if (!canInteract || isApproving || isRejecting || !hasLivePlanRequest()) return;
        setIsRequestingChanges(true);
    }, [canInteract, hasLivePlanRequest, isApproving, isRejecting]);

    const handleCancelRequestChanges = React.useCallback(() => {
        if (isApproving || isRejecting) return;
        setIsRequestingChanges(false);
        setChangeRequestText('');
    }, [isApproving, isRejecting]);

    const handleSendChangeRequest = React.useCallback(async () => {
        if (!sessionId || isApproving || isRejecting || !canInteract || !hasLivePlanRequest()) return;
        const permissionId = permissionRequestId;
        if (!permissionId) {
            Modal.alert(t('common.error'), t('errors.missingPermissionId'));
            return;
        }

        const trimmed = changeRequestText.trim();
        if (!trimmed) {
            Modal.alert(t('common.error'), t('tools.exitPlanMode.requestChangesEmpty'));
            return;
        }

        setIsRejecting(true);
        try {
            if (!actions) return;
            const outcome = await actions.respondToPermission({ id: permissionId, approved: false, reason: trimmed });
            markTranscriptPromptAnswered(source, permissionId, occurrenceFacts);
            setIsResponded(outcome !== 'waiting');
        } catch (error) {
            console.error('Failed to request plan changes:', error);
            Modal.alert(t('common.error'), t('tools.exitPlanMode.requestChangesFailed'));
        } finally {
            setIsRejecting(false);
        }
    }, [actions, source, sessionId, permissionRequestId, canInteract, hasLivePlanRequest, isApproving, isRejecting, changeRequestText, occurrenceFacts]);

    return (
        <ToolSectionView>
            <View style={styles.container}>
                <View style={styles.planContainer}>
                    <MarkdownView markdown={plan} findActive={findActive} findSourceRanges={find.ranges('tool-plan')} agentTexMath />
                    {tasks ? <View style={styles.planTasks}>
                        <ToolFindText messageId={messageId} blockId="tool-plan-tasks-title" text={t('tools.names.todoList')} variant="label" emphasis="semiBold" />
                        {tasks.map(task => <ToolFindText key={task.id} messageId={messageId} blockId={`tool-plan-task-${task.id}`} text={task.title} variant="body" />)}
                    </View> : null}
                </View>

                {answersHere && waitingAnswer ? (
                    <PermissionAnswerWaitingNotice testIDPrefix="exit-plan"
                        answer={t(waitingAnswer.approved ? 'tools.exitPlanMode.approve' : 'tools.exitPlanMode.reject')} />
                ) : isResponded || tool.state === 'completed' ? (
                    <View style={styles.respondedContainer}>
                        <Icon
                            name="check-circle"
                            size={16}
                            color={theme.colors.text.secondary}
                        />
                        <Text style={styles.respondedText}>
                            {t('tools.exitPlanMode.responded')}
                        </Text>
                    </View>
                ) : canInteract ? (
                    <>
                        {isRequestingChanges && !mountedComposer ? (
                            <View style={styles.feedbackContainer}>
                                <PermissionFeedbackInput
                                    testID="exit-plan-request-changes-input"
                                    value={changeRequestText}
                                    onChangeText={setChangeRequestText}
                                    placeholder={t('tools.exitPlanMode.requestChangesPlaceholder')}
                                    editable={!isApproving && !isRejecting}
                                />
                                <View style={styles.feedbackActions}>
                                    <TouchableOpacity
                                        testID="exit-plan-request-changes-cancel"
                                        style={[
                                            styles.rejectButton,
                                            (isApproving || isRejecting) && styles.buttonDisabled,
                                        ]}
                                        onPress={handleCancelRequestChanges}
                                        disabled={isApproving || isRejecting}
                                        activeOpacity={0.7}
                                    >
                                        <Text style={styles.rejectButtonText}>
                                            {t('common.cancel')}
                                        </Text>
                                    </TouchableOpacity>
                                    <TouchableOpacity
                                        testID="exit-plan-request-changes-send"
                                        style={[
                                            styles.approveButton,
                                            (isApproving || isRejecting || !changeRequestText.trim()) && styles.buttonDisabled,
                                        ]}
                                        onPress={handleSendChangeRequest}
                                        disabled={isApproving || isRejecting || !changeRequestText.trim()}
                                        activeOpacity={0.7}
                                    >
                                        {isSendingChangeRequest ? (
                                            <ActivitySpinner size="small" color={theme.colors.button.primary.tint} />
                                        ) : (
                                            <Text style={styles.approveButtonText}>
                                                {t('tools.exitPlanMode.requestChangesSend')}
                                            </Text>
                                        )}
                                    </TouchableOpacity>
                                </View>
                            </View>
                        ) : (
                            <View style={styles.actionsContainer}>
                                <TouchableOpacity
                                    testID="exit-plan-reject"
                                    style={[
                                        styles.rejectButton,
                                        (isApproving || isRejecting) && styles.buttonDisabled,
                                    ]}
                                    onPress={handleReject}
                                    disabled={isApproving || isRejecting}
                                    activeOpacity={0.7}
                                >
                                    {isRejecting ? (
                                        <ActivitySpinner size="small" color={theme.colors.text.primary} />
                                    ) : (
                                        <>
                                            <Icon name="x" size={16} color={theme.colors.text.primary} />
                                            <Text style={styles.rejectButtonText}>
                                                {declineOnly ? t('agentInput.permissionRedirect.declineOnly') : t('tools.exitPlanMode.reject')}
                                            </Text>
                                        </>
                                    )}
                                </TouchableOpacity>
                                {!mountedComposer ? <TouchableOpacity
                                    testID="exit-plan-request-changes"
                                    style={[
                                        styles.requestChangesButton,
                                        (isApproving || isRejecting) && styles.buttonDisabled,
                                    ]}
                                    onPress={handleRequestChanges}
                                    disabled={isApproving || isRejecting}
                                    activeOpacity={0.7}
                                >
                                    <Text style={styles.requestChangesButtonText}>
                                        {t('tools.exitPlanMode.requestChanges')}
                                    </Text>
                                </TouchableOpacity> : null}
                                  <TouchableOpacity
                                      testID="exit-plan-approve"
                                      ref={primaryAnswerRef}
                                      style={[
                                          styles.approveButton,
                                          (isApproving || isRejecting) && styles.buttonDisabled,
                                      ]}
                                      onPress={() => handleApprove()}
                                      disabled={isApproving || isRejecting}
                                      activeOpacity={0.7}
                                  >
                                      {isApproving ? (
                                          <ActivitySpinner size="small" color={theme.colors.button.primary.tint} />
                                    ) : (
                                        <>
                                            <Icon name="check" size={16} color={theme.colors.button.primary.tint} />
                                              <Text style={styles.approveButtonText}>
                                                  {t('tools.exitPlanMode.approve')}
                                              </Text>
                                          </>
                                      )}
                                  </TouchableOpacity>
                                  <TouchableOpacity
                                      testID="exit-plan-approve-menu"
                                      style={[
                                          styles.approveMenuButton,
                                          (isApproving || isRejecting) && styles.buttonDisabled,
                                      ]}
                                      onPress={handleApproveOptions}
                                      disabled={isApproving || isRejecting}
                                      activeOpacity={0.7}
                                  >
                                      <Icon name="caret-down" size={16} color={theme.colors.button.primary.tint} />
                                  </TouchableOpacity>
                              </View>
                          )}
                      </>
                  ) : (answersHere && isRunning && !canApprovePermissions ? (
                    <View style={styles.respondedContainer}>
                        <Icon
                            name="lock"
                            size={16}
                            color={theme.colors.text.secondary}
                        />
                        <Text style={styles.respondedText}>
                            {disabledMessage}
                        </Text>
                    </View>
                ) : null)}
            </View>
        </ToolSectionView>
    );
}
