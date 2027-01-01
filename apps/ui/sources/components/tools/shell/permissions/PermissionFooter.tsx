import { presentDemoUnavailableNotice } from '@/components/ui/surfaces/demoUnavailablePresentation';
import { pendingRequestOccurrenceFacts } from '@happier-dev/session-core/pending';
import { Typography } from '@/constants/Typography';
import { McpAlwaysAllowDecision } from './McpAlwaysAllowDecision';
import { buildSessionPermissionChoiceActionAnswer, presentGivenPermissionAnswer, resolveSessionPermissionChoices, isBroadShellGrantEligible, getSessionPermissionChoiceKind, isRefusingPermissionChoice, selectPrimaryPermissionChoice } from '@/sync/ops/sessionPermissionChoices';
import { PermissionAnswerUnconfirmedNotice } from './PermissionAnswerUnconfirmedNotice';
import { SleepingComputerNotice } from './SleepingComputerNotice';
import { PermissionAnswerWaitingNotice } from './PermissionAnswerWaitingNotice';
import { extractShellCommand } from '@happier-dev/protocol/activity/shellCommand';
import type { SessionPermissionDecisionActorV1 } from '@happier-dev/protocol/sessions/permissions/v1';
import type { ResolvedMcpToolIdentityV1 } from '@happier-dev/protocol/mcp/servers/tools/mcpToolIdentityV1';
import type { NativePermissionChoicesV1, NativePermissionChoiceAvailabilityV1 } from '@happier-dev/protocol/sessions/permissions/respondRpcParamsV1';
import React, { useRef, useState } from 'react';
import { View, Platform, type LayoutChangeEvent } from 'react-native';
import { HappierBodyEdgeContext, isHappierPageRowNarrow } from '@happier-dev/plugin-ui/presentation';
import { useSessionTranscriptSource } from '@/components/sessions/transcript/source/SessionTranscriptSourceContext';
import { useTranscriptKeptAnswer } from '@/components/sessions/transcript/source/waitingAnswers';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { glassContentFill } from '@/components/ui/glass/glassSurfacePaint';
import { useServerCredentialAccountScopeResolution } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { t } from '@/text';
import { resolveAgentIdForPermissionUi } from '@/agents/catalog/resolve';
import { useHistoricalTranscriptAgentId } from '@/components/sessions/transcript/attribution/SessionTranscriptAgentAttributionContext';
import { getPermissionFooterCopy } from '@/agents/catalog/permissionUiCopy';
import {
    resolveSessionPermissionAnswerPolicy,
    resolveSessionPermissionBehavior,
    supportsSessionPermissionPersistence,
} from '@/sync/ops/sessionPermissionAnswers';
import { parseParenIdentifier } from "@happier-dev/session-core/tools";
import { Text } from '@/components/ui/text/Text';
import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { PermissionDecisionButton } from './PermissionDecisionButton';
import { PermissionFooterOfferedChoices } from './PermissionFooterOfferedChoices';
import { useMountedPermissionDecision } from '@/components/sessions/composer/sessionPermissionComposer';
import { formatPermissionRequestDisplayHeadline } from '@/components/tools/shell/permissions/presentation/permissionRequestDisplaySummary';
import { PermissionFooterCatalogChoice } from './PermissionFooterCatalogChoice';
import { isOfferedPermissionChoice } from './offeredChoiceLayout';
import { useProjectedPendingRequest } from '@/components/sessions/transcript/source/useProjectedPendingRequest';
import { NativePlanApprovalScope, useNativePlanAnsweredByCard, useScopedNativePlanApproval } from '@/components/sessions/plans/NativePlanApprovalScope';
import { OfferedPlanTasks } from '@/components/sessions/plans/OfferedPlanTasks';
import { setPendingNavigationLanding } from '@/activity/source/pendingNavigationRuntime';
import { normalizeSessionAddress } from '@/sync/domains/session/sessionAddress';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { readActionExecutionFailureRecord, resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import {
    clearPermissionAnswerUnconfirmed,
    describeAnswerAwaitingApproval,
    isPermissionAnswerUnconfirmed,
    markPermissionAnswerUnconfirmed,
    permissionAnswerRequestKey,
    readPermissionActionDisposition,
    recordPermissionActionFailure,
    usePermissionAnswerUnconfirmed,
    type PermissionActionFailureKind,
    type PermissionActionFailureState,
} from './permissionActionFailure';
import type { PromptResponseOrigin } from './executionRunPromptResponseTarget';
import { requestWaitsForMachine, type TranscriptPermissionDisabledReason } from '@/utils/sessions/deriveTranscriptInteraction';
import { resolvePermissionDisabledMessage } from '@/components/tools/shell/permissions/permissionDisabledMessage';
import { usePendingPromptPrimaryFocus, markTranscriptPromptAnswered } from './usePendingPromptPrimaryFocus';


type PermissionFooterProps = PromptResponseOrigin & {
    permission: {
        id: string;
        turnId?: string;
        requestCreatedAt?: number;
        source?: string;
        nativeChoices?: NativePermissionChoicesV1;
        nativeChoiceAvailability?: readonly NativePermissionChoiceAvailabilityV1[];
        permissionOwnerLabel?: string;
        status: "pending" | "approved" | "denied" | "canceled";
        reason?: string;
        mode?: string;
        allowedTools?: string[];
        allowTools?: string[]; // legacy alias
        decision?: 'approved' | 'approved_for_session' | 'approved_execpolicy_amendment' | 'denied' | 'abort';
        suggestions?: unknown;
        decisionActor?: SessionPermissionDecisionActorV1;
        mcpTool?: ResolvedMcpToolIdentityV1;
    };
    serverId?: string;
    messageId?: string;
    toolName: string;
    toolInput?: any;
    metadata?: any;
    canApprovePermissions?: boolean;
    disabledReason?: TranscriptPermissionDisabledReason;
    embedded?: boolean;
    alignFirstButtonToStart?: boolean;
};

type PermissionRequestIdentity = Readonly<{
    /** The Session, or the Execution Run, that owns the request. */
    originId: string;
    serverId?: string;
    permissionId: string;
    turnId?: string;
}>;

type PermissionActionInFlight = Readonly<{
    requestIdentity: PermissionRequestIdentity;
    token: symbol;
}>;

type PermissionActionFailureDisplay = Readonly<{
    requestIdentity: PermissionRequestIdentity;
    failure: PermissionActionFailureState;
    reason?: string;
}>;

function isSamePermissionRequest(
    left: PermissionRequestIdentity | null,
    right: PermissionRequestIdentity,
): boolean {
    return left !== null
        && left.originId === right.originId
        && left.serverId === right.serverId
        && left.permissionId === right.permissionId
        && left.turnId === right.turnId;
}

const BUTTON_HORIZONTAL_PADDING = 10;

const stylesheet = StyleSheet.create((theme) => ({
    container: {
        justifyContent: 'center',
        gap: theme.space.s10,
    },
    containerEmbedded: {
        paddingHorizontal: 0,
        paddingVertical: 0,
    },
    containerStandalone: {
        paddingHorizontal: theme.space.s12,
        paddingVertical: theme.space.s8,
    },
    buttonContainer: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        alignItems: 'center',
        gap: theme.space.s6,
    },
    buttonContainerStacked: {
        flexDirection: 'column',
        flexWrap: 'nowrap',
        alignItems: 'flex-start',
        gap: theme.space.s2,
    },
    // The decisions stay visible but visibly withheld while an answer is unconfirmed.
    buttonContainerWithheld: {
        opacity: 0.45,
    },
    button: {
        justifyContent: 'center',
        paddingHorizontal: BUTTON_HORIZONTAL_PADDING,
        paddingVertical: theme.space.s6,
        borderRadius: 8,
        backgroundColor: 'transparent',
        borderLeftWidth: 3,
        borderLeftColor: 'transparent',
        flexShrink: 1,
        maxWidth: '100%',
    },
    buttonAlignedToStart: {
        paddingLeft: 0,
    },
    // One decision leads (lab `cards-T1`): the approval is the filled primary, a standing grant is
    // bordered, and refusing stays quiet ink. Colour is not the answer's meaning here; position is.
    // The press target keeps the platform floor; the drawn control inside it is the compact pill.
    buttonAllow: {
        justifyContent: 'center',
        paddingHorizontal: theme.space.s2,
    },
    buttonDeny: {
        backgroundColor: 'transparent',
    },
    buttonAllowAll: {
        justifyContent: 'center',
        paddingHorizontal: theme.space.s2,
    },
    buttonSelected: {
        backgroundColor: 'transparent',
        borderLeftColor: theme.colors.permissionButton.selected.border,
    },
    buttonInactive: {
        opacity: 0.3,
    },
    buttonContent: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s4,
        minHeight: 18,
        flexShrink: 1,
    },
    icon: {
        marginRight: theme.space.s2,
    },
    buttonText: {
        ...Typography.variant('body'),
        color: theme.colors.text.secondary,
        flexShrink: 1,
    },
    buttonTextAllow: {
        color: theme.colors.button.primary.tint,
        fontWeight: '600',
        backgroundColor: theme.colors.button.primary.background,
        borderRadius: 8,
        overflow: 'hidden',
        paddingHorizontal: BUTTON_HORIZONTAL_PADDING,
        paddingVertical: theme.space.s4,
    },
    buttonTextDeny: {
        color: theme.colors.text.secondary,
        fontWeight: '500',
    },
    buttonTextAllowAll: {
        color: theme.colors.text.primary,
        fontWeight: '500',
        borderWidth: 1,
        borderColor: theme.colors.border.default,
        borderRadius: 8,
        paddingHorizontal: BUTTON_HORIZONTAL_PADDING - 1,
        paddingVertical: theme.space.s4,
    },
    buttonTextSelected: {
        color: theme.colors.permissionButton.selected.text,
        fontWeight: '500',
    },
    buttonForSession: {
        justifyContent: 'center',
        paddingHorizontal: theme.space.s2,
    },
    buttonTextForSession: {
        color: theme.colors.text.primary,
        fontWeight: '500',
        borderWidth: 1,
        borderColor: theme.colors.border.default,
        borderRadius: 8,
        paddingHorizontal: BUTTON_HORIZONTAL_PADDING - 1,
        paddingVertical: theme.space.s4,
    },
    buttonTextAllowRule: {
        color: theme.colors.text.primary,
        fontWeight: '500',
        borderWidth: 1,
        borderColor: theme.colors.border.default,
        borderRadius: 8,
        paddingHorizontal: BUTTON_HORIZONTAL_PADDING - 1,
        paddingVertical: theme.space.s4,
    },
    loadingIndicatorAllow: {
        color: theme.colors.button.primary.tint,
    },
    loadingIndicatorDeny: {
        color: theme.colors.text.secondary,
    },
    loadingIndicatorAllowAll: {
        color: theme.colors.text.primary,
    },
    loadingIndicatorForSession: {
        color: theme.colors.text.primary,
    },
    loadingIndicatorAllowRule: {
        color: theme.colors.text.primary,
    },
    iconApproved: {
        color: theme.colors.permissionButton.allow.text,
    },
    iconDenied: {
        color: theme.colors.permissionButton.deny.text,
    },
}));

export const PermissionFooter: React.FC<PermissionFooterProps> = React.memo((props) => (
    <NativePlanApprovalScope toolName={props.toolName} input={props.toolInput}
        request={props.sessionId === undefined || props.executionRun !== undefined ? null : props.permission}>
        <PermissionFooterAnswers {...props} />
    </NativePlanApprovalScope>
));

/** A plan's own card answers it; every other request is answered here. */
function PermissionFooterAnswers(props: PermissionFooterProps) {
    return useNativePlanAnsweredByCard(props.executionRun === undefined ? props.permission.id : null) ? null : <PermissionFooterBody {...props} />;
}

const PermissionFooterBody = React.memo(({
    permission,
    sessionId: sessionIdProp,
    executionRun,
    serverId,
    messageId,
    toolName,
    toolInput,
    metadata,
    canApprovePermissions: callerCanApprovePermissions,
    disabledReason,
    embedded = false,
    alignFirstButtonToStart = false,
}: PermissionFooterProps) => {
    const planApproval = useScopedNativePlanApproval(executionRun === undefined ? permission.id : null);
    const { theme } = useUnistyles();
    const source = useSessionTranscriptSource();
    const interaction = source.useInteraction();
    const requestPending = permission.status === 'pending';
    const loadedRequest = source.useAgentStateSelection(
        React.useCallback(
            (state) => state?.requests?.[permission.id] ?? null,
            [permission.id],
        ),
    );
    const projectedRequest = useProjectedPendingRequest(source, 'permission',
        requestPending && executionRun === undefined ? permission.id : null);
    // A loaded request supersedes a retained transcript projection, including
    // clearing its source. Otherwise keep the request's projected scope.
    const requestSource = loadedRequest ? loadedRequest.source : permission.source;
    const nativeChoices = projectedRequest ? projectedRequest.nativeChoices : loadedRequest ? loadedRequest.nativeChoices : permission.nativeChoices;
    const nativeChoiceAvailability = projectedRequest?.nativeChoiceAvailability ?? permission.nativeChoiceAvailability;
    const onceOnlyApproval = executionRun === undefined
        && !supportsSessionPermissionPersistence(requestSource);
    const actions = source.actions;
    const machineAway = executionRun === undefined && interaction.machineOffline === true;
    const waitsForMachine = machineAway && requestPending && requestWaitsForMachine(interaction, {
        tool: toolName, turnId: permission.turnId, createdAt: projectedRequest?.createdAt ?? loadedRequest?.createdAt });
    const canApprovePermissions = callerCanApprovePermissions !== false && (executionRun !== undefined
        ? executionRun.respond !== undefined
        : actions !== null && interaction.canApprovePermissions && !waitsForMachine);
    disabledReason = disabledReason ?? (executionRun === undefined ? interaction.permissionDisabledReason : undefined)
        ?? (waitsForMachine ? 'machineAway' : undefined);
    const styles = stylesheet;
    const historicalAgentId = useHistoricalTranscriptAgentId();
    // The catalog write targets the request's Home; a tray card may leave `serverId` to the transcript source.
    // When `serverId` is defined, both accountScope and catalogScope resolve the exact same Home scope.
    const catalogScopeResolution = useServerCredentialAccountScopeResolution(serverId ?? source.serverId ?? undefined);
    const catalogScope = catalogScopeResolution.kind === 'bound' ? catalogScopeResolution.scope : null;
    const accountScope = serverId === undefined ? undefined : catalogScope;
    const alignedButtonStyle = alignFirstButtonToStart ? styles.buttonAlignedToStart : null;
    // The shared narrow-row rule: where the decisions cannot share one line (a popover, a phone), they
    // stack one per line in their order instead of wrapping into staggered rows.
    const [stacked, setStacked] = useState(false);
    const onDecisionsLayout = React.useCallback((event: LayoutChangeEvent) => {
        const next = isHappierPageRowNarrow(event.nativeEvent.layout.width);
        setStacked((current) => (current === next ? current : next));
    }, []);
    // The Session transport below is reachable only when no Execution Run owns
    // the request: that origin renders its own two decisions and never reads
    // or answers a Session.
    const sessionId = sessionIdProp ?? '';
    const projectedTurnId = planApproval ? planApproval.occurrence.turnId
        : permission.turnId?.trim() || projectedRequest?.turnId;
    const occurrenceFacts = {
        ...pendingRequestOccurrenceFacts(planApproval ? planApproval.occurrence : { turnId: projectedTurnId,
            createdAt: projectedTurnId === projectedRequest?.turnId ? projectedRequest?.createdAt : undefined }),
        turnId: projectedTurnId,
        accountId: source.useAuthorship().viewerScope?.accountId,
    };
    const { waitingAnswer, unsentAnswer } = useTranscriptKeptAnswer(source, executionRun !== undefined ? null : { id: permission.id,
        turnId: permission.turnId?.trim() || projectedTurnId,
        createdAt: permission.requestCreatedAt ?? occurrenceFacts.requestCreatedAt }, requestPending);
    const sleepingComputer = source.useSleepingComputer?.(requestPending && executionRun === undefined
        && canApprovePermissions && !waitingAnswer) ?? null;
    const answersHeld = source.useAnswersHeld?.(requestPending && executionRun === undefined
        && canApprovePermissions && !waitingAnswer) === true;
    const { mountedComposer, redirectTarget, hasRedirectDraft, redirectsDraft } = useMountedPermissionDecision(
        executionRun === undefined && source.kind === 'app' ? sessionId : null,
        canApprovePermissions && !answersHeld && !waitingAnswer && permission.status === 'pending' && projectedTurnId
            ? { requestId: permission.id, turnId: projectedTurnId } : null,
    );
    const denyLabel = hasRedirectDraft && !redirectsDraft ? t('agentInput.permissionRedirect.declineOnly') : t('common.no');
    const requestIdentity: PermissionRequestIdentity = {
        originId: executionRun === undefined ? `session:${sessionId}` : `executionRun:${executionRun.executionRunId}`,
        serverId: serverId ?? source.serverId ?? undefined,
        permissionId: permission.id,
        ...(projectedTurnId ? { turnId: projectedTurnId } : {}),
    };
    const [loadingRequestIdentity, setLoadingRequestIdentity] = useState<PermissionRequestIdentity | null>(null);
    const [storedLoadingButton, setLoadingButton] = useState<'allow' | 'deny' | 'abort' | null>(null);
    const [storedLoadingAllEdits, setLoadingAllEdits] = useState(false);
    const [storedLoadingForSession, setLoadingForSession] = useState(false);
    const [storedLoadingForSessionPrefix, setLoadingForSessionPrefix] = useState(false);
    const [storedLoadingForSessionCommandName, setLoadingForSessionCommandName] = useState(false);
    const [storedLoadingExecPolicy, setLoadingExecPolicy] = useState(false);
    const [storedLoadingChoiceId, setLoadingChoiceId] = useState<string | null>(null);
    const [storedActionFailure, setStoredActionFailure] = useState<PermissionActionFailureDisplay | null>(null);
    const permissionActionInFlight = useRef<PermissionActionInFlight | null>(null);
    const isMounted = useRef(true);
    const requestKey = permissionAnswerRequestKey(requestIdentity);
    const answerUnconfirmedForRequest = usePermissionAnswerUnconfirmed(requestKey);
    const isCurrentRequestLoading = isSamePermissionRequest(loadingRequestIdentity, requestIdentity);
    const loadingButton = isCurrentRequestLoading ? storedLoadingButton : null;
    const loadingAllEdits = isCurrentRequestLoading && storedLoadingAllEdits;
    const loadingForSession = isCurrentRequestLoading && storedLoadingForSession;
    const loadingForSessionPrefix = isCurrentRequestLoading && storedLoadingForSessionPrefix;
    const loadingForSessionCommandName = isCurrentRequestLoading && storedLoadingForSessionCommandName;
    const loadingExecPolicy = isCurrentRequestLoading && storedLoadingExecPolicy;
    const actionFailure = isSamePermissionRequest(storedActionFailure?.requestIdentity ?? null, requestIdentity)
        ? storedActionFailure
        : null;
    /** An answer the Execution Run's caller already holds keeps both decisions withdrawn. */
    const executionRunAnswerPending = executionRun?.pendingRequestIds.has(permission.id) === true;
    const primaryAnswerRef = usePendingPromptPrimaryFocus(permission.id,
        executionRun === undefined && canApprovePermissions && permission.status === 'pending' && !disabledReason
        && !isCurrentRequestLoading && !answersHeld && !waitingAnswer, messageId, occurrenceFacts);

    React.useEffect(() => {
        isMounted.current = true;
        return () => {
            isMounted.current = false;
        };
    }, []);

    // The request settling is what ends the unconfirmed state; a new request id has its own key.
    React.useEffect(() => {
        if (!requestPending) clearPermissionAnswerUnconfirmed(requestKey);
    }, [requestPending, requestKey]);
    
    // A terminal outcome was decided by whoever was running at the time, so a
    // Session that later switched Agent must not re-label its history. A
    // pending request is the opposite case: it is live, and only the current
    // Agent can answer it, so live authority is kept there deliberately.
    const liveAgentId = resolveAgentIdForPermissionUi({ metadata, flavor: metadata?.flavor, toolName });
    const agentId = permission.status === 'pending'
        ? liveAgentId
        : (historicalAgentId ?? liveAgentId);
    // Stored occurrences without offered choices use frozen predecessor
    // response semantics. Live occurrences render their producer's choices;
    // current descriptors do not decide those answers.
    const permissionBehavior = resolveSessionPermissionBehavior({ agentId, metadata, accountScope });
    const copy = getPermissionFooterCopy(permissionBehavior?.promptProtocol);
    // The primary Allow once / Always for this session / Deny decisions share
    // one answer owner with the plugin UI Host API, so both mean the same
    // provider decision.
    const answerPolicy = resolveSessionPermissionAnswerPolicy({
        permissionBehavior,
        suggestions: permission?.suggestions,
    });
    const showingNativeDecisions = requestPending || nativeChoices === undefined;
    const choices = resolveSessionPermissionChoices({ toolName, toolInput, source: requestSource,
        nativeChoices, nativeChoiceAvailability: showingNativeDecisions ? nativeChoiceAvailability : undefined,
        suggestions: permission.suggestions, permissionBehavior,
        mcpTool: executionRun === undefined ? permission.mcpTool : undefined,
        canWriteCatalog: showingNativeDecisions ? canApprovePermissions && catalogScope !== null : undefined });
    const hasChoice = (id: typeof choices[number]['id']) => choices.some(choice => choice.id === id);
    const isCodexDecision = answerPolicy.protocol === 'codexDecision';
    const submitPermissionChoice = async (choiceId: typeof choices[number]['id'], feedback?: string) => {
        const choice = choices.find(candidate => candidate.id === choiceId);
        if (!choice) return;
        const requestCreatedAt = permission.requestCreatedAt ?? (planApproval ? occurrenceFacts.requestCreatedAt : undefined);
        const send = async (text?: string) => {
            const { nativeChoice } = buildSessionPermissionChoiceActionAnswer(choice, text);
            if (executionRun !== undefined && nativeChoice) {
                await executionRun.respond?.({ requestId: permission.id, nativeChoice });
                return;
            }
            return await actions?.respondToPermission({
                id: permission.id,
                ...(projectedTurnId !== undefined ? { turnId: projectedTurnId } : {}),
                ...choice.response,
                ...(nativeChoice ? { nativeChoice } : {}),
                ...(requestCreatedAt == null ? {} : { requestCreatedAt }),
            });
        };
        if (!planApproval) {
            await send(feedback);
            return;
        }
        const respond = () => send(feedback);
        return isRefusingPermissionChoice(choice) ? planApproval.decline(respond) : planApproval.start(respond);
    };
    // MCP tools named by the catalog get the one choice that outlives the session (P8 U8.5, lab xa A).
    const mcpIdentity = hasChoice('mcp_always_allow') ? permission.mcpTool : null;
    const alwaysAllowNode = mcpIdentity ? (
        <McpAlwaysAllowDecision
            requestId={permission.id}
            {...(projectedTurnId !== undefined ? { turnId: projectedTurnId } : {})}
            {...(requestSource !== undefined ? { source: requestSource } : {})}
            identity={mcpIdentity}
            scope={catalogScope}
            canWriteCatalog={canApprovePermissions}
            pending={permission.status === 'pending'}
            answerForSession={async () => {
                await submitPermissionChoice('always_allow');
                markTranscriptPromptAnswered(source, permission.id, occurrenceFacts);
            }}
            renderDecision={(decision) => (
                <PermissionDecisionButton
                    testID="permission-footer.always-allow"
                    accessibilityRole="button"
                    accessibilityState={{ busy: decision.busy }}
                    style={[styles.button, alignedButtonStyle]}
                    onPress={decision.onPress}
                    activeOpacity={0.7}
                >
                    <View style={styles.buttonContent}>
                        <Text style={styles.buttonText} numberOfLines={1} ellipsizeMode="tail">{decision.label}</Text>
                    </View>
                </PermissionDecisionButton>
            )}
        />
    ) : null;
    const canApproveExecPolicy = hasChoice('allow_execpolicy');

    // The Home keeps the answer until the computer is back: it stands where its buttons were, and none is offered again.
    // It outlives the Session's activity: the computer it waits for is what made the Session inactive.
    // One the agent never got keeps standing there, with the reason.
    const keptAnswer = waitingAnswer ?? unsentAnswer;
    if (keptAnswer) {
        return (
            <View style={[styles.container, embedded ? styles.containerEmbedded : styles.containerStandalone]}>
                <PermissionAnswerWaitingNotice testIDPrefix="permission-footer" loading={keptAnswer === 'loading'}
                    notSent={!unsentAnswer ? undefined : permission.status === 'canceled' ? 'ended' : 'overtaken'}
                    answer={keptAnswer === 'loading' ? undefined : presentGivenPermissionAnswer(choices, keptAnswer)} />
            </View>
        );
    }

    const canRecoverInactiveCatalog = disabledReason === 'inactive'
        && permission.status === 'approved' && nativeChoices !== undefined;
    if (disabledReason === 'inactive' && !canRecoverInactiveCatalog) {
        return null;
    }

    // Without a current responder the Execution Run's request is shown, not decided.
    if (executionRun !== undefined && executionRun.respond === undefined) {
        return null;
    }

    if (!canApprovePermissions && permission.status === 'pending') {
        const disabledMessage =
            resolvePermissionDisabledMessage(disabledReason);
        return (
            <View style={{ marginTop: theme.space.s8, paddingHorizontal: theme.space.s12, paddingBottom: theme.space.s12 }}>
                <View style={{
                    backgroundColor: glassContentFill(theme.colors.surface.elevated, theme.colors, { nested: true }),
                    borderRadius: 10,
                    borderWidth: 1,
                    borderColor: theme.colors.border.default,
                    padding: theme.space.s12,
                    gap: theme.space.s6,
                }}>
                    <Text style={{ color: theme.colors.text.primary, fontWeight: '600' }}>
                        {t('session.sharing.permissionApprovalsDisabledTitle')}
                    </Text>
                    <Text style={{ color: theme.colors.text.secondary }}>
                        {disabledMessage}
                    </Text>
                </View>
            </View>
        );
    }

    const runPermissionAction = async (
        action: PermissionActionFailureKind,
        setLoading: (loading: boolean) => void,
        operation: () => Promise<boolean | void>,
        propagateFailure = false,
    ) => {
        if (!canApprovePermissions || answersHeld || (executionRun === undefined && actions === null)) return;
        if (isSamePermissionRequest(permissionActionInFlight.current?.requestIdentity ?? null, requestIdentity)) {
            return;
        }
        // An answer that may already be applied is never sent a second time blindly.
        if (isPermissionAnswerUnconfirmed(requestKey)) return;
        const token = Symbol(action);
        permissionActionInFlight.current = {
            requestIdentity,
            token,
        };
        setStoredActionFailure(null);
        setLoadingButton(null);
        setLoadingAllEdits(false);
        setLoadingForSession(false);
        setLoadingForSessionPrefix(false);
        setLoadingForSessionCommandName(false);
        setLoadingExecPolicy(false);
        setLoadingRequestIdentity(requestIdentity);
        setLoading(true);
        try {
            const answered = await operation();
            if (answered !== false && executionRun === undefined) markTranscriptPromptAnswered(source, permission.id, occurrenceFacts);
        } catch (error) {
            // The response may already be applied when its result was lost: withhold both decisions
            // for this request, even if the footer that sent it is gone, instead of inviting a blind resend.
            const disposition = readPermissionActionDisposition(error);
            if (disposition === 'demoUnavailable') {
                if (propagateFailure) throw error;
                if (isMounted.current) presentDemoUnavailableNotice();
                return;
            }
            if (disposition === 'outcomeUnknown') markPermissionAnswerUnconfirmed(requestKey, error);
            if (isMounted.current && permissionActionInFlight.current?.token === token) {
                setStoredActionFailure((previousDisplay) => ({
                    requestIdentity,
                    reason: disposition === 'awaitingApproval' ? describeAnswerAwaitingApproval() : resolveActionExecutionErrorMessage(
                        (error instanceof Error && readActionExecutionFailureRecord(error.cause)) || error,
                        '',
                        executionRun === undefined ? { closedCodesOnly: true } : undefined,
                    ),
                    failure: recordPermissionActionFailure(
                        action,
                        error,
                        isSamePermissionRequest(previousDisplay?.requestIdentity ?? null, requestIdentity)
                            ? previousDisplay?.failure ?? null
                            : null,
                    ),
                }));
            } else {
                // The request can be replaced or the footer can unmount while its RPC is pending.
                // Keep the sanitized operational record, but do not project stale failure UI.
                recordPermissionActionFailure(action, error, null);
            }
            if (propagateFailure) throw error;
        } finally {
            if (permissionActionInFlight.current?.token === token) {
                permissionActionInFlight.current = null;
                if (isMounted.current) {
                    setLoading(false);
                    setLoadingRequestIdentity((currentIdentity) =>
                        isSamePermissionRequest(currentIdentity, requestIdentity) ? null : currentIdentity
                    );
                }
            }
        }
    };

    const handleApprove = async () => {
        if (permission.status !== 'pending' || loadingButton !== null || loadingAllEdits || loadingForSession || executionRunAnswerPending) return;

        await runPermissionAction('approve', (loading) => setLoadingButton(loading ? 'allow' : null), async () => {
            if (executionRun !== undefined) {
                await executionRun.respond?.({ requestId: permission.id, approved: true });
                return;
            }
            return await submitPermissionChoice('allow');
        });
    };

    const handleApproveAllEdits = async () => {
        if (permission.status !== 'pending' || isCurrentRequestLoading || !hasChoice('allow_all_edits')) return;
        await runPermissionAction('approve_all_edits', setLoadingAllEdits, async () => {
            await submitPermissionChoice('allow_all_edits');
        });
    };

    const handleApproveForSession = async () => {
        if (onceOnlyApproval) return;
        if (permission.status !== 'pending' || loadingButton !== null || loadingAllEdits || loadingForSession || loadingForSessionPrefix || !toolName) return;

        await runPermissionAction('approve_for_session', setLoadingForSession, async () => {
            return await submitPermissionChoice('always_allow');
        });
    };

    const handleApproveForSessionSubcommand = async () => {
        if (permission.status !== 'pending' || isCurrentRequestLoading || !hasChoice('allow_subcommand')) return;
        await runPermissionAction('approve_for_session_subcommand', setLoadingForSessionPrefix, async () => {
            await submitPermissionChoice('allow_subcommand');
        });
    };

    const handleApproveForSessionCommandName = async () => {
        if (permission.status !== 'pending' || isCurrentRequestLoading || !hasChoice('allow_command')) return;
        await runPermissionAction('approve_for_session_command', setLoadingForSessionCommandName, async () => {
            await submitPermissionChoice('allow_command');
        });
    };

    const handleDeny = async () => {
        if (permission.status !== 'pending' || loadingButton !== null || loadingAllEdits || loadingForSession || executionRunAnswerPending) return;
        if (redirectTarget && redirectsDraft && !answerUnconfirmedForRequest) {
            mountedComposer?.redirect([redirectTarget]);
            return;
        }

        await runPermissionAction('deny', (loading) => setLoadingButton(loading ? 'deny' : null), async () => {
            if (executionRun !== undefined) {
                await executionRun.respond?.({ requestId: permission.id, approved: false });
                return;
            }
            return await submitPermissionChoice('deny');
        });
    };

    const handleStop = async () => {
        if (permission.status !== 'pending' || loadingButton !== null || loadingAllEdits || loadingForSession) return;

        await runPermissionAction('stop', (loading) => setLoadingButton(loading ? 'abort' : null), async () => {
            return await submitPermissionChoice('stop');
        });
    };
    
    const handleDecisionApprove = async () => {
        if (permission.status !== 'pending' || loadingButton !== null || loadingForSession || loadingExecPolicy) return;
        
        await runPermissionAction('approve', (loading) => setLoadingButton(loading ? 'allow' : null), async () => {
            return await submitPermissionChoice('allow');
        });
    };
    
    const handleDecisionApproveForSession = async () => {
        if (onceOnlyApproval) return;
        if (permission.status !== 'pending' || loadingButton !== null || loadingForSession || loadingExecPolicy) return;
        
        await runPermissionAction('approve_for_session', setLoadingForSession, async () => {
            return await submitPermissionChoice('always_allow');
        });
    };

    const handleDecisionApproveExecPolicy = async () => {
        if (permission.status !== 'pending' || isCurrentRequestLoading || !hasChoice('allow_execpolicy')) return;
        await runPermissionAction('approve_execpolicy', setLoadingExecPolicy, async () => {
            await submitPermissionChoice('allow_execpolicy');
        });
    };

    const isApproved = permission.status === 'approved';
    const isDenied = permission.status === 'denied';
    const isPending = permission.status === 'pending';
    const answerUnconfirmed = answerUnconfirmedForRequest && isPending;
    const answerWithheld = answerUnconfirmed || (answersHeld && isPending);
    const isStopped = isDenied && permission.decision === 'abort';
    const isDeniedViaNo = isDenied && !isStopped;

    // Helper function to check if tool matches allowed pattern
    const getAllowedToolsList = (permission: any): string[] | undefined => {
        const list = permission?.allowedTools ?? permission?.allowTools;
        return Array.isArray(list) ? list : undefined;
    };

    const shellToolNames = new Set(['bash', 'execute', 'shell']);


    const matchesPrefix = (command: string, prefix: string): boolean => {
        if (!command || !prefix) return false;
        if (!command.startsWith(prefix)) return false;
        if (command.length === prefix.length) return true;
        if (prefix.endsWith(' ')) return true;
        return command[prefix.length] === ' ';
    };

    const isToolAllowed = (toolName: string, toolInput: any, allowedTools: string[] | undefined): boolean => {
        if (!allowedTools) return false;
        
        // Direct match for non-Bash tools
        if (allowedTools.includes(toolName)) return true;
        
        // For shell/exec tools, check exact command match
        const command = extractShellCommand(toolInput);
        const lower = toolName.toLowerCase();
        if (command && shellToolNames.has(lower)) {
            const exact = `${toolName}(${command})`;
            if (allowedTools.includes(exact)) return true;

            // Also accept prefixes (e.g. `Bash(git status:*)`) and shell-tool synonyms.
            if (!isBroadShellGrantEligible(command)) return false;
            const effectiveCommand = command.trim();
            for (const item of allowedTools) {
                if (typeof item !== 'string') continue;
                const parsed = parseParenIdentifier(item);
                if (!parsed) continue;
                if (!shellToolNames.has(parsed.name.toLowerCase())) continue;

                const spec = parsed.spec;
                if (spec.endsWith(':*')) {
                    const prefix = spec.slice(0, -2);
                    if (prefix && matchesPrefix(effectiveCommand, prefix)) return true;
                } else if (spec === command) {
                    return true;
                }
            }
        }
        
        return false;
    };

    // Detect which button was used based on mode (for Claude) or decision (for Codex)
    const allowedTools = getAllowedToolsList(permission);
    const commandForShell = extractShellCommand(toolInput);
    const isShellTool = shellToolNames.has(toolName.toLowerCase());

    const isApprovedForSessionSubcommand = (() => {
        if (!isApproved || !allowedTools || !isShellTool || !commandForShell) return false;
        if (!isBroadShellGrantEligible(commandForShell)) return false;
        const effectiveCommand = commandForShell.trim();
        const parts = effectiveCommand.split(/\s+/).filter(Boolean);
        const cmd = parts[0];
        const sub = parts[1];
        if (!cmd || !sub) return false;
        if (sub.startsWith('-')) return false;
        if (!['git', 'npm', 'yarn', 'pnpm', 'cargo', 'docker', 'kubectl', 'gh', 'brew'].includes(cmd)) return false;

        for (const item of allowedTools) {
            if (typeof item !== 'string') continue;
            const parsed = parseParenIdentifier(item);
            if (!parsed) continue;
            if (!shellToolNames.has(parsed.name.toLowerCase())) continue;
            const spec = parsed.spec;
            if (spec.endsWith(':*')) {
                const prefix = spec.slice(0, -2);
                if (prefix && matchesPrefix(effectiveCommand, prefix) && prefix.trim() === `${cmd} ${sub}`) return true;
            }
        }
        return false;
    })();

    const isApprovedForSessionExact = (() => {
        if (!isApproved || !allowedTools || !isShellTool || !commandForShell) return false;
        for (const item of allowedTools) {
            if (typeof item !== 'string') continue;
            const parsed = parseParenIdentifier(item);
            if (!parsed) continue;
            if (!shellToolNames.has(parsed.name.toLowerCase())) continue;
            if (!parsed.spec.endsWith(':*') && parsed.spec === commandForShell) return true;
        }
        return false;
    })();

    const isApprovedForSessionToolWide = (() => {
        if (!isApproved || !allowedTools || !isShellTool) return false;
        return allowedTools.some((item) => typeof item === 'string' && item.toLowerCase() === toolName.toLowerCase());
    })();

    const isApprovedForSessionCommandName = (() => {
        if (!isApproved || !allowedTools || !isShellTool || !commandForShell) return false;
        if (!isBroadShellGrantEligible(commandForShell)) return false;
        const effective = commandForShell.trim();
        const first = effective.split(/\s+/).filter(Boolean)[0];
        if (!first) return false;
        for (const item of allowedTools) {
            if (typeof item !== 'string') continue;
            const parsed = parseParenIdentifier(item);
            if (!parsed) continue;
            if (!shellToolNames.has(parsed.name.toLowerCase())) continue;
            if (parsed.spec === `${first}:*`) return true;
        }
        return false;
    })();

    const isApprovedForSession = isApproved && (
        isShellTool
            ? (isApprovedForSessionToolWide || isApprovedForSessionExact || isApprovedForSessionSubcommand || isApprovedForSessionCommandName)
            : isToolAllowed(toolName, toolInput, allowedTools)
    );

    const isApprovedViaAllow = isApproved && permission.mode !== 'acceptEdits' && !isApprovedForSession;
    const isApprovedViaAllEdits = isApproved && permission.mode === 'acceptEdits';
    
    // Decision-protocol status detection with fallback
    const isCodexApproved = isCodexDecision && isApproved && (permission.decision === 'approved' || !permission.decision);
    const isCodexApprovedForSession = isCodexDecision && isApproved && permission.decision === 'approved_for_session';
    const isCodexApprovedExecPolicy = isCodexDecision && isApproved && permission.decision === 'approved_execpolicy_amendment';
    const isCodexAborted = isCodexDecision && isDenied && permission.decision === 'abort';
    const sleepingComputerNode = isPending && canApprovePermissions && (sleepingComputer || machineAway)
        ? <SleepingComputerNotice computer={sleepingComputer} testIDPrefix="permission-footer" /> : null;
    const actionStatusNode = answerUnconfirmed ? (
        <PermissionAnswerUnconfirmedNotice
            requestKey={requestKey}
            requestId={permission.id}
            readRequestOutcome={executionRun === undefined ? actions?.readRequestOutcome : executionRun.readRequestOutcome}
            testIDPrefix="permission-footer"
        />
    ) : actionFailure?.failure.disposition === 'awaitingApproval' && isPending ? (
        <HappierBodyEdgeContext.Provider value>
            <SurfaceStateCard testID="permission-footer.awaiting-approval" kind="success" size="line" iconName="clock"
                accessibilitySemantics="status" title={describeAnswerAwaitingApproval()} />
        </HappierBodyEdgeContext.Provider>
    ) : actionFailure && isPending ? (
        // The footer draws its own edge (its answer buttons), so the line's glyph stands on it.
        <HappierBodyEdgeContext.Provider value>
            <SurfaceStateCard
                testID="permission-footer.action-error"
                kind="error"
                size="line"
                accessibilitySemantics="alert"
                title={actionFailure.reason || `${t('errors.operationFailed')} ${t('errors.tryAgain')}`}
            />
        </HappierBodyEdgeContext.Provider>
    ) : executionRun !== undefined && isPending && isCurrentRequestLoading ? (
        <Text accessibilityLiveRegion="polite" style={styles.buttonText}>{t('runs.send.sendingLabel')}</Text>
    ) : null;

    if (planApproval?.state.status === 'overtaken') {
        const address = normalizeSessionAddress(source.serverId, source.sessionId);
        const replacement = planApproval.currentRequestId;
        return (
            <View style={[styles.container, embedded ? styles.containerEmbedded : styles.containerStandalone]}>
                <Text accessibilityLiveRegion="polite">{t(replacement ? 'session.planOutput.overtaken' : 'session.planOutput.closed')}</Text>
                {planApproval.taskSave?.state.kind === 'saved' ? <OfferedPlanTasks save={planApproval.taskSave}
                    titles={planApproval.taskTitles} fromEarlierPlan /> : null}
                {address && replacement ? <RoundButton size="small" title={t('session.planOutput.openCurrent')}
                    onPress={() => setPendingNavigationLanding(address, replacement)} /> : null}
            </View>
        );
    }

    if (planApproval?.state.status === 'started') return null;

    if (isApproved && permission.decisionActor?.kind === 'approvalReviewer') {
        return (
            <View onLayout={onDecisionsLayout} style={[styles.container, embedded ? styles.containerEmbedded : styles.containerStandalone]}>
                <Text testID="permission-footer.approvalReviewer">{t('roles.delegation.approvedByReviewer')}</Text>
            </View>
        );
    }

    // Historical Run requests keep their Boolean response; native offers use
    // the same offered-choice presenter and their exact Run response target.
    if (executionRun !== undefined && nativeChoices === undefined) {
        const actionsDisabled = !isPending || answerWithheld || loadingButton !== null || executionRunAnswerPending;
        const decisions = [
            { key: 'allow', onPress: handleApprove, label: t('common.yes'), pendingStyle: styles.buttonTextAllow, spinnerColor: styles.loadingIndicatorAllow.color },
            { key: 'deny', onPress: handleDeny, label: denyLabel, pendingStyle: styles.buttonTextDeny, spinnerColor: styles.loadingIndicatorDeny.color },
        ] as const;
        return (
            <View onLayout={onDecisionsLayout} style={[styles.container, embedded ? styles.containerEmbedded : styles.containerStandalone]}>
                <View style={[styles.buttonContainer, stacked && styles.buttonContainerStacked, answerWithheld && styles.buttonContainerWithheld]}>
                    {decisions.map((decision) => (
                        <PermissionDecisionButton
                            key={decision.key}
                            testID={`permission-footer.${decision.key}`}
                            accessibilityRole="button"
                            accessibilityState={{
                                disabled: actionsDisabled,
                                busy: loadingButton === decision.key || executionRunAnswerPending,
                            }}
                            style={[styles.button, alignedButtonStyle, isPending && decision.key === 'allow' && styles.buttonAllow]}
                            onPress={decision.onPress}
                            disabled={actionsDisabled}
                            activeOpacity={isPending ? 0.7 : 1}
                        >
                            {loadingButton === decision.key && isPending ? (
                                <View style={[styles.buttonContent, { width: 40, height: 20, justifyContent: 'center' }]}>
                                    <ActivitySpinner size={Platform.OS === 'ios' ? 'small' : 14} color={decision.spinnerColor} />
                                </View>
                            ) : (
                                <View style={styles.buttonContent}>
                                    <Text
                                        style={[styles.buttonText, isPending && decision.pendingStyle]}
                                        numberOfLines={1}
                                        ellipsizeMode="tail"
                                    >
                                        {decision.label}
                                    </Text>
                                </View>
                            )}
                        </PermissionDecisionButton>
                    ))}
                </View>
                {actionStatusNode}
            </View>
        );
    }

    // Offered native choices (lab mb B) use the shared resolver's presentation order.
    if (nativeChoices !== undefined) {
        // In the composer's tray the composer is where feedback is written, so a narrow row says the refusal's
        // short word; a redirect keeps its own explicit label (No / Decline only) at every width.
        const planStartHeld = planApproval?.startHeld === true;
        const offeredChoices = choices.filter(isOfferedPermissionChoice)
            .filter(choice => !planStartHeld || isRefusingPermissionChoice(choice)).map(choice => redirectTarget?.choice.id === choice.id && hasRedirectDraft
            ? { ...choice, label: denyLabel, compactLabel: denyLabel }
            : mountedComposer && choice.allowsFeedback && getSessionPermissionChoiceKind(choice) === 'deny'
                ? { ...choice, compactLabel: t('common.no') } : choice);
        const loadingChoiceId = isCurrentRequestLoading ? storedLoadingChoiceId : null;
        const handleChoose = (choiceId: string, feedback?: string) => {
            const choice = offeredChoices.find(candidate => candidate.id === choiceId);
            if (!choice || !isPending || isCurrentRequestLoading || executionRunAnswerPending || choice.availability?.allowed === false) return;
            if (redirectTarget?.choice.id === choiceId && redirectsDraft && !answerUnconfirmedForRequest) {
                mountedComposer?.redirect([redirectTarget]);
                return;
            }
            const kind = getSessionPermissionChoiceKind(choice);
            void runPermissionAction(kind, (loading) => setLoadingChoiceId(loading ? choiceId : null),
                () => submitPermissionChoice(choiceId, feedback));
        };
        const ownerSessionId = sessionIdProp ?? source.sessionId;
        const ownerServerId = serverId ?? source.serverId;
        const choicesProps: React.ComponentProps<typeof PermissionFooterOfferedChoices> = {
            choices: offeredChoices,
            sessionAddress: executionRun === undefined && ownerSessionId && ownerServerId
                ? { sessionId: ownerSessionId, serverId: ownerServerId }
                : undefined,
            permissionOwnerLabel: projectedRequest?.permissionOwnerLabel ?? permission.permissionOwnerLabel,
            primaryId: selectPrimaryPermissionChoice(offeredChoices),
            disabled: !isPending || answerWithheld || isCurrentRequestLoading || executionRunAnswerPending,
            busyChoiceId: loadingChoiceId,
            feedbackPlacement: mountedComposer ? 'mounted' : 'noComposer',
            onChoose: handleChoose,
            primaryRef: primaryAnswerRef,
            requestLabel: formatPermissionRequestDisplayHeadline({ toolName, toolInput, metadata: metadata ?? null }),
        };
        const catalogChoice = offeredChoices.find((choice): choice is typeof choice & Required<Pick<typeof choice, 'catalog' | 'followUp'>> =>
            choice.catalog !== undefined && choice.followUp !== undefined);
        const catalogConsent = catalogChoice ? <PermissionFooterCatalogChoice
            choice={catalogChoice} requestId={permission.id} turnId={projectedTurnId}
            scope={catalogScope} canWriteCatalog={canApprovePermissions || canRecoverInactiveCatalog} pending={isPending}
            choicesProps={choicesProps}
            answer={(feedback) => runPermissionAction(getSessionPermissionChoiceKind(catalogChoice),
                (loading) => setLoadingChoiceId(loading ? catalogChoice.id : null),
                () => submitPermissionChoice(catalogChoice.id, feedback), true)}
        /> : null;
        if (!isPending) return isApproved ? catalogConsent : null;

        return (
            <View onLayout={onDecisionsLayout} style={[styles.container, embedded ? styles.containerEmbedded : styles.containerStandalone]}>
                {sleepingComputerNode}
                {planApproval?.taskSave && planApproval.taskSave.state.kind !== 'unsaved'
                    ? <OfferedPlanTasks save={planApproval.taskSave} titles={planApproval.taskTitles} /> : null}
                <View style={answerWithheld ? styles.buttonContainerWithheld : null}>
                    {catalogConsent ?? <PermissionFooterOfferedChoices {...choicesProps} />}
                </View>
                {actionStatusNode}
            </View>
        );
    }

    // Do not borrow a bundled Agent's approval semantics when the current
    // Agent did not publish a recognized prompt protocol. A single explicit
    // denial keeps the request answerable without granting any authority.
    if (copy.protocol === 'unavailable') {
        const actionsDisabled = !isPending || answerWithheld || loadingButton !== null;
        return (
            <View onLayout={onDecisionsLayout} style={[styles.container, embedded ? styles.containerEmbedded : styles.containerStandalone]}>
                {sleepingComputerNode}
                <View style={[styles.buttonContainer, stacked && styles.buttonContainerStacked, answerWithheld && styles.buttonContainerWithheld]}>
                    <PermissionDecisionButton
                        testID="permission-footer.deny"
                        ref={primaryAnswerRef}
                        accessibilityRole="button"
                        accessibilityState={{
                            disabled: actionsDisabled,
                            selected: isDeniedViaNo,
                            busy: loadingButton === 'deny',
                        }}
                        style={[
                            styles.button,
                            alignedButtonStyle,
                            isPending && styles.buttonDeny,
                            isDeniedViaNo && styles.buttonSelected,
                            isApproved && styles.buttonInactive,
                        ]}
                        onPress={handleDeny}
                        disabled={actionsDisabled}
                        activeOpacity={isPending ? 0.7 : 1}
                    >
                        {loadingButton === 'deny' && isPending ? (
                            <View style={[styles.buttonContent, { width: 40, height: 20, justifyContent: 'center' }]}>
                                <ActivitySpinner size={Platform.OS === 'ios' ? 'small' : 14} color={styles.loadingIndicatorDeny.color} />
                            </View>
                        ) : (
                            <View style={styles.buttonContent}>
                                <Text
                                    style={[
                                        styles.buttonText,
                                        isPending && styles.buttonTextDeny,
                                        isDeniedViaNo && styles.buttonTextSelected,
                                    ]}
                                    numberOfLines={1}
                                    ellipsizeMode="tail"
                                >
                                    {hasRedirectDraft ? denyLabel : t(copy.denyKey)}
                                </Text>
                            </View>
                        )}
                    </PermissionDecisionButton>
                </View>
                {actionStatusNode}
            </View>
        );
    }

    // Render Codex-style decision buttons if the agent uses the Codex decision protocol.
    if (copy.protocol === 'codexDecision') {
        const actionsDisabled = !isPending || answerWithheld || loadingButton !== null || loadingForSession || loadingExecPolicy;
        return (
            <View onLayout={onDecisionsLayout} style={[styles.container, embedded ? styles.containerEmbedded : styles.containerStandalone]}>
                {sleepingComputerNode}
                <View style={[styles.buttonContainer, stacked && styles.buttonContainerStacked, answerWithheld && styles.buttonContainerWithheld]}>
                    {/* Decision protocol: Yes button */}
                    <PermissionDecisionButton
                        testID="permission-footer.allow"
                        ref={primaryAnswerRef}
                        accessibilityRole="button"
                        accessibilityState={{
                            disabled: actionsDisabled,
                            selected: isCodexApproved,
                            busy: loadingButton === 'allow',
                        }}
                        style={[
                            styles.button,
                            alignedButtonStyle,
                            isPending && styles.buttonAllow,
                            isCodexApproved && styles.buttonSelected,
                            (isCodexAborted || isCodexApprovedForSession || isCodexApprovedExecPolicy) && styles.buttonInactive
                        ]}
                        onPress={handleDecisionApprove}
                        disabled={actionsDisabled}
                        activeOpacity={isPending ? 0.7 : 1}
                    >
                        {loadingButton === 'allow' && isPending ? (
                            <View style={[styles.buttonContent, { width: 40, height: 20, justifyContent: 'center' }]}>
                                <ActivitySpinner size={Platform.OS === 'ios' ? "small" : 14} color={styles.loadingIndicatorAllow.color} />
                            </View>
                        ) : (
                            <View style={styles.buttonContent}>
                                <Text style={[
                                    styles.buttonText,
                                    isPending && styles.buttonTextAllow,
                                    isCodexApproved && styles.buttonTextSelected
                                ]} numberOfLines={1} ellipsizeMode="tail">
                                    {t('common.yes')}
                                </Text>
                            </View>
                        )}
                    </PermissionDecisionButton>

                    {/* Decision protocol: Yes, always allow this command button */}
                    {canApproveExecPolicy && (
                        <PermissionDecisionButton
                            testID="permission-footer.allow-execpolicy"
                            accessibilityRole="button"
                            accessibilityState={{
                                disabled: actionsDisabled,
                                selected: isCodexApprovedExecPolicy,
                                busy: loadingExecPolicy,
                            }}
                            style={[
                                styles.button,
                                alignedButtonStyle,
                                isPending && styles.buttonForSession,
                                isCodexApprovedExecPolicy && styles.buttonSelected,
                                (isCodexAborted || isCodexApproved || isCodexApprovedForSession) && styles.buttonInactive
                            ]}
                            onPress={handleDecisionApproveExecPolicy}
                            disabled={actionsDisabled}
                            activeOpacity={isPending ? 0.7 : 1}
                        >
                            {loadingExecPolicy && isPending ? (
                                <View style={[styles.buttonContent, { width: 40, height: 20, justifyContent: 'center' }]}>
                                    <ActivitySpinner size={Platform.OS === 'ios' ? "small" : 14} color={styles.loadingIndicatorForSession.color} />
                                </View>
                            ) : (
                                <View style={styles.buttonContent}>
                                    <Text style={[
                                        styles.buttonText,
                                        isPending && styles.buttonTextForSession,
                                        isCodexApprovedExecPolicy && styles.buttonTextSelected
                                    ]} numberOfLines={1} ellipsizeMode="tail">
                                        {t(copy.yesAlwaysAllowCommandKey)}
                                    </Text>
                                </View>
                            )}
                        </PermissionDecisionButton>
                    )}

                    {alwaysAllowNode}

                    {/* Decision protocol: Yes, and don't ask for a session button */}
                    {hasChoice('always_allow') && (
                    <PermissionDecisionButton
                        testID="permission-footer.allow-for-session"
                        accessibilityRole="button"
                        accessibilityState={{
                            disabled: actionsDisabled,
                            selected: isCodexApprovedForSession,
                            busy: loadingForSession,
                        }}
                        style={[
                            styles.button,
                            alignedButtonStyle,
                            isPending && styles.buttonForSession,
                            isCodexApprovedForSession && styles.buttonSelected,
                            (isCodexAborted || isCodexApproved || isCodexApprovedExecPolicy) && styles.buttonInactive
                        ]}
                        onPress={handleDecisionApproveForSession}
                        disabled={actionsDisabled}
                        activeOpacity={isPending ? 0.7 : 1}
                    >
                        {loadingForSession && isPending ? (
                            <View style={[styles.buttonContent, { width: 40, height: 20, justifyContent: 'center' }]}>
                                <ActivitySpinner size={Platform.OS === 'ios' ? "small" : 14} color={styles.loadingIndicatorAllowRule.color} />
                            </View>
                        ) : (
                            <View style={styles.buttonContent}>
                                <Text style={[
                                    styles.buttonText,
                                    isPending && styles.buttonTextAllowRule,
                                    isCodexApprovedForSession && styles.buttonTextSelected
                                ]} numberOfLines={1} ellipsizeMode="tail">
                                    {t(copy.yesForSessionKey)}
                                </Text>
                            </View>
                        )}
                    </PermissionDecisionButton>
                    )}

                    <PermissionDecisionButton
                        testID="permission-footer.deny"
                        accessibilityRole="button"
                        accessibilityState={{
                            disabled: actionsDisabled,
                            selected: isDeniedViaNo,
                            busy: loadingButton === 'deny',
                        }}
                        style={[
                            styles.button,
                            alignedButtonStyle,
                            isPending && styles.buttonDeny,
                            isDeniedViaNo && styles.buttonSelected,
                            (isCodexAborted || isCodexApproved || isCodexApprovedForSession || isCodexApprovedExecPolicy) && styles.buttonInactive,
                        ]}
                        onPress={handleDeny}
                        disabled={actionsDisabled}
                        activeOpacity={isPending ? 0.7 : 1}
                    >
                        {loadingButton === 'deny' && isPending ? (
                            <View style={[styles.buttonContent, { width: 40, height: 20, justifyContent: 'center' }]}>
                                <ActivitySpinner size={Platform.OS === 'ios' ? "small" : 14} color={styles.loadingIndicatorDeny.color} />
                            </View>
                        ) : (
                            <View style={styles.buttonContent}>
                                <Text
                                    style={[
                                        styles.buttonText,
                                        isPending && styles.buttonTextDeny,
                                        isDeniedViaNo && styles.buttonTextSelected,
                                    ]}
                                    numberOfLines={1}
                                    ellipsizeMode="tail"
                                >
                                    {denyLabel}
                                </Text>
                            </View>
                        )}
                    </PermissionDecisionButton>

                    {/* Decision-protocol providers can customize stop handling through registry behavior. */}
                    <PermissionDecisionButton
                        testID="permission-footer.stop"
                        accessibilityRole="button"
                        accessibilityState={{
                            disabled: actionsDisabled,
                            selected: isCodexAborted,
                            busy: loadingButton === 'abort',
                        }}
                        style={[
                            styles.button,
                            alignedButtonStyle,
                            isPending && styles.buttonDeny,
                            isCodexAborted && styles.buttonSelected,
                            (isCodexApproved || isCodexApprovedForSession || isCodexApprovedExecPolicy) && styles.buttonInactive
                        ]}
                        onPress={handleStop}
                        disabled={actionsDisabled}
                        activeOpacity={isPending ? 0.7 : 1}
                    >
                        {loadingButton === 'abort' && isPending ? (
                            <View style={[styles.buttonContent, { width: 40, height: 20, justifyContent: 'center' }]}>
                                <ActivitySpinner size={Platform.OS === 'ios' ? "small" : 14} color={styles.loadingIndicatorDeny.color} />
                            </View>
                        ) : (
                            <View style={styles.buttonContent}>
                                <Text style={[
                                    styles.buttonText,
                                    isPending && styles.buttonTextDeny,
                                    isCodexAborted && styles.buttonTextSelected
                                ]} numberOfLines={1} ellipsizeMode="tail">
                                    {t(copy.stopKey)}
                                </Text>
                            </View>
                        )}
                    </PermissionDecisionButton>
                </View>
                {actionStatusNode}
            </View>
        );
    }

    // Render rule-update buttons for the non-decision protocol.
    const primaryActionsDisabled = !isPending || answerWithheld || loadingButton !== null || loadingAllEdits || loadingForSession;
    const ruleActionsDisabled = primaryActionsDisabled || loadingForSessionPrefix || loadingForSessionCommandName;
    return (
        <View onLayout={onDecisionsLayout} style={[styles.container, embedded ? styles.containerEmbedded : styles.containerStandalone]}>
            {sleepingComputerNode}
            <View style={[styles.buttonContainer, stacked && styles.buttonContainerStacked, answerWithheld && styles.buttonContainerWithheld]}>
                <PermissionDecisionButton
                    testID="permission-footer.allow"
                    ref={primaryAnswerRef}
                    accessibilityRole="button"
                    accessibilityState={{
                        disabled: primaryActionsDisabled,
                        selected: isApprovedViaAllow,
                        busy: loadingButton === 'allow',
                    }}
                    style={[
                        styles.button,
                        alignedButtonStyle,
                        isPending && styles.buttonAllow,
                        isApprovedViaAllow && styles.buttonSelected,
                        (isDenied || isApprovedViaAllEdits || isApprovedForSession) && styles.buttonInactive
                    ]}
                    onPress={handleApprove}
                    disabled={primaryActionsDisabled}
                    activeOpacity={isPending ? 0.7 : 1}
                >
                    {loadingButton === 'allow' && isPending ? (
                        <View style={[styles.buttonContent, { width: 40, height: 20, justifyContent: 'center' }]}>
                            <ActivitySpinner size={Platform.OS === 'ios' ? "small" : 14} color={styles.loadingIndicatorAllow.color} />
                        </View>
                    ) : (
                        <View style={styles.buttonContent}>
                            <Text style={[
                                styles.buttonText,
                                isPending && styles.buttonTextAllow,
                                isApprovedViaAllow && styles.buttonTextSelected
                            ]} numberOfLines={1} ellipsizeMode="tail">
                                {t('common.yes')}
                            </Text>
                        </View>
                    )}
                </PermissionDecisionButton>

                {/* Allow All Edits button - only show for edit/write tools */}
                {hasChoice('allow_all_edits') && (
                    <PermissionDecisionButton
                        testID="permission-footer.allow-all-edits"
                        accessibilityRole="button"
                        accessibilityState={{
                            disabled: primaryActionsDisabled,
                            selected: isApprovedViaAllEdits,
                            busy: loadingAllEdits,
                        }}
                        style={[
                            styles.button,
                            alignedButtonStyle,
                            isPending && styles.buttonAllowAll,
                            isApprovedViaAllEdits && styles.buttonSelected,
                            (isDenied || isApprovedViaAllow || isApprovedForSession) && styles.buttonInactive
                        ]}
                        onPress={handleApproveAllEdits}
                        disabled={primaryActionsDisabled}
                        activeOpacity={isPending ? 0.7 : 1}
                    >
                        {loadingAllEdits && isPending ? (
                            <View style={[styles.buttonContent, { width: 40, height: 20, justifyContent: 'center' }]}>
                                <ActivitySpinner size={Platform.OS === 'ios' ? "small" : 14} color={styles.loadingIndicatorAllowAll.color} />
                            </View>
                        ) : (
                            <View style={styles.buttonContent}>
                                <Text style={[
                                    styles.buttonText,
                                    isPending && styles.buttonTextAllowAll,
                                    isApprovedViaAllEdits && styles.buttonTextSelected
                                ]} numberOfLines={1} ellipsizeMode="tail">
                                    {t(copy.yesAllowAllEditsKey)}
                                </Text>
                            </View>
                        )}
                    </PermissionDecisionButton>
                )}

                {/* Allow for session button - only show for non-edit, non-exit-plan tools */}
                {hasChoice('always_allow') && (
                    <PermissionDecisionButton
                        testID="permission-footer.allow-for-session"
                        accessibilityRole="button"
                        accessibilityState={{
                            disabled: ruleActionsDisabled,
                            selected: isShellTool ? isApprovedForSessionToolWide : isApprovedForSession,
                            busy: loadingForSession,
                        }}
                        style={[
                            styles.button,
                            alignedButtonStyle,
                            isPending && styles.buttonForSession,
                            ((isShellTool ? isApprovedForSessionToolWide : isApprovedForSession) && styles.buttonSelected),
                            (isDenied || isApprovedViaAllow || isApprovedViaAllEdits) && styles.buttonInactive
                        ]}
                        onPress={handleApproveForSession}
                        disabled={ruleActionsDisabled}
                        activeOpacity={isPending ? 0.7 : 1}
                    >
                        {loadingForSession && isPending ? (
                            <View style={[styles.buttonContent, { width: 40, height: 20, justifyContent: 'center' }]}>
                                <ActivitySpinner size={Platform.OS === 'ios' ? "small" : 14} color={styles.loadingIndicatorAllowRule.color} />
                            </View>
                        ) : (
                            <View style={styles.buttonContent}>
                                <Text style={[
                                    styles.buttonText,
                                    isPending && styles.buttonTextAllowRule,
                                    (isShellTool ? isApprovedForSessionToolWide : isApprovedForSession) && styles.buttonTextSelected
                                ]} numberOfLines={1} ellipsizeMode="tail">
                                    {t(copy.yesForToolKey)}
                                </Text>
                            </View>
                        )}
                    </PermissionDecisionButton>
                )}

                {alwaysAllowNode}

                {/* Allow subcommand for session (shell tools only) */}
                {hasChoice('allow_subcommand') && (
                    <PermissionDecisionButton
                        accessibilityRole="button"
                        accessibilityState={{
                            disabled: ruleActionsDisabled,
                            selected: isApprovedForSessionSubcommand && !isApprovedForSessionCommandName,
                            busy: loadingForSessionPrefix,
                        }}
                        style={[
                            styles.button,
                            alignedButtonStyle,
                            isPending && styles.buttonForSession,
                            (isApprovedForSessionSubcommand && !isApprovedForSessionCommandName) && styles.buttonSelected,
                            (isDenied || isApprovedViaAllow || isApprovedViaAllEdits || isApprovedForSessionToolWide || isApprovedForSessionExact) && styles.buttonInactive
                        ]}
                        onPress={handleApproveForSessionSubcommand}
                        disabled={ruleActionsDisabled}
                        activeOpacity={isPending ? 0.7 : 1}
                    >
                        {loadingForSessionPrefix && isPending ? (
                            <View style={[styles.buttonContent, { width: 40, height: 20, justifyContent: 'center' }]}>
                                <ActivitySpinner size={Platform.OS === 'ios' ? "small" : 14} color={styles.loadingIndicatorAllowRule.color} />
                            </View>
                        ) : (
                            <View style={styles.buttonContent}>
                                <Text style={[
                                    styles.buttonText,
                                    isPending && styles.buttonTextAllowRule,
                                    (isApprovedForSessionSubcommand && !isApprovedForSessionCommandName) && styles.buttonTextSelected
                                ]} numberOfLines={1} ellipsizeMode="tail">
                                    {(() => {
                                        const parts = String(commandForShell).trim().split(/\s+/).filter(Boolean);
                                        const cmd = parts[0] ?? '';
                                        const sub = parts[1] ?? '';
                                        return `${t('claude.permissions.yesForSubcommand')}${cmd && sub ? ` (${cmd} ${sub})` : ''}`;
                                    })()}
                                </Text>
                            </View>
                        )}
                    </PermissionDecisionButton>
                )}

                {/* Allow command name for session (shell tools only) */}
                {hasChoice('allow_command') && (
                    <PermissionDecisionButton
                        accessibilityRole="button"
                        accessibilityState={{
                            disabled: ruleActionsDisabled,
                            selected: isApprovedForSessionCommandName,
                            busy: loadingForSessionCommandName,
                        }}
                        style={[
                            styles.button,
                            alignedButtonStyle,
                            isPending && styles.buttonForSession,
                            isApprovedForSessionCommandName && styles.buttonSelected,
                            (isDenied || isApprovedViaAllow || isApprovedViaAllEdits || isApprovedForSessionToolWide || isApprovedForSessionExact || isApprovedForSessionSubcommand) && styles.buttonInactive
                        ]}
                        onPress={handleApproveForSessionCommandName}
                        disabled={ruleActionsDisabled}
                        activeOpacity={isPending ? 0.7 : 1}
                    >
                        {loadingForSessionCommandName && isPending ? (
                            <View style={[styles.buttonContent, { width: 40, height: 20, justifyContent: 'center' }]}>
                                <ActivitySpinner size={Platform.OS === 'ios' ? "small" : 14} color={styles.loadingIndicatorAllowRule.color} />
                            </View>
                        ) : (
                            <View style={styles.buttonContent}>
                                <Text style={[
                                    styles.buttonText,
                                    isPending && styles.buttonTextAllowRule,
                                    isApprovedForSessionCommandName && styles.buttonTextSelected
                                ]} numberOfLines={1} ellipsizeMode="tail">
                                    {t('claude.permissions.yesForCommandName')}{typeof commandForShell === 'string' ? ` (${commandForShell.trim().split(/\s+/).filter(Boolean)[0] ?? ''})` : ''}
                                </Text>
                            </View>
                        )}
                    </PermissionDecisionButton>
                )}

                <PermissionDecisionButton
                    testID="permission-footer.deny"
                    accessibilityRole="button"
                    accessibilityState={{
                        disabled: primaryActionsDisabled,
                        selected: isDeniedViaNo,
                        busy: loadingButton === 'deny',
                    }}
                    style={[
                        styles.button,
                        alignedButtonStyle,
                        isPending && styles.buttonDeny,
                        isDeniedViaNo && styles.buttonSelected,
                        (isApproved || isStopped) && styles.buttonInactive,
                    ]}
                    onPress={handleDeny}
                    disabled={primaryActionsDisabled}
                    activeOpacity={isPending ? 0.7 : 1}
                >
                    {loadingButton === 'deny' && isPending ? (
                        <View style={[styles.buttonContent, { width: 40, height: 20, justifyContent: 'center' }]}>
                            <ActivitySpinner size={Platform.OS === 'ios' ? "small" : 14} color={styles.loadingIndicatorDeny.color} />
                        </View>
                    ) : (
                        <View style={styles.buttonContent}>
                            <Text
                                style={[
                                    styles.buttonText,
                                    isPending && styles.buttonTextDeny,
                                    isDeniedViaNo && styles.buttonTextSelected,
                                ]}
                                numberOfLines={1}
                                ellipsizeMode="tail"
                            >
                                {denyLabel}
                            </Text>
                        </View>
                    )}
                </PermissionDecisionButton>

                <PermissionDecisionButton
                    testID="permission-footer.stop"
                    accessibilityRole="button"
                    accessibilityState={{
                        disabled: primaryActionsDisabled,
                        selected: isStopped,
                        busy: loadingButton === 'abort',
                    }}
                    style={[
                        styles.button,
                        alignedButtonStyle,
                        isPending && styles.buttonDeny,
                        isStopped && styles.buttonSelected,
                        (isApproved || isDeniedViaNo) && styles.buttonInactive,
                    ]}
                    onPress={handleStop}
                    disabled={primaryActionsDisabled}
                    activeOpacity={isPending ? 0.7 : 1}
                >
                    {loadingButton === 'abort' && isPending ? (
                        <View style={[styles.buttonContent, { width: 40, height: 20, justifyContent: 'center' }]}>
                            <ActivitySpinner size={Platform.OS === 'ios' ? "small" : 14} color={styles.loadingIndicatorDeny.color} />
                        </View>
                    ) : (
                        <View style={styles.buttonContent}>
                            <Text
                                style={[
                                    styles.buttonText,
                                    isPending && styles.buttonTextDeny,
                                    isStopped && styles.buttonTextSelected,
                                ]}
                                numberOfLines={1}
                                ellipsizeMode="tail"
                            >
                                {t(copy.stopKey)}
                            </Text>
                        </View>
                    )}
                </PermissionDecisionButton>
            </View>
            {actionStatusNode}
        </View>
    );
});
