import { expect, it, vi } from 'vitest';

import { createVisualHandoff } from './handoff.js';

const destination = { serverId: 'home', sessionId: 'chosen-session' };
const receipt = { destination, attachmentIds: ['artifact'] };
const capture: Readonly<{ kind: 'recording'; ref: string }> = { kind: 'recording', ref: 'standalone-clip' };

it('attaches a reviewed capture to the chosen draft only once', async () => {
    const attempt = new AbortController();
    const source = new AbortController();
    const attach = vi.fn(async () => ({ ok: true as const, receipt }));
    const controller = createVisualHandoff(attempt.signal, { attach });
    const review = controller.offer(capture, source.signal)!;
    expect(attach).not.toHaveBeenCalled();
    await expect(controller.attach(review, destination)).resolves.toEqual({ ok: true, receipt });
    expect(attach).toHaveBeenCalledWith(capture, destination, review.signal);
    await expect(controller.attach(review, { ...destination, sessionId: 'other-session' }))
        .resolves.toMatchObject({ errorCode: 'tool_cancelled' });
    expect(attach).toHaveBeenCalledTimes(1);
});

it('keeps the review available for a destination retry after a typed refusal', async () => {
    const attempt = new AbortController();
    const attach = vi.fn(async (_capture: typeof capture, target: typeof destination) => target === destination
        ? { ok: true as const, receipt }
        : { ok: false as const, errorCode: 'cross_account', phase: 'admission' });
    const controller = createVisualHandoff(attempt.signal, { attach });
    const review = controller.offer(capture, new AbortController().signal)!;
    await expect(controller.attach(review, { ...destination, sessionId: 'foreign' }))
        .resolves.toEqual({ ok: false, errorCode: 'cross_account', phase: 'admission' });
    await expect(controller.attach(review, destination)).resolves.toEqual({ ok: true, receipt });
});

it('preserves a late attachment outcome without closing the replacement review', async () => {
    let finish!: (result: { ok: true; receipt: typeof receipt }) => void;
    const attach = vi.fn((_capture: typeof capture) => new Promise<{ ok: true; receipt: typeof receipt }>(resolve => { finish = resolve; }));
    const attempt = new AbortController();
    const controller = createVisualHandoff(attempt.signal, { attach });
    const source = new AbortController();
    const review = controller.offer(capture, source.signal)!;
    const pending = controller.attach(review, destination);
    const next = controller.offer({ ...capture, ref: 'replacement' }, source.signal)!;
    expect(review.signal.aborted).toBe(true);
    finish({ ok: true, receipt });
    await expect(pending).resolves.toEqual({ ok: true, receipt });
    expect(next.signal.aborted).toBe(false);
    attempt.abort();
    expect(next.signal.aborted).toBe(true);
});
