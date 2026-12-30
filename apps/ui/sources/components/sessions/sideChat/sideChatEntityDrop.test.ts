import { describe, expect, it } from 'vitest';
import { createActionExecutor, ActionsSettingsV1Schema } from '@happier-dev/protocol/actions';
import { isSideChatActionId } from '@happier-dev/protocol/actions/sideChatActionIds';
import type { EntityDragItemV1 } from '@happier-dev/protocol/plugins/ui';

import { createActionExecutorBoundaryFixture } from '@/dev/testkit/fixtures/actionExecutorBoundary';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { t } from '@/text';
import { createEntityDragDropRuntime } from '@/components/ui/treeDragDrop/entityDragDropRuntime';
import { invokeSideChatAction, registerSideChatActionOwner } from './sideChatActionOwner';
import { createSideChatPresentation } from './sideChatPresentation';
import { createSideChatLauncherDropTarget } from './sideChatEntityDrop';

describe('dropping a Session on Side Chat', () => {
    it('opens it there by pointer or the keyboard chooser, and refuses another Home', async () => {
        const scope = { serverId: 'home', accountId: 'account' };
        const presentation = createSideChatPresentation(scope.serverId, true);
        let targetAvailable = true;
        const release = registerSideChatActionOwner({
            lifetime: { scope, isCurrent: () => true, onRetire: () => ({ dispose() {} }) },
            presentation, isWindowPresented: () => true, open: target => presentation.openExisting(target, undefined, {
                isCurrent: () => true, resolve: async () => targetAvailable ? null : 'not_found',
                claim: async ({ sessionId }) => sessionId === 'occupied'
                    ? { status: 'unavailable', reason: 'route_claim_refused' } : { status: 'applied' },
            }), close: presentation.close,
        });
        const executor = createActionExecutor(createActionExecutorBoundaryFixture({
            readActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1 }),
            appShellAction: ({ actionId, input, context }) => {
                if (!isSideChatActionId(actionId)) throw new Error('Unexpected app-shell Action');
                return Promise.resolve(invokeSideChatAction(actionId, input, context));
            },
        }));
        const runtime = createEntityDragDropRuntime();
        let item: EntityDragItemV1 = { kind: 'session', scope, address: { serverId: scope.serverId, sessionId: 'dragged' } };
        runtime.registerSource({ id: 'row', scope, getItem: () => item, isCurrent: () => true });
        runtime.registerTarget(createSideChatLauncherDropTarget({
            id: 'side-chat', scope, getBounds: () => ({ x: 0, y: 0, width: 40, height: 40 }), isCurrent: () => true,
            executeAction: createFrontDoorActionExecute(executor),
        }));
        try {
            // The keyboard chooser names the same place the pointer reaches.
            expect(runtime.getDestinations('row')).toEqual([expect.objectContaining({ targetId: 'side-chat', admission: expect.objectContaining({ status: 'allowed' }) })]);
            const carry = runtime.begin('row')!;
            carry.move({ x: 20, y: 20 });
            expect(await carry.release()).toEqual({ status: 'applied' });
            expect(presentation.read().map(chat => chat.address.sessionId)).toEqual(['dragged']);

            item = { kind: 'session', scope, address: { serverId: scope.serverId, sessionId: 'chosen' } };
            expect(await runtime.perform('row', 'side-chat')).toEqual({ status: 'applied' });
            expect(presentation.read().map(chat => chat.address.sessionId)).toEqual(['dragged', 'chosen']);

            item = { kind: 'session', scope, address: { serverId: scope.serverId, sessionId: 'occupied' } };
            const occupied = runtime.begin('row')!;
            occupied.move({ x: 20, y: 20 });
            const occupiedDrop = await occupied.release();
            expect(presentation.read()).toContainEqual(expect.objectContaining({
                address: item.address, routeClaim: { status: 'unavailable', reason: 'route_claim_refused' },
            }));
            expect(occupiedDrop).toEqual({ status: 'applied' });

            targetAvailable = false;
            item = { kind: 'session', scope, address: { serverId: scope.serverId, sessionId: 'deleted' } };
            expect(await runtime.perform('row', 'side-chat')).toMatchObject({ status: 'refused', reason: { code: 'not_found' } });

            // A page that is not a Session, such as a merge request, is told so instead of being called a Session.
            item = { kind: 'destination', scope, href: '/projects' };
            expect(await runtime.perform('row', 'side-chat')).toMatchObject({ status: 'refused', reason: { message: t('sideChat.onlySessions') } });

            const foreign = { serverId: 'other-home', accountId: 'account' };
            runtime.registerSource({ id: 'foreign', scope: foreign, isCurrent: () => true,
                getItem: () => ({ kind: 'session', scope: foreign, address: { serverId: foreign.serverId, sessionId: 'away' } }) });
            expect(await runtime.perform('foreign', 'side-chat')).toMatchObject({ status: 'refused' });
            expect(presentation.read()).toHaveLength(3);
        } finally {
            release();
        }
    });
});
