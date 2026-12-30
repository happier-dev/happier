import { AppShellActionInputSchemas, AppShellActionOutputSchemas } from '@happier-dev/protocol/actions/appShellActionFamily';
import { SIDE_CHAT_ACTION_IDS } from '@happier-dev/protocol/actions/sideChatActionIds';
import type { CurrentUiContextRecordRef } from '@/components/appShell/currentUiContext/currentUiContextModel';
import type { FrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import type { SessionActionTarget } from '@/components/sessions/actions/sessionActionTypes';
import { isReadableSessionSelectionCandidate } from '@/components/sessions/selection/sessionSelectionCandidates';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { normalizeSessionAddress, type SessionAddress } from '@/sync/domains/session/sessionAddress';
import type { SideChatTarget } from './SideChatProvider';
import { Modal } from '@/modal';
import { resolveSideChatFailureMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';
import { isSideChatOpenPresented, type SideChatOpenResult } from './sideChatPresentation';

/** The one rule for offering a list row as a Side Chat (its menu item and ⌥↵): this host's Home, and a readable Session. */
export function resolveRowSideChatAddress(
    sideChatServerId: string | null,
    target: Pick<SessionActionTarget, 'serverId' | 'sessionId' | 'session'> | undefined,
): SessionAddress | null {
    const address = target ? normalizeSessionAddress(target.serverId, target.sessionId) : null;
    return address && sideChatServerId !== null && target
        && areServerProfileIdentifiersEquivalent(sideChatServerId, address.serverId)
        && isReadableSessionSelectionCandidate(target.session) ? address : null;
}

type QualifiedSideChatDraft = Extract<
    ReturnType<typeof AppShellActionInputSchemas[typeof SIDE_CHAT_ACTION_IDS.open]['parse']>,
    { fresh: true; serverId: string }
>;

/** Person-facing opens use the same Action admission as launcher drops. The host owns the effect. */
export async function openSideChatFromUi(
    execute: (...args: Parameters<FrontDoorActionExecute>) => ReturnType<FrontDoorActionExecute>,
    target: SideChatTarget | QualifiedSideChatDraft,
    context?: Parameters<FrontDoorActionExecute>[2],
    record?: CurrentUiContextRecordRef,
    options?: Readonly<{ requireSavedRecord: true }>,
): Promise<SideChatOpenResult> {
    const input = 'fresh' in target ? target : { target, ...(record ? { record, ...options } : {}) };
    const result = await execute(SIDE_CHAT_ACTION_IDS.open, input, {
        ...context, surface: 'ui', serverId: target.serverId,
    });
    if (!result.ok) return { status: 'unavailable', reason: result.errorCode ?? 'action_failed' };
    const opened = AppShellActionOutputSchemas[SIDE_CHAT_ACTION_IDS.open].safeParse(result.result);
    if (!opened.success) return { status: 'unavailable', reason: 'side_chat_unavailable' };
    return opened.data.status === 'applied' ? opened.data : { status: 'unavailable', reason: opened.data.reason ?? 'side_chat_unavailable' };
}

/** Every person-facing open (row menu, ⌥↵, Switcher row) reports a refused open the same way. */
export function presentSideChatOpenResult(result: SideChatOpenResult | undefined): boolean {
    if (result && isSideChatOpenPresented(result)) return true;
    Modal.alert(t('common.error'), resolveSideChatFailureMessage(result?.status === 'unavailable' ? result.reason : undefined));
    return false;
}
