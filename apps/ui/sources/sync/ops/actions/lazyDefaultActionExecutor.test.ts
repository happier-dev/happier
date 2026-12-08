import { beforeEach, describe, expect, it, vi } from 'vitest';

const mockExecutor = {
    previewSessionTargets: vi.fn(async () => ({ coverage: 'full' as const, addresses: [] })),
    execute: vi.fn(async () => ({ ok: true as const, result: { echoed: 'execute' } })),
    executeConfirmed: vi.fn(async () => ({ ok: true as const, result: { echoed: 'confirmed' } })),
    prepare: vi.fn(async () => ({ kind: 'settled' as const, result: { ok: true as const, result: {} } })),
    replayApprovedApprovalRequest: vi.fn(async () => ({ ok: true as const, effectAttempted: true })),
};

const createDefaultActionExecutorMock = vi.fn(() => mockExecutor);
const executeDefaultActionInCapturedAccountMock = vi.fn(async () => ({ ok: true as const, result: { captured: true } }));
const withDefaultActionExecuteContextMock = vi.fn(async (_opts, _context, work) => await work(mockExecutor, {}));
const executeBeforeDefaultActionCaptureMock = vi.fn(async (_actionId, _input, _context, _consume, live) => await live());

vi.mock('./defaultActionExecutor', () => ({
    createDefaultActionExecutor: createDefaultActionExecutorMock,
    executeDefaultActionInCapturedAccount: executeDefaultActionInCapturedAccountMock,
    withDefaultActionExecuteContext: withDefaultActionExecuteContextMock,
    executeBeforeDefaultActionCapture: executeBeforeDefaultActionCaptureMock,
}));

describe('lazyDefaultActionExecutor', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('defers createDefaultActionExecutor until the first method call and reuses the executor', async () => {
        const { createLazyDefaultActionExecutor } = await import('./lazyDefaultActionExecutor');
        const opts = { screenCaptureWindowPress: true as const };
        const lazy = createLazyDefaultActionExecutor(opts);

        expect(createDefaultActionExecutorMock).not.toHaveBeenCalled();

        const r1 = await lazy.execute('session.open', { sessionId: 's1' }, { surface: 'ui' });
        const r2 = await lazy.executeConfirmed('session.open', { sessionId: 's1' }, { surface: 'ui' });
        const r3 = await lazy.prepare('session.open', { sessionId: 's1' }, { surface: 'ui' });
        const r4 = await lazy.previewSessionTargets({ kind: 'session', sessionId: 's1' } as never, { surface: 'ui' });
        const r5 = await lazy.replayApprovedApprovalRequest({} as never);

        expect(createDefaultActionExecutorMock).toHaveBeenCalledTimes(1);
        expect(createDefaultActionExecutorMock).toHaveBeenCalledWith(opts);
        expect(r1).toEqual({ ok: true, result: { echoed: 'execute' } });
        expect(r2).toEqual({ ok: true, result: { echoed: 'confirmed' } });
        expect(r3).toEqual({ kind: 'settled', result: { ok: true, result: {} } });
        expect(r4).toEqual({ coverage: 'full', addresses: [] });
        expect(r5).toEqual({ ok: true, effectAttempted: true });
    });

    it('forwards helper functions asynchronously to defaultActionExecutor', async () => {
        const {
            executeBeforeDefaultActionCapture,
            executeDefaultActionInCapturedAccount,
            withDefaultActionExecuteContext,
        } = await import('./lazyDefaultActionExecutor');

        const captured = await executeDefaultActionInCapturedAccount({} as never, 'session.open', { sessionId: 's2' });
        const withCtx = await withDefaultActionExecuteContext(undefined, { serverId: 'srv1' }, async () => 'done');
        const before = await executeBeforeDefaultActionCapture(
            'session.open',
            {},
            { surface: 'ui' },
            () => 'demo',
            async () => 'live',
        );

        expect(captured).toEqual({ ok: true, result: { captured: true } });
        expect(withCtx).toBe('done');
        expect(before).toBe('live');
        expect(executeDefaultActionInCapturedAccountMock).toHaveBeenCalledTimes(1);
        expect(withDefaultActionExecuteContextMock).toHaveBeenCalledTimes(1);
        expect(executeBeforeDefaultActionCaptureMock).toHaveBeenCalledTimes(1);
    });
});
