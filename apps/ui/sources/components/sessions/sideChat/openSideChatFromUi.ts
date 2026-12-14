import { AppShellActionOutputSchemas } from '@happier-dev/protocol/actions/appShellActionFamily';
import { SIDE_CHAT_ACTION_IDS } from '@happier-dev/protocol/actions/sideChatActionIds';
import type { CurrentUiContextRecordRef } from '@/components/appShell/currentUiContext/currentUiContextModel';
import type { FrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import type { SideChatTarget } from './SideChatProvider';
import type { SideChatOpenResult } from './sideChatPresentation';

/** Person-facing opens use the same Action admission as launcher drops. The host owns the effect. */
export async function openSideChatFromUi(
    execute: FrontDoorActionExecute,
    target: SideChatTarget,
    context?: Parameters<FrontDoorActionExecute>[2],
    record?: CurrentUiContextRecordRef,
): Promise<SideChatOpenResult> {
    const result = await execute(SIDE_CHAT_ACTION_IDS.open, { target, ...(record ? { record } : {}) }, {
        ...context, surface: 'ui', serverId: target.serverId,
    });
    if (!result.ok) return { status: 'unavailable', reason: result.errorCode ?? 'action_failed' };
    const opened = AppShellActionOutputSchemas[SIDE_CHAT_ACTION_IDS.open].safeParse(result.result);
    if (!opened.success) return { status: 'unavailable', reason: 'side_chat_unavailable' };
    return opened.data.status === 'applied' ? opened.data : { status: 'unavailable', reason: opened.data.reason ?? 'side_chat_unavailable' };
}
