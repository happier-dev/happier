import * as React from 'react';
import { buildSessionMessageRouteId, type Message, type TranscriptOlderPageLoadResult } from '@happier-dev/session-core/messages';
import { matchesPendingRequestOccurrence, matchesPendingRequestTranscript, pendingRequestOccurrenceFacts } from '@happier-dev/session-core/pending';
import type { ReducerState } from '@happier-dev/session-core/reducer';
import { isSessionActionConfirmationRequest } from '@happier-dev/protocol/sessions/metadata/sessionActionConfirmationsV1';
import type { SessionAddress } from '@/sync/domains/session/sessionAddress';
import type { ChatTranscriptListItem } from '@/components/sessions/transcript/chatListTypes';
import type { TranscriptJumpResult, TranscriptJumpTarget } from '@/components/sessions/transcript/viewport/jump/transcriptJumpTargetTypes';
import type { TranscriptViewportJumpAlignment } from '@/components/sessions/transcript/viewport/transcriptViewportTypes';
import type { ToolCallsGroupExpansionRequest } from '@/components/sessions/transcript/rowHost/useTranscriptToolCallsExpansionState';
import { expandTranscriptToolCallGroupsForMessage } from '@/components/sessions/transcript/rowHost/useTranscriptToolCallsExpansionState';
import { resolvePermissionToolCallLocations } from '@/utils/sessions/permissions/resolvePermissionToolCallLocations';
import { clearPendingNavigationLanding, markPendingNavigationTranscriptReady, usePendingNavigationLanding, wasLastSessionPendingAnswer, type PendingNavigationLanding } from '@/activity/source/pendingNavigationRuntime';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { useSessionTranscriptSource } from '@/components/sessions/transcript/source/SessionTranscriptSourceContext';
import { useUnansweredRequests } from '@/components/sessions/transcript/source/waitingAnswers';
import { selectWaitingPlanRequest } from '@/components/sessions/plans/offeredPlanAnswer';
import { useSessionScreenIsFocused } from '@/components/sessions/shell/useSessionScreenIsFocused';

export type TranscriptPendingNavigationLandingInput = Readonly<{
    address: SessionAddress | null;
    isLoaded: boolean;
    focused: boolean;
    hasOlder: boolean;
    loadOlder: (() => Promise<TranscriptOlderPageLoadResult>) | null;
    messagesById: Readonly<Record<string, Message>>;
    reducerState?: ReducerState | null;
    items: readonly ChatTranscriptListItem[];
    setToolCallsGroupExpanded(request: ToolCallsGroupExpansionRequest): void;
    waitForVisualUpdate(): Promise<void>;
    jumpToTarget(target: TranscriptJumpTarget, options: Readonly<{ signal: AbortSignal; preferTargetWindow: boolean; align: TranscriptViewportJumpAlignment }>): Promise<TranscriptJumpResult>;
}>;

type TranscriptPendingNavigationLandingProps = Omit<TranscriptPendingNavigationLandingInput, 'reducerState' | 'messagesById' | 'focused'> & Readonly<{
    messagesById?: TranscriptPendingNavigationLandingInput['messagesById'];
    olderWaitingPlan?: TranscriptPermissionReveal | null;
}>;

/** Lands only on the focused Session screen; it reads that focus here, so its list does not render for it. */
export function TranscriptPendingNavigationLanding(input: TranscriptPendingNavigationLandingProps): React.ReactElement | null {
    const landing = usePendingNavigationLanding(input.address);
    const focused = useSessionScreenIsFocused();
    if (!focused || (!needsTranscriptLanding(landing) && !input.olderWaitingPlan)) return null;
    return React.createElement(ActiveTranscriptPendingNavigationLanding, { input: { ...input, focused }, landing });
}

type TranscriptPermissionReveal = Pick<PendingNavigationLanding, 'address' | 'occurrence' | 'requestSource' | 'matchTranscript'>;

export function useWaitingTranscriptPlan(address: SessionAddress | null, canApprovePermissions: boolean) {
    const source = useSessionTranscriptSource();
    const requests = useUnansweredRequests(source, source.usePendingRequests().permissionRequests);
    const request = canApprovePermissions ? selectWaitingPlanRequest(requests) : null;
    const serverId = address?.serverId;
    const sessionId = address?.sessionId;
    return React.useMemo((): TranscriptPermissionReveal | null => {
        if (!request || !serverId || !sessionId) return null;
        const sessionAddress = { serverId, sessionId };
        const occurrence = pendingRequestOccurrenceFacts(request);
        if (occurrence.turnId && wasLastSessionPendingAnswer(sessionAddress, request.id, occurrence.turnId, occurrence.requestCreatedAt ?? undefined)) return null;
        return { address: sessionAddress, occurrence: { ...sessionAddress, requestId: request.id, ...occurrence }, requestSource: request.source };
    }, [request, serverId, sessionId]);
}

export function resolveWaitingTranscriptPlanMessage(
    plan: TranscriptPermissionReveal,
    messagesById: Readonly<Record<string, Message>>,
): string | null {
    const location = resolveLocation({ messagesById }, plan, true);
    return location?.kind === 'top' ? location.messageId : null;
}

function ActiveTranscriptPendingNavigationLanding(props: Readonly<{
    input: TranscriptPendingNavigationLandingProps & Readonly<{ focused: boolean }>;
    landing: PendingNavigationLanding | null;
}>): null {
    const source = useSessionTranscriptSource();
    const reducerState = source.useReducerState();
    // Ordinary list hosts omit message detail to keep subscriptions row-local.
    // Only an active landing reads it; fork hosts retain their composed corpus.
    const messagesById = source.useMessagesById();
    const explicit = needsTranscriptLanding(props.landing) ? props.landing : null;
    const completedEntry = React.useRef<TranscriptPermissionReveal | null>(null);
    const entry = props.input.olderWaitingPlan ?? null;
    React.useLayoutEffect(() => {
        if (explicit && entry) completedEntry.current = entry;
    }, [entry, explicit]);
    useTranscriptPermissionReveal({ ...props.input, messagesById: props.input.messagesById ?? messagesById, reducerState },
        explicit, entry !== completedEntry.current ? entry : null, () => { completedEntry.current = entry; });
    return null;
}

type TranscriptMessages = Pick<TranscriptPendingNavigationLandingInput, 'messagesById' | 'reducerState'>;

function resolveRouteId(input: TranscriptMessages, messageId: string, message: Message | null | undefined) {
    return buildSessionMessageRouteId({ messageId, messagesById: message ? { [messageId]: message } : input.messagesById,
        reducerState: input.reducerState });
}

function needsTranscriptLanding(landing: PendingNavigationLanding | null): landing is PendingNavigationLanding {
    return landing !== null && landing.focusTarget === 'prompt'
        && (landing.state === 'pending' || landing.matchTranscript === 'exact');
}

function resolveLocation(input: TranscriptMessages, landing: TranscriptPermissionReveal, rawMessageId = false) {
    const { occurrence } = landing;
    return resolvePermissionToolCallLocations({ permissionIds: [occurrence.requestId],
        messageIdsOldestFirst: Object.keys(input.messagesById), messagesById: input.messagesById,
        resolveRouteMessageId: rawMessageId ? undefined : (id, message) => resolveRouteId(input, id, message),
        acceptToolCall: message => {
            const permission = message.tool.permission;
            const turnId = permission?.turnId ?? message.meta?.runtimeTurnId ?? undefined;
            return landing.matchTranscript === 'exact'
                ? matchesPendingRequestOccurrence(occurrence, {
                    ...landing.address, requestId: occurrence.requestId, turnId,
                    requestCreatedAt: permission?.requestCreatedAt,
                })
                : matchesPendingRequestTranscript(occurrence, { turnId, createdAt: message.createdAt });
        },
    }).get(occurrence.requestId);
}

/** Reveal only after the Session has hydrated; the prompt owns focus while it loads. */
export function useTranscriptPendingNavigationLanding(input: TranscriptPendingNavigationLandingInput): void {
    const landing = usePendingNavigationLanding(input.address);
    useTranscriptPermissionReveal(input, needsTranscriptLanding(landing) ? landing : null, null);
}

function useTranscriptPermissionReveal(input: TranscriptPendingNavigationLandingInput,
    landing: PendingNavigationLanding | null, entry: TranscriptPermissionReveal | null, onEntryFinished?: () => void): void {
    const request = landing ?? entry;
    const location = React.useMemo(() => request && !isSessionActionConfirmationRequest({ source: request.requestSource })
        ? resolveLocation(input, request) : null, [input.messagesById, input.reducerState, request]);
    const routeMessageId = location?.kind === 'nested' ? location.parentMessageId : location?.messageId;
    const frame = React.useRef({ input, onEntryFinished });
    frame.current = { input, onEntryFinished };
    React.useEffect(() => {
        if (!input.focused || !input.isLoaded || !request || isSessionActionConfirmationRequest({ source: request.requestSource })) return;
        const controller = new AbortController();
        const reveal = async () => {
            let current = frame.current.input;
            let targetId = routeMessageId;
            let hasOlder = current.hasOlder;
            while (!targetId && hasOlder && current.loadOlder) {
                const page = await current.loadOlder();
                if (controller.signal.aborted || (page.status !== 'loaded' && page.status !== 'no_more')) return;
                await frame.current.input.waitForVisualUpdate();
                if (controller.signal.aborted) return;
                current = frame.current.input;
                const found = resolveLocation(current, request);
                targetId = found?.kind === 'nested' ? found.parentMessageId : found?.messageId;
                hasOlder = page.hasMore;
            }
            if (!targetId) {
                if (landing?.matchTranscript === 'exact' && landing.state === 'settled') clearPendingNavigationLanding(landing);
                if (!landing) frame.current.onEntryFinished?.();
                return;
            }
            const message = Object.values(current.messagesById).find(candidate => resolveRouteId(current, candidate.id, candidate) === targetId);
            if (!message) return;
            expandTranscriptToolCallGroupsForMessage(message.id, current.items, current.setToolCallsGroupExpanded);
            await current.waitForVisualUpdate();
            if (controller.signal.aborted) return;
            const result = await frame.current.input.jumpToTarget({ kind: 'route-message-id', routeMessageId: targetId,
                seqHint: message.seq ?? null }, { signal: controller.signal, preferTargetWindow: true,
                // Centred with what surrounds it; a row taller than its room starts at its own first line.
                align: { kind: 'reveal', clearancePx: 0, focusTestId: `transcript-message-${message.id}` } });
            if (controller.signal.aborted || (result.status !== 'scrolled' && result.status !== 'window-rendered')) return;
            if (landing) markPendingNavigationTranscriptReady(landing);
            else frame.current.onEntryFinished?.();
        };
        fireAndForget(reveal(), { tag: 'Next.pendingRequestReveal' });
        return () => controller.abort();
    }, [input.focused, input.isLoaded, landing, request, routeMessageId]);
}
