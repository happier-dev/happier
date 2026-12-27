import { EXECUTION_RUN_GET_ACTION_ID_V1, SESSION_STATUS_GET_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { VoiceAfterCallNotification } from '@happier-dev/protocol/actions/voiceConversationActionFamily';
import { readAccountAttentionDeliveryPolicy } from '@happier-dev/protocol/account/settings/attentionPolicyIngress';
import { deriveAccountRemoteAlertPolicyV1, resolveRemoteAlertPolicyDecision } from '@happier-dev/protocol/account/settings/accountRemoteAlertPolicy';
import { ExecutionRunGetResponseSchema } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { isExecutionRunTerminalStatus } from '@happier-dev/protocol/execution/runs/waitForTerminal';
import { hasTerminalPrimaryTurnStatusV1 } from '@happier-dev/protocol/sessions/awareness/runtime';
import { SessionStatusActionResultV1Schema } from '@happier-dev/protocol/sessions/control/contract';
import { personalRunFollowOnceKeyV1, type PersonalFollowOnceV1, type PersonalRunFollowOnceV1 } from '@happier-dev/protocol/sessions/follow/accountFollow';
import { GetOtherAccountFollowResponseV1Schema, SetOtherAccountFollowResponseV1Schema, SetSessionFollowResponseSchema } from '@happier-dev/protocol/sessions/follow/api';
import { isFollowDeliveryMutedV1 } from '@happier-dev/protocol/sessions/follow/sessionDeliveryMuteV1';

import { readAccountDeliveryMutedScopes } from '@/activity/source/accountDeliveryMutes';
import { fetchPushTokenRegistrationProjection } from '@/sync/api/session/apiPush';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';

type AfterCallFollow = Readonly<{
    scope: ServerAccountScope;
    sessionId: string;
    runId?: string;
    event: 'finished' | 'needs_you';
    signal?: AbortSignal;
}>;

function unavailable(errorCode: string): ActionExecuteFailure {
    return { ok: false, errorCode, error: errorCode };
}

const execute = createFrontDoorActionExecute();

async function readNotificationAvailability({ scope, sessionId, runId, event, signal }: AfterCallFollow): Promise<VoiceAfterCallNotification | null> {
    const source = runId ? { kind: 'execution_run' as const, sessionId, runId } : { kind: 'session' as const, sessionId };
    const muted = await readAccountDeliveryMutedScopes(scope);
    if (!muted) return 'notifications_unavailable';
    if (isFollowDeliveryMutedV1(muted, { source })) return 'notifications_off';

    const home = await captureLazyActionAccountContext(scope.serverId, signal, undefined, scope);
    try {
        const [settings, devices] = await Promise.all([
            home.readSettings(),
            fetchPushTokenRegistrationProjection(home.credentials, home.request),
        ]);
        if (runId) {
            // Run Follow uses the ordinary Expo delivery channel.
            if (!readAccountAttentionDeliveryPolicy(settings).channels.expo_push.enabled) return 'notifications_off';
            return devices.tokens.length ? null : 'no_device';
        }
        const projection = devices.remoteAlerts;
        if (!projection || projection.accountRemoteAlerts.status === 'stale') return 'notifications_unavailable';
        const policy = deriveAccountRemoteAlertPolicyV1(settings);
        if (!policy || projection.accountRemoteAlerts.status === 'disabled') return 'notifications_off';
        const enabledDevices = projection.tokens.filter(token => token.remoteAlerts?.enabled);
        if (enabledDevices.length === 0) return 'no_device';
        const events = event === 'finished' ? ['ready', 'task_failed', 'follow_update'] : ['permission_request', 'user_action_request'];
        const now = new Date();
        return events.some(policyEvent => enabledDevices.some(device => {
            const decision = resolveRemoteAlertPolicyDecision({ accountPolicy: policy, devicePolicy: device.remoteAlerts, event: policyEvent, now });
            // A wish is for a future event. The delivery owner applies quiet hours then.
            return decision && (decision.delivery !== 'suppress' || decision.reason === 'quiet_hours');
        })) ? null : 'notifications_off';
    } catch {
        return 'notifications_unavailable';
    } finally {
        home.dispose();
    }
}

export async function armVoiceAfterCallFollow(input: AfterCallFollow): Promise<{ notification: VoiceAfterCallNotification } | ActionExecuteFailure> {
    const { scope, sessionId, runId, event, signal } = input;
    const context = { surface: 'voice' as const, authority: 'account_automation' as const, signal,
        serverId: scope.serverId, expectedAccountId: scope.accountId };
    let sessionOnce: PersonalFollowOnceV1 = { kind: 'first_needs_you' };
    if (runId) {
        const result = await execute(EXECUTION_RUN_GET_ACTION_ID_V1, { sessionId, runId }, context);
        if (!result.ok) return result;
        const read = ExecutionRunGetResponseSchema.safeParse(result.result);
        if (!read.success) return unavailable('execution_run_get_result_invalid');
        if (isExecutionRunTerminalStatus(read.data.run.status)) return { notification: 'already_finished' };
    } else {
        const result = await execute(SESSION_STATUS_GET_ACTION_ID_V1, { sessionId }, context);
        if (!result.ok) return result;
        const read = SessionStatusActionResultV1Schema.safeParse(result.result);
        if (!read.success) return unavailable('session_status_result_invalid');
        if (!('session' in read.data)) return unavailable(read.data.code);
        const turn = read.data.session;
        if (hasTerminalPrimaryTurnStatusV1(turn.latestTurnStatus)) return { notification: 'already_finished' };
        if (event === 'finished') {
            if (!turn.latestTurnId) return unavailable('turn_unavailable');
            sessionOnce = { kind: 'turn_finished', sourceTurnId: turn.latestTurnId };
        }
    }

    const warning = await readNotificationAvailability(input);
    if (warning) return { notification: warning };
    const receiver = { kind: 'account' as const };
    const source = runId ? { kind: 'execution_run' as const, sessionId, runId } : { kind: 'session' as const, sessionId };
    if (runId) {
        // A Run's wishes are written as one list, so the other one is read and kept. The Home merges a Session's itself.
        const current = await execute('follow.get', { receiver, source }, context);
        if (!current.ok) return current;
        const read = GetOtherAccountFollowResponseV1Schema.safeParse(current.result);
        if (!read.success) return unavailable('follow_get_result_invalid');
        const intent: PersonalRunFollowOnceV1 = { kind: event === 'finished' ? 'run_settled' : 'first_needs_you' };
        const key = personalRunFollowOnceKeyV1(intent);
        const once = [...(read.data.follow?.once ?? []).filter(entry => personalRunFollowOnceKeyV1(entry) !== key), intent];
        const written = await execute('follow.set', { receiver, source, once }, context);
        if (!written.ok) return written;
        if (!SetOtherAccountFollowResponseV1Schema.safeParse(written.result).success) return unavailable('follow_set_result_invalid');
    } else {
        const written = await execute('follow.set', { receiver, source, once: sessionOnce }, context);
        if (!written.ok) return written;
        if (!SetSessionFollowResponseSchema.safeParse(written.result).success) return unavailable('follow_set_result_invalid');
    }
    return { notification: 'armed' };
}
