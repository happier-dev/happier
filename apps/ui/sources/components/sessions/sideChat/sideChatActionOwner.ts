import { AppShellActionInputSchemas } from '@happier-dev/protocol/actions/appShellActionFamily';
import { buildBrowserCaptureComposerAttachment } from '@happier-dev/protocol/browser/context/composerAttachment';
import { SIDE_CHAT_ACTION_IDS, type SideChatActionId } from '@happier-dev/protocol/actions/sideChatActionIds';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import { randomUUID } from '@/platform/randomUUID';
import { areServerAccountScopesEqual, type ServerAccountScope, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { selectHomeQualifiedSession } from '@/sync/domains/session/selectHomeQualifiedSession';
import type { SessionAddress } from '@/sync/domains/session/sessionAddress';
import type { CurrentUiContextRecordRef } from '@/components/appShell/currentUiContext/currentUiContextModel';
import { loadRecordSessionHistory } from '@/sync/domains/session/listing/recordHistory';
import { storage } from '@/sync/domains/state/storage';
import { hasSessionAgentInputAccess } from '@/sync/engine/sessions/normalizeSessionAccessProjection';
import { seedNewSessionDraftV1 } from '@/components/sessions/new/newSessionDraftSeed';
import { t } from '@/text';

import {
    readMountedComposerPresentationSnapshot,
    readSideChatBodyTakenOver,
    isSessionComposerClosed,
    isMountedComposerAttachmentCompositionLoading,
    subscribeComposerPresentationTarget,
} from '@/components/sessions/presentation/sessionComposerPresentationTargets';

import { isSideChatBodyVisible, isSideChatOpenPresented, type SideChat, type SideChatOpenResult, type SideChatPlacement, type SideChatPresentation } from './sideChatPresentation';

type MountedSideChatOwner = Readonly<{
    lifetime: ServerAccountScopeLifetime;
    presentation: SideChatPresentation;
    isWindowPresented: (chat: SideChat) => boolean;
    open: (
        target: SessionAddress, recordRef?: CurrentUiContextRecordRef, isCurrent?: () => boolean, requireSavedRecord?: true,
    ) => Promise<SideChatOpenResult>;
    openDraft?: (options: Readonly<{ draftId: string; recordRef?: CurrentUiContextRecordRef }>) => boolean;
    placeDraft?: (placement: SideChatPlacement) => boolean;
    setDraftCollapsed?: (collapsed: boolean) => boolean;
    close: (sessionId: string) => void;
}>;

export function isPresentedSideChatBody(chat: SideChat, isWindowPresented: (chat: SideChat) => boolean): boolean {
    return isWindowPresented(chat) && isSideChatBodyVisible(chat, readSideChatBodyTakenOver(chat.address));
}

type SideChatSwitchInput = ReturnType<(typeof AppShellActionInputSchemas)[typeof SIDE_CHAT_ACTION_IDS.switch]['parse']>;
type SideChatWindowInput = Readonly<{
    target: SideChatSwitchInput['target'];
    placement?: SideChatPlacement;
    minimize?: true;
}>;

// Each renderer holds the mounted shell's port. The presentation remains the
// sole owner of its windows, focus order and device state.
let mounted: (MountedSideChatOwner & Readonly<{ retirement: AbortController }>) | undefined;

export function registerSideChatActionOwner(owner: MountedSideChatOwner): () => void {
    const retired = mounted;
    const registration = { ...owner, retirement: new AbortController() };
    mounted = registration;
    retired?.retirement.abort();
    return () => {
        if (mounted === registration) mounted = undefined;
        registration.retirement.abort();
    };
}

/** Present the exact existing Session without retiring the surface that handed off its draft. */
export async function presentSideChatSessionComposer(input: Readonly<{
    scope: ServerAccountScope;
    sessionId: string;
    needsAttachmentComposition: boolean;
    signal?: AbortSignal;
}>): Promise<boolean> {
    const owner = mounted;
    const { scope, sessionId, signal } = input;
    if (!owner || !areServerAccountScopesEqual(owner.lifetime.scope, scope)) return false;
    const isCurrent = () => mounted === owner && owner.lifetime.isCurrent() && !signal?.aborted;
    if (!isCurrent()) return false;
    const address = { serverId: scope.serverId, sessionId };
    const opened = await owner.open(address, undefined, isCurrent);
    if (!isSideChatOpenPresented(opened) || !isCurrent()) return false;

    const ref = { kind: 'session' as const, sessionId };
    return new Promise<boolean>(resolve => {
        let settled = false;
        const subscriptions: Array<() => void> = [];
        const finish = (ready: boolean) => {
            if (settled) return;
            settled = true;
            subscriptions.forEach(dispose => dispose());
            resolve(ready);
        };
        const check = () => {
            if (!isCurrent()) { finish(false); return; }
            const chat = owner.presentation.read().find(chat => chat.address.sessionId === sessionId);
            if (!chat || chat.collapsed) { finish(false); return; }
            const session = selectHomeQualifiedSession(storage.getState(), sessionId, scope.serverId, owner.lifetime.scope.serverId);
            if (session && !hasSessionAgentInputAccess(session)) {
                finish(false);
                return;
            }
            const snapshot = readMountedComposerPresentationSnapshot({ ref, scope });
            if (!snapshot) {
                if (isSessionComposerClosed(address)) finish(false);
                return;
            }
            if (snapshot.state.editable && input.needsAttachmentComposition
                && isMountedComposerAttachmentCompositionLoading({ ref, scope })) return;
            finish(snapshot.state.editable);
        };
        const cancel = () => finish(false);
        signal?.addEventListener('abort', cancel, { once: true });
        subscriptions.push(() => signal?.removeEventListener('abort', cancel));
        owner.retirement.signal.addEventListener('abort', cancel, { once: true });
        subscriptions.push(() => owner.retirement.signal.removeEventListener('abort', cancel));
        subscriptions.push(subscribeComposerPresentationTarget(ref, check, { includePersistentSession: false }));
        subscriptions.push(owner.presentation.subscribeWindow?.(sessionId, check) ?? owner.presentation.subscribe(check));
        const retirement = owner.lifetime.onRetire(cancel);
        if (settled) retirement.dispose();
        else {
            subscriptions.push(() => retirement.dispose());
            check();
        }
    });
}

/** Use the mounted draft or present it through the Side Chat owner for UI handoffs. */
export async function readOrPresentSessionHandoffComposer(
    input: Parameters<typeof presentSideChatSessionComposer>[0] & Readonly<{ mayPresent: boolean }>,
) {
    const { scope, sessionId, mayPresent } = input;
    const target = { scope, ref: { kind: 'session' as const, sessionId } };
    const snapshot = readMountedComposerPresentationSnapshot(target);
    if (snapshot || !mayPresent) return { snapshot, opened: false };
    const opened = await presentSideChatSessionComposer(input);
    return { snapshot: opened ? readMountedComposerPresentationSnapshot(target) : null, opened };
}

export function invokeSideChatAction(actionId: SideChatActionId, input: unknown, context: ActionExecutorContext) {
    context.signal?.throwIfAborted();
    const owner = mounted;
    if (!owner && actionId === SIDE_CHAT_ACTION_IDS.open) {
        return { status: 'unavailable' as const, reason: 'side_chat_unmounted' };
    }
    const accountId = context.runtimeAccountId ?? context.expectedAccountId;
    if (!owner || !context.serverId || accountId !== owner.lifetime.scope.accountId
        || !areServerProfileIdentifiersEquivalent(context.serverId, owner.lifetime.scope.serverId)
        || !owner.lifetime.isCurrent()) return { status: 'unavailable' as const };

    if (actionId === SIDE_CHAT_ACTION_IDS.list) {
        const parsed = AppShellActionInputSchemas[SIDE_CHAT_ACTION_IDS.list].parse(input);
        if ('record' in parsed) {
            if (!areServerProfileIdentifiersEquivalent(parsed.serverId, owner.lifetime.scope.serverId)) {
                return { status: 'unavailable' as const };
            }
            return loadRecordSessionHistory({
                scope: owner.lifetime.scope, record: parsed.record, cursor: parsed.cursor, signal: context.signal,
            }).then(page => ({ status: 'ready' as const, ...page }));
        }
        const chats = owner.presentation.read();
        return { status: 'ready' as const, chats: chats.map((chat, index) => ({
            target: chat.address, collapsed: chat.collapsed,
            bodyVisible: isPresentedSideChatBody(chat, owner.isWindowPresented), focused: index === chats.length - 1,
        })) };
    }

    if (actionId === SIDE_CHAT_ACTION_IDS.open) {
        const parsed = AppShellActionInputSchemas[SIDE_CHAT_ACTION_IDS.open].parse(input);
        if ('fresh' in parsed) {
            if ('record' in parsed && !areServerProfileIdentifiersEquivalent(parsed.serverId, owner.lifetime.scope.serverId)) {
                return { status: 'unavailable' as const, reason: 'side_chat_target_unavailable' };
            }
            if (!owner.openDraft) return { status: 'unavailable' as const, reason: 'side_chat_draft_unavailable' };
            const draftId = randomUUID();
            const prompt = 'prompt' in parsed ? parsed.prompt : undefined;
            const browserAttachment = 'browserContext' in parsed
                ? buildBrowserCaptureComposerAttachment(parsed.browserContext, randomUUID(), t('browserSurface.title')) : undefined;
            if (!owner.openDraft({
                draftId,
                ...('record' in parsed ? { recordRef: parsed.record } : {}),
            })) {
                return { status: 'unavailable' as const, reason: 'side_chat_scope_retired' };
            }
            if (prompt || browserAttachment) {
                seedNewSessionDraftV1({
                    seed: prompt ? { prompt: { text: prompt, mode: 'replace' } } : {},
                    scope: owner.lifetime.scope,
                    createDraftId: () => draftId,
                    ...(browserAttachment ? { hostAttachments: [browserAttachment] } : {}),
                });
            }
            return { status: 'applied' as const };
        }
        if (!areServerProfileIdentifiersEquivalent(parsed.target.serverId, owner.lifetime.scope.serverId)) {
            return { status: 'unavailable' as const };
        }
        return owner.open(parsed.target, parsed.record, () => !context.signal?.aborted,
            'requireSavedRecord' in parsed ? parsed.requireSavedRecord : undefined);
    }

    const { target, placement, minimize }: SideChatWindowInput = AppShellActionInputSchemas[actionId].parse(input);
    if (!areServerProfileIdentifiersEquivalent(target.serverId, owner.lifetime.scope.serverId)) {
        return { status: 'unavailable' as const };
    }

    if ('draft' in target) {
        const applied = placement ? owner.placeDraft?.(placement) : owner.setDraftCollapsed?.(minimize === true);
        return { status: applied ? 'applied' as const : 'unavailable' as const };
    }
    const chat = owner.presentation.read().find(row => row.address.sessionId === target.sessionId);
    if (!chat) return { status: 'unavailable' as const };
    if (actionId === SIDE_CHAT_ACTION_IDS.switch) {
        if (minimize) {
            owner.presentation.collapse(chat.address.sessionId);
            return { status: 'applied' as const };
        }
        if (placement) {
            return owner.presentation.place(chat.address.sessionId, placement, { remember: false })
                ? { status: 'applied' as const } : { status: 'unavailable' as const };
        }
        return owner.open(chat.address, undefined, () => !context.signal?.aborted);
    }
    if (actionId === SIDE_CHAT_ACTION_IDS.close) owner.close(chat.address.sessionId);
    else owner.presentation.focus(chat.address.sessionId);
    return { status: 'applied' as const };
}
