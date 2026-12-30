import { afterEach, describe, expect, it, vi } from 'vitest';
import * as React from 'react';
import { act } from 'react-test-renderer';

import { createDeferred, renderScreen, standardCleanup } from '@/dev/testkit';

// The Action front door is the UI's boundary to the Action runtime and its Home transport.
const execute = vi.fn();
vi.mock('@/sync/ops/actions/frontDoorRuntimeActionExecutor', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  createFrontDoorActionExecute: () => execute,
}));

// The Home's answer about one Session, read over HTTP.
const readPeerWake = vi.fn(async (): Promise<unknown> => null);
vi.mock('@/sync/api/session/sessionPeerWakeApi', async (importOriginal) => ({ ...(await importOriginal<object>()), readSessionPeerWake: readPeerWake }));

const { DiscussionReplySendToSession } =
  await import('./DiscussionReplySendToSession');
afterEach(() => {
  execute.mockReset();
  readPeerWake.mockReset().mockResolvedValue(null);
  standardCleanup();
});

const SOURCE = {
  kind: 'discussion',
  serverId: 'server-a',
  discussionId: 'discussion-a',
  messageIds: ['reply-1'],
} as const;

function row(messageId: string) {
  return (
    <DiscussionReplySendToSession
      scope={{ serverId: 'server-a', accountId: 'account-a' }}
      sessionId="session-a"
      sessionName="Checkout UI"
      discussionId="discussion-a"
      messageId={messageId}
      prepare={() => ({
        text: 'Check the retry path',
        source: { ...SOURCE, messageIds: [messageId] },
      })}
    />
  );
}
const sentLocalIds = () =>
  execute.mock.calls.map((call) => (call[1] as { localId: string }).localId);

describe('DiscussionReplySendToSession', () => {
  it('says to whom a reply went that nobody here sent', async () => {
    const screen = await renderScreen(React.cloneElement(row('reply-returned'), { returned: true }));
    expect(screen.getTextContent()).toContain('Sent to Checkout UI');
    expect(screen.findByTestId('discussion-reply-send:reply-returned:send')).toBeNull();
    expect(execute).not.toHaveBeenCalled();
  });

  it('says beside the button what the message will do, and nothing once it is sent', async () => {
    readPeerWake.mockResolvedValue({ wake: { kind: 'wakes_on_send', payer: 'team_connection' }, state: 'stopped:1', ownerAccountId: 'alice', machineId: null });
    execute.mockResolvedValueOnce({ ok: true, result: { status: 'accepted', localId: 'x' } });
    const quiet = await renderScreen(React.cloneElement(row('reply-quiet'), { shown: false }));
    await act(async () => {});
    expect(readPeerWake).not.toHaveBeenCalled();
    act(() => quiet.tree.unmount());
    const screen = await renderScreen(row('reply-wakes'));
    await act(async () => {});
    expect(screen.getTextContent()).toContain('Not running. Your message wakes it · Paid by the Team connection');
    await screen.pressByTestIdAsync('discussion-reply-send:reply-wakes:send');
    expect(screen.getTextContent()).not.toContain('Your message wakes it');
  });

  it('stays out of an older answer until its menu sends it, then shows what became of it', async () => {
    execute.mockResolvedValueOnce({ ok: true, result: { status: 'accepted', localId: 'x' } });
    const quiet = await renderScreen(React.cloneElement(row('reply-old'), { shown: false }));
    expect(quiet.findByTestId('discussion-reply-send:reply-old')).toBeNull();
    const sent = await renderScreen(React.cloneElement(row('reply-old'), { shown: false, sendRequested: true }));
    await act(async () => {});
    expect(sentLocalIds()).toHaveLength(1);
    expect(sent.findByTestId('discussion-reply-send:reply-old:receipt')).not.toBeNull();
    // Scrolled away and back: the receipt stays and nothing is sent twice.
    const again = await renderScreen(React.cloneElement(row('reply-old'), { shown: false, sendRequested: true }));
    await act(async () => {});
    expect(sentLocalIds()).toHaveLength(1);
    expect(again.findByTestId('discussion-reply-send:reply-old:receipt')).not.toBeNull();
  });

  it('shows the original send receipt after reopening while the Session acknowledgement is pending', async () => {
    const acknowledgement = createDeferred<void>();
    execute.mockImplementationOnce(async (_actionId: string, input: { localId: string }) => {
      await acknowledgement.promise;
      return { ok: true, result: { status: 'accepted', localId: input.localId } };
    });

    const sendId = 'discussion-reply-send:reply-reopened:send';
    const receiptId = 'discussion-reply-send:reply-reopened:receipt';
    const original = await renderScreen(row('reply-reopened'));
    await original.pressByTestIdAsync(sendId);
    expect(execute).toHaveBeenCalledTimes(1);
    act(() => original.tree.unmount());

    const reopened = await renderScreen(row('reply-reopened'));
    const wasDisabledWhilePending = reopened.findByTestId(sendId)?.props.disabled;
    expect(reopened.findByTestId(receiptId)).toBeNull();

    await act(async () => { acknowledgement.resolve(); });
    expect(reopened.findByTestId(receiptId)).not.toBeNull();
    expect(wasDisabledWhilePending).toBe(true);
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it('settles in place, and Retry sends the exact same message again', async () => {
    execute
      .mockResolvedValueOnce({
        ok: false,
        errorCode: 'target_unavailable',
        error: 'target_unavailable',
      })
      .mockResolvedValueOnce({
        ok: true,
        result: { status: 'accepted', localId: 'x' },
      });
    const screen = await renderScreen(row('reply-1'));
    await screen.pressByTestIdAsync('discussion-reply-send:reply-1:send');
    expect(
      screen.findAllHostsByTestId('discussion-reply-send:reply-1:send'),
        ).toHaveLength(0);
    await screen.pressByTestIdAsync('discussion-reply-send:reply-1:retry');
    expect(
      screen.findAllHostsByTestId('discussion-reply-send:reply-1:retry'),
        ).toHaveLength(0);
    expect(
      screen.findByTestId('discussion-reply-send:reply-1:receipt'),
    ).toBeTruthy();
    const [first, second] = sentLocalIds();
    expect(first).toBeTruthy();
    expect(second).toBe(first);
  });

  it('an unknown outcome offers only a check, which is the same send, and a recycled row keeps its receipt', async () => {
    execute
      .mockResolvedValueOnce({
        ok: true,
        result: {
          status: 'outcomeUnknown',
          localId: 'x',
          code: 'transport_lost',
        },
      })
      .mockResolvedValueOnce({
        ok: true,
        result: { status: 'alreadyAccepted', localId: 'x' },
      });
    const screen = await renderScreen(row('reply-2'));
    await screen.pressByTestIdAsync('discussion-reply-send:reply-2:send');
    await screen.pressByTestIdAsync('discussion-reply-send:reply-2:retry');
    const [first, second] = sentLocalIds();
    expect(second).toBe(first);
    act(() => screen.tree.unmount());
    const again = await renderScreen(row('reply-2'));
    expect(
      again.findByTestId('discussion-reply-send:reply-2:receipt'),
    ).toBeTruthy();
    expect(execute).toHaveBeenCalledTimes(2);
  });
});
