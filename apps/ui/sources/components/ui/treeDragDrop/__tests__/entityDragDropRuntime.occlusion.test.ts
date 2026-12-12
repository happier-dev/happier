import { describe, expect, it, vi } from 'vitest';
import type { EntityDragItemV1, EntityDragScopeV1 } from '@happier-dev/protocol/plugins/ui';

import { createEntityDragDropRuntime } from '../entityDragDropRuntime';
import type { EntityDragDropRuntime, EntityDropTarget } from '../entityDragDropTypes';

const SCOPE: EntityDragScopeV1 = { serverId: 'home', accountId: 'acct-1' };
const SESSION_ITEM: EntityDragItemV1 = {
    kind: 'session',
    scope: SCOPE,
    address: { serverId: 'home', sessionId: 'dragged-session' },
};

function allowTarget(id: string) {
    return () => ({
        status: 'allowed' as const,
        effect: {
            actionId: 'composer.mention.insert',
            input: { targetId: id },
            preview: { verb: 'Drop', target: id },
        },
    });
}

function registerSessionSource(runtime: EntityDragDropRuntime) {
    return runtime.registerSource({
        id: 'source-session',
        scope: SCOPE,
        isCurrent: () => true,
        getItem: () => SESSION_ITEM,
        describe: () => ({ title: 'Dragged Session' }),
    });
}

function registerOccluderCompat(
    runtime: EntityDragDropRuntime,
    occluder: Readonly<{
        id: string;
        order?: number;
        getOrder?: () => number;
        getBounds: () => { x: number; y: number; width: number; height: number } | null;
        isCurrent?: () => boolean;
    }>,
): () => void {
    return runtime.registerOccluder?.(occluder) ?? (() => {});
}

describe('EntityDragDropRuntime floating layer occlusion (DND-1)', () => {
    it('Case 1: floating Side Chat composer (72,000 px^2) wins over smaller occluded background row (12,320 px^2)', async () => {
        const runtime = createEntityDragDropRuntime();
        const disposeSource = registerSessionSource(runtime);
        const bgExec = vi.fn(async () => ({ status: 'applied' as const }));
        const sideChatExec = vi.fn(async () => ({ status: 'applied' as const }));

        // Background row: 280 x 44 = 12,320 px^2, depth 0, layer 0
        const disposeBg = runtime.registerTarget({
            id: 'bg-small-row',
            scope: SCOPE,
            acceptedKinds: ['session'],
            getBounds: () => ({ x: 160, y: 400, width: 280, height: 44 }),
            resolve: allowTarget('bg-small-row'),
            execute: bgExec,
        });

        // Floating Side Chat window occluder: 440 x 520, order 11
        const disposeOccluder = registerOccluderCompat(runtime, {
            id: 'side-chat-frame-1',
            order: 11,
            getBounds: () => ({ x: 100, y: 80, width: 440, height: 520 }),
        });

        // Side Chat composer: 400 x 180 = 72,000 px^2, depth 0, layer 11
        const disposeComposer = runtime.registerTarget({
            id: 'side-chat-composer',
            scope: SCOPE,
            acceptedKinds: ['session'],
            layer: 11,
            getBounds: () => ({ x: 120, y: 380, width: 400, height: 180 }),
            resolve: allowTarget('side-chat-composer'),
            execute: sideChatExec,
        } as EntityDropTarget);

        try {
            const carry = runtime.begin('source-session', 'pointer');
            expect(carry).not.toBeNull();
            carry!.move({ x: 300, y: 420 });
            expect(runtime.getSnapshot().targetId).toBe('side-chat-composer');
            expect(runtime.getSnapshot().admission?.status).toBe('allowed');

            const outcome = await carry!.release();
            expect(outcome?.status).toBe('applied');
            expect(sideChatExec).toHaveBeenCalledTimes(1);
            expect(bgExec).toHaveBeenCalledTimes(0);
        } finally {
            disposeComposer();
            disposeOccluder();
            disposeBg();
            disposeSource();
        }
    });

    it('Case 2: floating Side Chat composer (depth=0) wins over nested background target (parentId, depth=1, 110,000 px^2)', async () => {
        const runtime = createEntityDragDropRuntime();
        const disposeSource = registerSessionSource(runtime);
        const bgParentExec = vi.fn(async () => ({ status: 'applied' as const }));
        const bgNestedExec = vi.fn(async () => ({ status: 'applied' as const }));
        const sideChatExec = vi.fn(async () => ({ status: 'applied' as const }));

        const disposeBgParent = runtime.registerTarget({
            id: 'bg-container',
            scope: SCOPE,
            acceptedKinds: ['session'],
            getBounds: () => ({ x: 0, y: 0, width: 1000, height: 800 }),
            resolve: allowTarget('bg-container'),
            execute: bgParentExec,
        });

        // Nested background target: depth 1, 500 x 220 = 110,000 px^2, layer 0
        const disposeBgNested = runtime.registerTarget({
            id: 'bg-nested-target',
            parentId: 'bg-container',
            scope: SCOPE,
            acceptedKinds: ['session'],
            getBounds: () => ({ x: 80, y: 360, width: 500, height: 220 }),
            resolve: allowTarget('bg-nested-target'),
            execute: bgNestedExec,
        });

        const disposeOccluder = registerOccluderCompat(runtime, {
            id: 'side-chat-frame-1',
            order: 11,
            getBounds: () => ({ x: 100, y: 80, width: 440, height: 520 }),
        });

        const disposeComposer = runtime.registerTarget({
            id: 'side-chat-composer',
            scope: SCOPE,
            acceptedKinds: ['session'],
            layer: 11,
            getBounds: () => ({ x: 120, y: 380, width: 400, height: 180 }),
            resolve: allowTarget('side-chat-composer'),
            execute: sideChatExec,
        } as EntityDropTarget);

        try {
            const carry = runtime.begin('source-session', 'pointer')!;
            carry.move({ x: 300, y: 440 });
            expect(runtime.getSnapshot().targetId).toBe('side-chat-composer');

            const outcome = await carry.release();
            expect(outcome?.status).toBe('applied');
            expect(sideChatExec).toHaveBeenCalledTimes(1);
            expect(bgNestedExec).toHaveBeenCalledTimes(0);
            expect(bgParentExec).toHaveBeenCalledTimes(0);
        } finally {
            disposeComposer();
            disposeOccluder();
            disposeBgNested();
            disposeBgParent();
            disposeSource();
        }
    });

    it('Case 3: pointer over floating Side Chat header/transcript occludes background targets (including captureKinds)', async () => {
        const runtime = createEntityDragDropRuntime();
        const disposeSource = registerSessionSource(runtime);
        const bgCaptureExec = vi.fn(async () => ({ status: 'applied' as const }));
        const bgRowExec = vi.fn(async () => ({ status: 'applied' as const }));

        const disposeBgCapture = runtime.registerTarget({
            id: 'bg-capture-owner',
            scope: SCOPE,
            acceptedKinds: ['session'],
            captureKinds: ['session'],
            getBounds: () => ({ x: 50, y: 50, width: 600, height: 600 }),
            resolve: allowTarget('bg-capture-owner'),
            execute: bgCaptureExec,
        });

        const disposeBgRow = runtime.registerTarget({
            id: 'bg-row-under-header',
            scope: SCOPE,
            acceptedKinds: ['session'],
            getBounds: () => ({ x: 150, y: 100, width: 280, height: 44 }),
            resolve: allowTarget('bg-row-under-header'),
            execute: bgRowExec,
        });

        const disposeOccluder = registerOccluderCompat(runtime, {
            id: 'side-chat-frame-1',
            order: 11,
            getBounds: () => ({ x: 100, y: 80, width: 440, height: 520 }),
        });

        // Inner composer sits at bottom (y=380..560); header/transcript is y=80..379
        const disposeComposer = runtime.registerTarget({
            id: 'side-chat-composer',
            scope: SCOPE,
            acceptedKinds: ['session'],
            layer: 11,
            getBounds: () => ({ x: 120, y: 380, width: 400, height: 180 }),
            resolve: allowTarget('side-chat-composer'),
            execute: async () => ({ status: 'applied' as const }),
        } as EntityDropTarget);

        try {
            const carry = runtime.begin('source-session', 'pointer')!;
            // Pointer over Side Chat header/transcript (no inner target here)
            carry.move({ x: 250, y: 120 });
            expect(runtime.getSnapshot().targetId).toBeNull();
            expect(runtime.getSnapshot().admission).toBeNull();

            const outcome = await carry.release();
            expect(outcome).toBeNull();
            expect(bgCaptureExec).toHaveBeenCalledTimes(0);
            expect(bgRowExec).toHaveBeenCalledTimes(0);
        } finally {
            disposeComposer();
            disposeOccluder();
            disposeBgRow();
            disposeBgCapture();
            disposeSource();
        }
    });

    it('Case 5: obeys inactive/unmounted occluders and z-order between overlapping floating Side Chats', async () => {
        const runtime = createEntityDragDropRuntime();
        const disposeSource = registerSessionSource(runtime);
        const bgExec = vi.fn(async () => ({ status: 'applied' as const }));
        const chatAExec = vi.fn(async () => ({ status: 'applied' as const }));
        const chatBExec = vi.fn(async () => ({ status: 'applied' as const }));

        let chatAOrder = 10;
        let chatBOrder = 20;
        let chatAActive = true;

        const disposeBg = runtime.registerTarget({
            id: 'bg-target',
            scope: SCOPE,
            acceptedKinds: ['session'],
            getBounds: () => ({ x: 0, y: 0, width: 900, height: 700 }),
            resolve: allowTarget('bg-target'),
            execute: bgExec,
        });

        const disposeOccA = registerOccluderCompat(runtime, {
            id: 'side-chat-a',
            getOrder: () => chatAOrder,
            isCurrent: () => chatAActive,
            getBounds: () => ({ x: 100, y: 100, width: 400, height: 480 }),
        });
        const disposeComposerA = runtime.registerTarget({
            id: 'side-chat-a-composer',
            scope: SCOPE,
            acceptedKinds: ['session'],
            getLayer: () => chatAOrder,
            getBounds: () => ({ x: 120, y: 380, width: 360, height: 180 }),
            resolve: allowTarget('side-chat-a-composer'),
            execute: chatAExec,
        } as EntityDropTarget);

        const disposeOccB = registerOccluderCompat(runtime, {
            id: 'side-chat-b',
            getOrder: () => chatBOrder,
            getBounds: () => ({ x: 220, y: 140, width: 400, height: 480 }),
        });
        const disposeComposerB = runtime.registerTarget({
            id: 'side-chat-b-composer',
            scope: SCOPE,
            acceptedKinds: ['session'],
            getLayer: () => chatBOrder,
            getBounds: () => ({ x: 240, y: 420, width: 360, height: 180 }),
            resolve: allowTarget('side-chat-b-composer'),
            execute: chatBExec,
        } as EntityDropTarget);

        try {
            const carry = runtime.begin('source-session', 'pointer')!;

            // Over B's header/transcript (y=390) which sits on top of A's composer (y=380..560): must be occluded (null)!
            carry.move({ x: 300, y: 390 });
            expect(runtime.getSnapshot().targetId).toBeNull();

            // Over B's composer (y=460) overlapping A's composer: B (order=20) wins over A (order=10)!
            carry.move({ x: 300, y: 460 });
            expect(runtime.getSnapshot().targetId).toBe('side-chat-b-composer');

            // Focus/raise A above B (order=30 > 20): A immediately wins without re-registration!
            chatAOrder = 30;
            carry.move({ x: 301, y: 460 });
            expect(runtime.getSnapshot().targetId).toBe('side-chat-a-composer');

            // Withdraw A and remove B: background target becomes reachable again!
            chatAActive = false;
            disposeOccB();
            disposeComposerB();
            disposeComposerA();
            carry.move({ x: 302, y: 460 });
            expect(runtime.getSnapshot().targetId).toBe('bg-target');

            const outcome = await carry.release();
            expect(outcome?.status).toBe('applied');
            expect(bgExec).toHaveBeenCalledTimes(1);
            expect(chatAExec).toHaveBeenCalledTimes(0);
            expect(chatBExec).toHaveBeenCalledTimes(0);
        } finally {
            disposeComposerB();
            disposeOccB();
            disposeComposerA();
            disposeOccA();
            disposeBg();
            disposeSource();
        }
    });
});
