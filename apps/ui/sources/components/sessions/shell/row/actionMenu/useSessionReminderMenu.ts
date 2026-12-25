import * as React from 'react';

import type { SessionActionTarget } from '@/components/sessions/actions/sessionActionTypes';
import { executeSessionTriage, readSessionTriageAgentStateVersion, type SessionTriageIntent } from '@/components/sessions/actions/sessionTriage';
import { useSetting } from '@/sync/domains/state/storage';
import { presentActionExecutionResult } from '@/sync/ops/actions/alertActionExecutionFailure';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { useApplySessionReminderPresetIntent } from '@/sync/store/settingsWriters';

import { handleSessionReminderMenuSelection } from './handleSessionReminderMenuSelection';

const execute = createFrontDoorActionExecute();

/** Settle or remind for one Session, as the person using a menu. */
export async function runSessionMenuTriage(intent: SessionTriageIntent, target: SessionActionTarget, signal?: AbortSignal,
    agentStateVersion = readSessionTriageAgentStateVersion(target)) {
    const [outcome] = await executeSessionTriage({
        ...intent,
        targets: [{ sessionId: target.sessionId, serverId: target.serverId, agentStateVersion, actionTarget: target }],
        execute: (actionId, input, triageTarget) => execute(actionId, input, {
            surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
            defaultSessionId: triageTarget.sessionId, serverId: triageTarget.serverId ?? undefined, signal,
        }),
    });
    return outcome!.result;
}

async function submitReminder(remindAt: number | null, target: SessionActionTarget, signal?: AbortSignal, agentStateVersion?: number) {
    const result = await runSessionMenuTriage({ verb: 'snooze', remindAt }, target, signal, agentStateVersion);
    if (result.ok && !signal?.aborted) presentActionExecutionResult(result);
    return result;
}

/** What a Session's "Remind me" submenu needs, for its row's menu and its own: the saved times, and the choice. */
export function useSessionReminderMenu() {
    const presets = useSetting('sessionReminderPresetsV1');
    const applyPresetIntent = useApplySessionReminderPresetIntent();
    const select = React.useCallback(async (itemId: string, target: SessionActionTarget) => {
        // Read before the date form opens: Agent work that arrives while it is open refuses the reminder.
        const agentStateVersion = readSessionTriageAgentStateVersion(target);
        await handleSessionReminderMenuSelection({
            itemId,
            canSchedule: target.reminderAction.canSchedule,
            canClear: target.reminderAction.canClear,
            presets: presets ?? [],
            applyPresetIntent,
            schedule: (remindAt, signal) => submitReminder(remindAt, target, signal, agentStateVersion),
            clear: () => submitReminder(null, target),
        });
    }, [applyPresetIntent, presets]);
    return { presets, select };
}
