import { AppShellActionInputSchemas } from '@happier-dev/protocol/actions/appShellActionFamily';
import { SIDE_CHAT_ACTION_IDS, type SideChatActionId } from '@happier-dev/protocol/actions/sideChatActionIds';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import { randomUUID } from '@/platform/randomUUID';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import type { SessionAddress } from '@/sync/domains/session/sessionAddress';

import { readSideChatBodyTakenOver } from '@/components/sessions/presentation/sessionComposerPresentationTargets';

import { isSideChatBodyVisible, type SideChat, type SideChatOpenResult, type SideChatPresentation } from './sideChatPresentation';

type MountedSideChatOwner = Readonly<{
    lifetime: ServerAccountScopeLifetime;
    presentation: SideChatPresentation;
    isWindowPresented: (chat: SideChat) => boolean;
    open: (target: SessionAddress, recordRef?: undefined, isCurrent?: () => boolean) => Promise<SideChatOpenResult>;
    openDraft?: (options: Readonly<{ draftId: string; prompt?: string }>) => boolean;
    close: (sessionId: string) => void;
}>;

// Each renderer holds the mounted shell's port. The presentation remains the
// sole owner of its windows, focus order and device state.
let mounted: MountedSideChatOwner | undefined;

export function registerSideChatActionOwner(owner: MountedSideChatOwner): () => void {
    mounted = owner;
    return () => { if (mounted === owner) mounted = undefined; };
}

export function invokeSideChatAction(actionId: SideChatActionId, input: unknown, context: ActionExecutorContext) {
    context.signal?.throwIfAborted();
    const owner = mounted;
    const accountId = context.runtimeAccountId ?? context.expectedAccountId;
    if (!owner || !context.serverId || accountId !== owner.lifetime.scope.accountId
        || !areServerProfileIdentifiersEquivalent(context.serverId, owner.lifetime.scope.serverId)
        || !owner.lifetime.isCurrent()) return { status: 'unavailable' as const };

    if (actionId === SIDE_CHAT_ACTION_IDS.list) {
        const chats = owner.presentation.read();
        return { status: 'ready' as const, chats: chats.map((chat, index) => ({
            target: chat.address, collapsed: chat.collapsed,
            bodyVisible: owner.isWindowPresented(chat) && isSideChatBodyVisible(chat, readSideChatBodyTakenOver(chat.address)), focused: index === chats.length - 1,
        })) };
    }

    if (actionId === SIDE_CHAT_ACTION_IDS.open) {
        const parsed = AppShellActionInputSchemas[SIDE_CHAT_ACTION_IDS.open].parse(input);
        if ('fresh' in parsed) {
            if (!owner.openDraft) return { status: 'unavailable' as const, reason: 'side_chat_draft_unavailable' };
            return owner.openDraft({
                draftId: randomUUID(),
                ...(parsed.prompt !== undefined ? { prompt: parsed.prompt } : {}),
            })
                ? { status: 'applied' as const }
                : { status: 'unavailable' as const, reason: 'side_chat_scope_retired' };
        }
        if (!areServerProfileIdentifiersEquivalent(parsed.target.serverId, owner.lifetime.scope.serverId)) {
            return { status: 'unavailable' as const };
        }
        return owner.open(parsed.target, undefined, () => !context.signal?.aborted);
    }

    const { target } = AppShellActionInputSchemas[actionId].parse(input);
    if (!areServerProfileIdentifiersEquivalent(target.serverId, owner.lifetime.scope.serverId)) {
        return { status: 'unavailable' as const };
    }

    const chat = owner.presentation.read().find(row => row.address.sessionId === target.sessionId);
    if (!chat) return { status: 'unavailable' as const };
    if (actionId === SIDE_CHAT_ACTION_IDS.switch) {
        return owner.open(chat.address, undefined, () => !context.signal?.aborted)
            .then(result => result.status === 'applied' ? { status: 'applied' as const } : { status: 'unavailable' as const });
    }
    if (actionId === SIDE_CHAT_ACTION_IDS.close) owner.close(chat.address.sessionId);
    else owner.presentation.focus(chat.address.sessionId);
    return { status: 'applied' as const };
}
