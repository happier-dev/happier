import { AppShellActionOutputSchemas } from '@happier-dev/protocol/actions/appShellActionFamily';
import { SIDE_CHAT_ACTION_IDS } from '@happier-dev/protocol/actions/sideChatActionIds';
import type { EntityDragScopeV1, EntityDropOutcomeV1 } from '@happier-dev/protocol/plugins/ui';
import type { EntityDropTarget } from '@/components/ui/treeDragDrop/entityDragDropTypes';
import type { WindowBounds, WindowPointer } from '@/components/ui/treeDragDrop/treeDragDropTypes';
import type { FrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { t } from '@/text';

const SESSION_KINDS = Object.freeze(['session'] as const);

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
}>): EntityDropTarget {
    const { scope } = input;
    const unavailable = () => ({ code: 'side_chat_unavailable', message: t('sideChat.unavailable') });
    return {
        id: input.id, scope, acceptedKinds: SESSION_KINDS, captureKinds: SESSION_KINDS,
        getBounds: input.getBounds, ...(input.measureBounds ? { measureBounds: input.measureBounds } : {}),
        isCurrent: input.isCurrent,
        listDestinations: () => [{ destination: null, label: t('sideChat.openInSideChat') }],
        resolve: ({ item }) => item.kind === 'session' && areServerProfileIdentifiersEquivalent(item.address.serverId, scope.serverId)
            ? { status: 'allowed', effect: { actionId: SIDE_CHAT_ACTION_IDS.open, input: { target: item.address },
                preview: { glyph: 'open', verb: t('sideChat.openInSideChat'), target: t('sideChat.title') } } }
            : { status: 'refused', reason: unavailable() },
        execute: async (effect): Promise<EntityDropOutcomeV1> => {
            let result: Awaited<ReturnType<typeof input.executeAction>>;
            try {
                result = await input.executeAction(SIDE_CHAT_ACTION_IDS.open, effect.input, {
                    surface: 'ui', serverId: scope.serverId, expectedAccountId: scope.accountId,
                });
            } catch {
                return { status: 'unknown', reason: { code: 'action_failed', message: t('entityDragDrop.reasons.generic') } };
            }
            if (!result.ok) return { status: 'refused', reason: { code: result.errorCode ?? 'action_failed', message: t('sideChat.unavailable') } };
            const opened = AppShellActionOutputSchemas[SIDE_CHAT_ACTION_IDS.open].safeParse(result.result);
            return opened.success && opened.data.status === 'applied' ? { status: 'applied' } : { status: 'refused', reason: unavailable() };
        },
    };
}
