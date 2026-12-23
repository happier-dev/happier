import { expect, it, vi } from 'vitest';

import { createVisualHandoff } from './handoff.js';

const destination = { serverId: 'home', sessionId: 'chosen-session' };
const receipt = { destination, attachmentIds: ['artifact'] };
const capture: Readonly<{ kind: 'recording'; ref: string }> = { kind: 'recording', ref: 'standalone-clip' };

it('keeps review, draft attachment and explicit handoff distinct and returns the actual recipient link', async () => {
    const attempt = new AbortController();
    const source = new AbortController();
    const attach = vi.fn(async () => ({ ok: true as const, receipt }));
    const link = { href: '/sessions/chosen-session?message=sent', label: 'Chosen session' };
    const deliver = vi.fn(async () => ({ ok: true as const, link }));
    const controller = createVisualHandoff(attempt.signal, { attach, deliver });
    const review = controller.offer(capture, source.signal)!;
    expect(attach).not.toHaveBeenCalled();
    await expect(controller.attach(review, destination)).resolves.toEqual({ ok: true, receipt });
    expect(attach).toHaveBeenCalledWith(capture, destination, review.signal);
    expect(deliver).not.toHaveBeenCalled();
    source.abort();
    await expect(controller.handoff(receipt, 'delegate')).resolves.toEqual({ ok: true, link });
    expect(deliver).toHaveBeenCalledWith(receipt, 'delegate', attempt.signal);
    expect(controller.readRecipientLink()).toBe(link);
    await expect(controller.handoff(receipt, 'send')).resolves.toMatchObject({ errorCode: 'target_unavailable' });
    expect(deliver).toHaveBeenCalledTimes(1);
});

it('keeps the review on a typed destination refusal, then binds only the chosen receipt', async () => {
    const attempt = new AbortController();
    const attach = vi.fn(async (_capture: typeof capture, target: typeof destination) => target === destination
        ? { ok: true as const, receipt }
        : { ok: false as const, errorCode: 'cross_account', phase: 'admission' });
    const deliver = vi.fn(async () => ({ ok: false as const, errorCode: 'approval_declined' }));
    const controller = createVisualHandoff(attempt.signal, { attach, deliver });
    const review = controller.offer(capture, new AbortController().signal)!;
    await expect(controller.attach(review, { ...destination, sessionId: 'foreign' }))
        .resolves.toEqual({ ok: false, errorCode: 'cross_account', phase: 'admission' });
    await expect(controller.attach(review, destination)).resolves.toEqual({ ok: true, receipt });
    await expect(controller.handoff({ ...receipt }, 'send')).resolves.toMatchObject({ errorCode: 'target_unavailable' });
    await expect(controller.handoff(receipt, 'send')).resolves.toMatchObject({ errorCode: 'approval_declined' });
    expect(controller.readRecipientLink()).toBeNull();
    expect(deliver).toHaveBeenCalledTimes(1);
});

it('cancels replaced reviews and never promotes a late attachment into a sendable receipt', async () => {
    let finish!: (result: { ok: true; receipt: typeof receipt }) => void;
    const attach = vi.fn((_capture: typeof capture) => new Promise<{ ok: true; receipt: typeof receipt }>(resolve => { finish = resolve; }));
    const deliver = vi.fn(async () => ({ ok: false as const, errorCode: 'unavailable' }));
    const attempt = new AbortController();
    const controller = createVisualHandoff(attempt.signal, { attach, deliver });
    const source = new AbortController();
    const review = controller.offer(capture, source.signal)!;
    const pending = controller.attach(review, destination);
    const next = controller.offer({ ...capture, ref: 'replacement' }, source.signal)!;
    expect(review.signal.aborted).toBe(true);
    finish({ ok: true, receipt });
    // Preserve the draft owner's actual outcome, but do not use it for the replacement review.
    await expect(pending).resolves.toEqual({ ok: true, receipt });
    await expect(controller.handoff(receipt, 'send')).resolves.toMatchObject({ errorCode: 'target_unavailable' });
    attempt.abort();
    expect(next.signal.aborted).toBe(true);
    expect(deliver).not.toHaveBeenCalled();
});
