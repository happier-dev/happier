import { AppShellActionOutputSchemas } from '@happier-dev/protocol/actions/appShellActionFamily';
import { SIDE_CHAT_ACTION_IDS } from '@happier-dev/protocol/actions/sideChatActionIds';
import { entityDragScopesEqualV1, type EntityDragItemV1, type EntityDragKindV1, type EntityDragScopeV1, type EntityDropOutcomeV1 } from '@happier-dev/protocol/plugins/ui';
import type { EntityDropTarget } from '@/components/ui/treeDragDrop/entityDragDropTypes';
import type { WindowBounds, WindowPointer } from '@/components/ui/treeDragDrop/treeDragDropTypes';
import type { FrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { resolveSideChatFailureMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { matchWorkspaceDestinationRoute } from '@/components/appShell/workspace/workspaceRoutes';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { t } from '@/text';
import { isSideChatOpenPresented } from './sideChatPresentation';

const SESSION_KINDS = Object.freeze(['session'] as const);
const LAUNCHER_ACCEPTED_KINDS_WITH_TABS: readonly EntityDragKindV1[] = Object.freeze(['session', 'destination', 'workspace-tab'] as const);
const LAUNCHER_ACCEPTED_KINDS_BASE: readonly EntityDragKindV1[] = Object.freeze(['session', 'destination'] as const);

function readSessionAddressFromDestination(href: string, scope: EntityDragScopeV1): Readonly<{ serverId: string; sessionId: string }> | null {
    const route = matchWorkspaceDestinationRoute(href);
    if (route?.routeKey !== 'session/[id]' || !route.params.id) return null;
    let serverId: string | null = null;
    try {
        serverId = new URL(href, 'https://happier.invalid').searchParams.get('serverId');
    } catch {
        return null;
    }
    if (serverId !== null && !areServerProfileIdentifiersEquivalent(serverId, scope.serverId)) return null;
    return { serverId: scope.serverId, sessionId: route.params.id };
}

function resolveLauncherSessionItem(
    item: EntityDragItemV1,
    scope: EntityDragScopeV1,
    resolveWorkspaceTab?: (tabId: string) => EntityDragItemV1 | null,
): Readonly<{ serverId: string; sessionId: string }> | null {
    if (!entityDragScopesEqualV1(item.scope, scope)) return null;
    if (item.kind === 'session') {
        return areServerProfileIdentifiersEquivalent(item.address.serverId, scope.serverId) ? item.address : null;
    }
    if (item.kind === 'destination') {
        return readSessionAddressFromDestination(item.href, scope);
    }
    if (item.kind === 'workspace-tab' && resolveWorkspaceTab) {
        const resolved = resolveWorkspaceTab(item.tabId);
        if (!resolved || resolved.kind === 'workspace-tab') return null;
        return resolveLauncherSessionItem(resolved, scope);
    }
    return null;
}

/**
 * The Side Chat launcher as a drop place: a Session from this Home opens through `ui.side_chat.open`, the same
 * Action the menu and keyboard use, so the mounted Side Chat owner keeps every placement and availability rule.
 */
export function createSideChatLauncherDropTarget(input: Readonly<{
    id: string;
    scope: EntityDragScopeV1;
    getBounds: () => WindowBounds | null;
    measureBounds?: (pointer: WindowPointer | null) => Promise<void>;
    isCurrent: () => boolean;
    executeAction: (...args: Parameters<FrontDoorActionExecute>) => ReturnType<FrontDoorActionExecute>;
    resolveWorkspaceTab?: (tabId: string) => EntityDragItemV1 | null;
}>): EntityDropTarget {
    const { scope } = input;
    const unavailable = (code = 'side_chat_unavailable') => ({ code, message: resolveSideChatFailureMessage(code) });
    const acceptedKinds = input.resolveWorkspaceTab ? LAUNCHER_ACCEPTED_KINDS_WITH_TABS : LAUNCHER_ACCEPTED_KINDS_BASE;
    let lastHover: { item: EntityDragItemV1; admission: ReturnType<EntityDropTarget['resolve']> } | null = null;
    return {
        id: input.id, scope, acceptedKinds, captureKinds: SESSION_KINDS,
        getBounds: input.getBounds, ...(input.measureBounds ? { measureBounds: input.measureBounds } : {}),
        isCurrent: input.isCurrent,
        listDestinations: () => [{ destination: null, label: t('sideChat.openInSideChat') }],
        resolve: ({ item }) => {
            if (item.kind !== 'workspace-tab' && lastHover && lastHover.item === item) {
                return lastHover.admission;
            }
            const target = resolveLauncherSessionItem(item, scope, input.resolveWorkspaceTab);
            const admission: ReturnType<EntityDropTarget['resolve']> = target
                ? { status: 'allowed', effect: { actionId: SIDE_CHAT_ACTION_IDS.open, input: { target },
                    preview: { glyph: 'open', verb: t('sideChat.openInSideChat'), target: t('sideChat.title') } } }
                : { status: 'refused', reason: unavailable() };
            lastHover = item.kind !== 'workspace-tab' ? { item, admission } : null;
            return admission;
        },
        execute: async (effect): Promise<EntityDropOutcomeV1> => {
            let result: Awaited<ReturnType<typeof input.executeAction>>;
            try {
                result = await input.executeAction(SIDE_CHAT_ACTION_IDS.open, effect.input, {
                    surface: 'ui', serverId: scope.serverId, expectedAccountId: scope.accountId,
                });
            } catch {
                return { status: 'unknown', reason: { code: 'action_failed', message: t('entityDragDrop.reasons.generic') } };
            }
            if (!result.ok) return { status: 'refused', reason: unavailable(result.errorCode ?? 'action_failed') };
            const opened = AppShellActionOutputSchemas[SIDE_CHAT_ACTION_IDS.open].safeParse(result.result);
            if (opened.success && isSideChatOpenPresented(opened.data)) return { status: 'applied' };
            return { status: 'refused', reason: unavailable(opened.data?.status === 'unavailable' ? opened.data.reason : undefined) };
        },
    };
}
