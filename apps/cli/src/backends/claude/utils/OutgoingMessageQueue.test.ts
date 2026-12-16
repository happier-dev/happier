import { afterEach, describe, expect, it, vi } from 'vitest';

import { OutgoingMessageQueue } from './OutgoingMessageQueue';

describe('OutgoingMessageQueue', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('passes optional meta through to the send function', async () => {
    vi.useFakeTimers();
    const send = vi.fn();
    const queue = new OutgoingMessageQueue((rows) => { for (const { message, meta } of rows) send(message, meta); });

    queue.enqueue({ type: 'assistant', uuid: 'assistant-row', message: { role: 'assistant', content: 'x' } }, { meta: { importedFrom: 'test' } });

    await vi.runAllTimersAsync();

    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'assistant' }),
      expect.objectContaining({ importedFrom: 'test' }),
    );
  });

  it('does not finish a turn flush until every released message is admitted', async () => {
    let releaseCommit!: () => void;
    const commit = new Promise<void>((resolve) => {
      releaseCommit = resolve;
    });
    let didStartCommit = false;
    const queue = new OutgoingMessageQueue(async () => {
      didStartCommit = true;
      await commit;
    });
    queue.enqueue({ type: 'assistant', uuid: 'assistant-row', message: { role: 'assistant', content: 'parent row' } });
    await vi.waitFor(() => expect(didStartCommit).toBe(true));

    let didFlush = false;
    const flush = queue.flush().then(() => {
      didFlush = true;
    });
    await new Promise<void>((resolve) => setImmediate(resolve));

    expect(didFlush).toBe(false);
    releaseCommit();
    await flush;
    expect(didFlush).toBe(true);
  });

  it('runs an ordered commit behind a delayed head item and returns its failure to the caller', async () => {
    vi.useFakeTimers();
    const order: string[] = [];
    const queue = new OutgoingMessageQueue((rows) => {
      for (const { message } of rows) if (message.type === 'assistant' || message.type === 'user') {
        order.push(String(message.message?.content));
      }
    });

    queue.enqueue({ type: 'assistant', uuid: 'assistant-row', message: { role: 'assistant', content: 'tool call' } }, { delay: 250 });
    const ordered = queue.runInOrder(async () => {
      order.push('reply text');
      throw new Error('commit rejected');
    });
    const outcome = ordered.then(() => 'resolved', (error: Error) => error.message);
    queue.enqueue({ type: 'user', uuid: 'user-row', message: { role: 'user', content: 'later row' } });

    await vi.runOnlyPendingTimersAsync();
    expect(order).toEqual([]);

    await vi.advanceTimersByTimeAsync(250);
    await vi.runOnlyPendingTimersAsync();

    expect(order).toEqual(['tool call', 'reply text', 'later row']);
    await expect(outcome).resolves.toBe('commit rejected');
  });

  it('still runs an ordered commit queued just before launch teardown destroys the queue', async () => {
    const queue = new OutgoingMessageQueue(() => {});

    const ordered = queue.runInOrder(async () => 'committed');
    queue.destroy();
    const outcome = await Promise.race([ordered, new Promise((resolve) => setTimeout(resolve, 50, 'still waiting'))]);

    expect(outcome).toBe('committed');
  });

  it('does not send messages behind an unreleased delayed head item (head-of-line blocking)', async () => {
    vi.useFakeTimers();
    const send = vi.fn();
    const queue = new OutgoingMessageQueue((rows) => { for (const { message } of rows) send(message); });

    queue.enqueue({ type: 'assistant', uuid: 'assistant-row', message: { role: 'assistant', content: 'first' } }, { delay: 250 });
    queue.enqueue({ type: 'assistant', uuid: 'assistant-row', message: { role: 'assistant', content: 'second' } });

    // Let the 0ms process timer run; it should stop at the unreleased head item.
    await vi.runOnlyPendingTimersAsync();
    expect(send).toHaveBeenCalledTimes(0);

    // After delay elapses, the head item releases and both items flush in order.
    await vi.advanceTimersByTimeAsync(250);
    await vi.runOnlyPendingTimersAsync();

    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[0]?.[0]?.message?.content).toBe('first');
    expect(send.mock.calls[1]?.[0]?.message?.content).toBe('second');
  });

  it('can release delayed messages early by toolCallId', async () => {
    vi.useFakeTimers();
    const send = vi.fn();
    const queue = new OutgoingMessageQueue((rows) => { for (const { message } of rows) send(message); });

    queue.enqueue({ type: 'assistant', uuid: 'assistant-row', message: { role: 'assistant', content: 'delayed' } }, { delay: 10_000, toolCallIds: ['t1'] });
    queue.enqueue({ type: 'assistant', uuid: 'assistant-row', message: { role: 'assistant', content: 'after' } });

    await vi.runOnlyPendingTimersAsync();
    expect(send).toHaveBeenCalledTimes(0);

    await queue.releaseToolCall('t1');
    await vi.runOnlyPendingTimersAsync();

    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[0]?.[0]?.message?.content).toBe('delayed');
    expect(send.mock.calls[1]?.[0]?.message?.content).toBe('after');
  });

  it('can release delayed head items atomically with enqueue (releaseToolCallIds)', async () => {
    vi.useFakeTimers();
    const send = vi.fn();
    const queue = new OutgoingMessageQueue((rows) => { for (const { message } of rows) send(message); });

    queue.enqueue(
      { type: 'assistant', uuid: 'assistant-row', message: { role: 'assistant', content: 'delayed' } },
      { delay: 10_000, toolCallIds: ['t1'] },
    );
    queue.enqueue(
      { type: 'assistant', uuid: 'assistant-row', message: { role: 'assistant', content: 'after' } },
      { releaseToolCallIds: ['t1'] },
    );

    await vi.runOnlyPendingTimersAsync();

    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[0]?.[0]?.message?.content).toBe('delayed');
    expect(send.mock.calls[1]?.[0]?.message?.content).toBe('after');
  });

  it('does not surface send errors as unhandled promise rejections', async () => {
    vi.useFakeTimers();

    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason);
    };
    process.on('unhandledRejection', onUnhandled);

    try {
      const send = vi.fn<(message: any) => void>(() => {
        throw new Error('boom');
      });
      const queue = new OutgoingMessageQueue((rows) => { for (const { message } of rows) send(message); });

      queue.enqueue({ type: 'assistant', uuid: 'assistant-row', message: { role: 'assistant', content: 'first' } });
      queue.enqueue({ type: 'assistant', uuid: 'assistant-row', message: { role: 'assistant', content: 'second' } });

      await vi.runAllTimersAsync();
      await Promise.resolve();

      expect(unhandled).toEqual([]);
      expect(send).toHaveBeenCalledOnce();
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });
});
