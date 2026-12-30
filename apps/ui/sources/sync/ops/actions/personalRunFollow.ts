import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { personalRunFollowOnceKeyV1, type OtherAccountFollowV1, type PersonalRunFollowOnceV1 } from '@happier-dev/protocol/sessions/follow/accountFollow';
import { GetOtherAccountFollowResponseV1Schema, SetOtherAccountFollowResponseV1Schema, type SetOtherAccountFollowRequestV1 } from '@happier-dev/protocol/sessions/follow/api';
import type { OtherFollowSourceRefV1 } from '@happier-dev/protocol/sessions/follow/followSourceRefTransportV1';
import { editFollowPolicyV1 } from '@happier-dev/protocol/sessions/follow/followPolicyEditorV1';
import { resolveFollowDeliveryV1, type FollowPolicyV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowPolicyV1';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { createFrontDoorActionExecute, type FrontDoorActionExecute } from './frontDoorRuntimeActionExecutor';

export type RunWorkNotificationSource = Extract<OtherFollowSourceRefV1, { kind: 'execution_run' | 'workflow_run' }>;
type DetachedRun = Extract<RunWorkNotificationSource, { machineId: string }>;
type FollowContext = Pick<NonNullable<Parameters<FrontDoorActionExecute>[2]>, 'surface' | 'authority' | 'serverId' | 'expectedAccountId' | 'signal'>;
type FollowCaller = ServerAccountScopeLifetime | FollowContext;

const execute = createFrontDoorActionExecute();
const receiver = { kind: 'account' } as const;

export const detachedRunInboxAttentionTypes = ['approval', 'decision'] as const;

function unavailable(errorCode: string): ActionExecuteFailure {
    return { ok: false, errorCode, error: errorCode };
}

function contextFor(caller: FollowCaller, signal?: AbortSignal): FollowContext | null {
    if (!('scope' in caller)) return caller;
    return caller.isCurrent() ? { surface: 'ui', authority: 'present_user',
        serverId: caller.scope.serverId, expectedAccountId: caller.scope.accountId, signal } : null;
}

export async function readPersonalRunFollow(source: RunWorkNotificationSource, caller: FollowCaller, signal?: AbortSignal) {
    const context = contextFor(caller, signal);
    if (!context) return unavailable('action_account_scope_changed');
    const result = await execute('follow.get', { receiver, source }, context);
    if (!result.ok) return result;
    const parsed = GetOtherAccountFollowResponseV1Schema.safeParse(result.result);
    return parsed.success ? { ok: true as const, follow: parsed.data.follow } : unavailable('follow_get_result_invalid');
}

export async function writePersonalRunFollow(source: RunWorkNotificationSource, change: SetOtherAccountFollowRequestV1, caller: FollowCaller) {
    const context = contextFor(caller);
    if (!context) return unavailable('action_account_scope_changed');
    const result = await execute('follow.set', { receiver, source, ...change }, context);
    if (!result.ok) return result;
    const parsed = SetOtherAccountFollowResponseV1Schema.safeParse(result.result);
    return parsed.success ? { ok: true as const, follow: parsed.data.follow } : unavailable('follow_set_result_invalid');
}

export function personalRunFollowSelectsInbox(follow: OtherAccountFollowV1 | null, kind: 'update' | typeof detachedRunInboxAttentionTypes[number]): boolean {
    if (!follow?.following || !follow.persistent) return false;
    return resolveFollowDeliveryV1({ policies: [follow.policy],
        event: kind === 'update' ? { kind: 'update_posted' } : { kind: 'needs_you', type: kind } }).person.inbox;
}

function editDetachedRunAttention(follow: OtherAccountFollowV1 | null, armed: boolean): FollowPolicyV1 {
    const policy: FollowPolicyV1 = follow?.following && follow.persistent ? follow.policy : { preset: 'custom', events: {} };
    return detachedRunInboxAttentionTypes.reduce((value, type) => editFollowPolicyV1(value, {
        kind: 'event', event: { kind: 'needs_you', type }, delivery: armed ? 'interrupt' : 'off',
    }), policy);
}

async function editPersonalRunFollow(
    source: RunWorkNotificationSource,
    caller: FollowCaller,
    edit: (current: OtherAccountFollowV1 | null) => SetOtherAccountFollowRequestV1,
) {
    const current = await readPersonalRunFollow(source, caller);
    if (!current.ok) return current;
    return writePersonalRunFollow(source, edit(current.follow), caller);
}

function editOnce(follow: OtherAccountFollowV1 | null, intent: PersonalRunFollowOnceV1, armed: boolean) {
    const key = personalRunFollowOnceKeyV1(intent);
    const once = (follow?.once ?? []).filter(entry => personalRunFollowOnceKeyV1(entry) !== key);
    if (armed) once.push(intent);
    return once;
}

export function changePersonalRunNotification(
    source: RunWorkNotificationSource,
    intent: PersonalRunFollowOnceV1,
    armed: boolean,
    caller: FollowCaller,
) {
    return editPersonalRunFollow(source, caller, current => source.kind === 'execution_run' && 'machineId' in source && intent.kind === 'first_needs_you'
        ? { ...(armed || current?.persistent ? { policy: editDetachedRunAttention(current, armed) } : {}),
            once: editOnce(current, intent, false) }
        : { once: editOnce(current, intent, armed) });
}

export function armDetachedRunNotifications(source: DetachedRun, caller: ServerAccountScopeLifetime) {
    return writePersonalRunFollow(source, {
        policy: editDetachedRunAttention(null, true),
        once: [{ kind: 'run_settled' }],
    }, caller);
}
