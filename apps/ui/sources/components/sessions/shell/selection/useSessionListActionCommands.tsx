import * as React from 'react';
import { useSessionListRowRenderablesForItems } from '@/sync/domains/state/storage';
import { createSessionActionTarget } from '@/components/sessions/actions/sessionActionContext';
import { registerFocusedSessionActionTargets } from '@/components/sessions/actions/focusedSessionActionTargets';
import type { SessionActionTarget } from '@/components/sessions/actions/sessionActionTypes';
import { executeSessionTriage, readSessionTriageAgentStateVersion, type SessionTriageVerb, type SessionTriageResult } from '@/components/sessions/actions/sessionTriage';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { presentActionExecutionResult } from '@/sync/ops/actions/alertActionExecutionFailure';
import { presentActionExecutionFailure } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { alertActionFailure, readSafeFailureDetails } from '@/utils/errors/alertActionFailure';
import { getSessionName } from '@/utils/sessions/sessionUtils';
import { isActionApprovalDeclinedErrorCode } from '@happier-dev/protocol/actions/actionExecutionResult';
import { useKeyboardShortcutHandlers } from '@/keyboard/KeyboardShortcutProvider';
import { buildServerScopedSessionKey, type VisibleSessionNavigationEntry } from '@/sync/domains/session/navigation/sessionNavigationOrder';
import type { SessionListIndexItem } from '@/sync/domains/sessionList/sessionListIndex';
import type { SessionListSelectionSnapshot } from './sessionListSelectionTypes';
import { resolveSessionListActionEntries } from './sessionListActionTargets';
import { resolveSessionListRowStoreScopeKey } from '../row/sessionListVisibleRowStoreScopes';
import { openSideChatFromUi, presentSideChatOpenResult, resolveRowSideChatAddress } from '@/components/sessions/sideChat/openSideChatFromUi';
import { useSideChat } from '@/components/sessions/sideChat/SideChatProvider';
import { showLaterChoices } from '@/components/reminders/laterMenu/showLaterChoices';
import { storage } from '@/sync/domains/state/storageStore';
import { resolveSessionReminderPresentation } from '@/sync/domains/session/organization/attentionStanding';
import { buildSessionOrganizationSessionKey } from '@/sync/domains/session/organization/keys';
import { SessionListActionCommands } from './SessionListActionCommands';

const EMPTY_TARGETS: readonly SessionActionTarget[] = Object.freeze([]);
const execute = createFrontDoorActionExecute();

function presentTriageResult({ target, result }: SessionTriageResult): void {
    if (result.ok) presentActionExecutionResult(result);
    else if (!isActionApprovalDeclinedErrorCode(result.errorCode)) alertActionFailure({
        title: target.actionTarget ? getSessionName(target.actionTarget.session, target.serverId) : target.sessionId,
        reason: presentActionExecutionFailure(result).reason, code: result.errorCode,
        requestId: result.requestId, failureCause: result.failureCause,
        context: { ...readSafeFailureDetails(result.details), targetHome: target.serverId ?? null,
            ...(result.effectAttempted === undefined ? {} : { effectAttempted: result.effectAttempted }) },
    });
}

export function useSessionListActionCommands(params: Readonly<{
    focused: boolean;
    entries: readonly VisibleSessionNavigationEntry[];
    visibleEntries?: readonly VisibleSessionNavigationEntry[];
    items: readonly SessionListIndexItem[];
    selection: SessionListSelectionSnapshot;
    currentKey: string | null;
    currentUserId: string | null;
    pinnedKeys: ReadonlySet<string>;
    hideInactiveSessions: boolean;
    navigate(target: VisibleSessionNavigationEntry): void;
}>): React.ReactNode {
    const [palette, setPalette] = React.useState<{ presented: boolean; modalId?: string | null }>({ presented: false });
    const setCommandPalettePresented = React.useCallback((presented: boolean, modalId?: string | null) => {
        setPalette(current => current.presented === presented && current.modalId === modalId ? current : { presented, modalId });
    }, []);
    const entries = React.useMemo(() => resolveSessionListActionEntries({ entries: params.entries,
        selectedKeys: params.selection.selectedKeys, currentKey: params.currentKey }),
    [params.entries, params.selection.selectedKeys, params.currentKey]);
    const itemsByKey = React.useMemo(() => new Map(params.items.flatMap(item => item.type === 'session'
        ? [[buildServerScopedSessionKey(item.sessionId, item.serverId, item.keyParts), item] as const] : [])), [params.items]);
    const targetedItems = React.useMemo(() => params.focused ? entries.flatMap(entry => {
        const item = itemsByKey.get(entry.sessionKey);
        return item ? [item] : [];
    }) : [], [params.focused, entries, itemsByKey]);
    const highlighted = React.useMemo(() => (params.visibleEntries ?? params.entries).find(entry =>
        entry.occurrenceKey === params.currentKey || entry.sessionKey === params.currentKey),
    [params.visibleEntries, params.entries, params.currentKey]);
    const highlightedItem = params.focused && highlighted ? itemsByKey.get(highlighted.sessionKey) : undefined;
    const targetItemsWithHighlight = React.useMemo(() => highlightedItem && !targetedItems.includes(highlightedItem)
        ? [...targetedItems, highlightedItem] : targetedItems, [highlightedItem, targetedItems]);
    const rows = useSessionListRowRenderablesForItems(targetItemsWithHighlight);
    const targets = React.useMemo(() => targetedItems.flatMap(item => {
        const session = rows.get(resolveSessionListRowStoreScopeKey(item));
        return session ? [createSessionActionTarget({ session, serverId: item.serverId,
            currentUserId: params.currentUserId, isPinned: params.pinnedKeys.has(buildServerScopedSessionKey(item.sessionId, item.serverId)) })] : [];
    }), [targetedItems, rows, params.currentUserId, params.pinnedKeys]);
    const highlightedSession = highlightedItem && rows.get(resolveSessionListRowStoreScopeKey(highlightedItem));
    const highlightedTarget = React.useMemo(() => highlighted && highlightedSession ? {
        session: highlightedSession, serverId: highlighted.serverId ?? null, sessionId: highlighted.sessionId,
    } : undefined, [highlighted, highlightedSession]);
    const lastSelection = React.useRef({ targets: EMPTY_TARGETS, highlighted, highlightedTarget });
    React.useLayoutEffect(() => {
        if (params.focused) lastSelection.current = { targets, highlighted, highlightedTarget };
    }, [params.focused, targets, highlighted, highlightedTarget]);
    const activeTargets = params.focused ? targets : palette.presented ? lastSelection.current.targets : EMPTY_TARGETS;
    const openEntry = params.focused ? highlighted : lastSelection.current.highlighted;
    const sideChatTarget = params.focused ? highlightedTarget : lastSelection.current.highlightedTarget;

    const triage = React.useCallback(async (verb: SessionTriageVerb) => {
        const targets = activeTargets.map(target => ({
            sessionId: target.sessionId, serverId: target.serverId,
            actionTarget: target,
            agentStateVersion: readSessionTriageAgentStateVersion(target),
        }));
        if (verb === 'snooze') {
            const standings = storage.getState().sessionOrganizationAttentionStandingsBySessionKey;
            const nowMs = Date.now();
            const reminders = targets.map(target => resolveSessionReminderPresentation(
                standings?.[buildSessionOrganizationSessionKey(target.serverId ?? '', target.sessionId)], nowMs));
            const first = reminders[0] ?? null;
            const current = reminders.every(reminder => reminder?.remindAt === first?.remindAt) ? first : null;
            const schedulable = targets.filter(target => target.actionTarget.reminderAction.canSchedule);
            const clearable = targets.filter((target, index) => reminders[index] && target.actionTarget.reminderAction.canClear);
            const write = async (remindAt: number | null, signal?: AbortSignal) => {
                const results = await executeSessionTriage({ verb, remindAt, targets: remindAt === null ? clearable : schedulable,
                    execute: (actionId, input, target) => execute(actionId, input, {
                        surface: 'ui', defaultSessionId: target.sessionId, serverId: target.serverId ?? undefined, signal,
                    }),
                });
                const first = results[0]?.result;
                if (signal?.aborted) return {
                    ok: false as const, errorCode: 'action_account_scope_changed', error: 'action_account_scope_changed',
                };
                const accepted = results.some(({ result }) => result.ok);
                for (const result of accepted ? results : results.slice(1)) presentTriageResult(result);
                if (!accepted && first) return first;
                return { ok: true as const, result: null };
            };
            await showLaterChoices({ wording: 'remind', current, canSchedule: schedulable.length > 0,
                canClear: clearable.length > 0, bind: () => ({ schedule: write, clear: signal => write(null, signal) }) });
            return;
        }
        const results = await executeSessionTriage({ verb, targets, execute: (actionId, input, target) => execute(actionId, input, {
            surface: 'ui', defaultSessionId: target.sessionId, serverId: target.serverId ?? undefined,
        }) });
        for (const result of results) presentTriageResult(result);
    }, [activeTargets]);
    const sideChat = useSideChat();
    const sideChatServerId = sideChat?.serverId ?? null;
    const sideChatAddress = React.useMemo(() => resolveRowSideChatAddress(sideChatServerId, sideChatTarget), [sideChatTarget, sideChatServerId]);
    // ⌥↵ opens the highlighted row as one Side Chat, through the same Action admission as its row menu item.
    const openInSideChat = React.useCallback(async () => {
        if (sideChatAddress) presentSideChatOpenResult(await openSideChatFromUi(execute, sideChatAddress));
    }, [sideChatAddress]);
    const keyboardCommands = React.useMemo(() => params.focused || palette.presented ? {
        'sessions.triage.settle': () => triage('settle'),
        'sessions.triage.snooze': () => triage('snooze'),
        'sessions.triage.toggleRead': () => triage('toggleRead'),
        'sessions.triage.archive': () => triage('archive'),
        ...(openEntry ? { 'sessions.triage.open': () => params.navigate(openEntry) } : {}),
        ...(sideChatAddress ? { 'sessions.triage.openInSideChat': () => void openInSideChat() } : {}),
    } : {}, [params.focused, palette.presented, params.navigate, openEntry, triage, sideChatAddress, openInSideChat]);
    useKeyboardShortcutHandlers(keyboardCommands);
    React.useLayoutEffect(() => params.focused || palette.presented
        ? registerFocusedSessionActionTargets({ read: () => activeTargets, setCommandPalettePresented, keyboardCommands }) : undefined,
    [activeTargets, params.focused, palette.presented, setCommandPalettePresented, keyboardCommands]);
    return <SessionListActionCommands targets={activeTargets} commandPalettePresentation={palette}
        setCommandPalettePresented={setCommandPalettePresented} />;
}
