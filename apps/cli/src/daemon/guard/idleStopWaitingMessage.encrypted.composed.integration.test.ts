import { expect, it, onTestFinished, vi } from 'vitest';
import { ACCOUNT_STORED_CONTENT_COMPATIBILITY_HTTP_HEADER, CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION } from '@happier-dev/protocol/clientCompatibility/accountStoredContentCompatibilityV1';
import { SessionMessagesPageV1Schema } from '@happier-dev/protocol/sessions/messages/sessionMessagesPageV1';
import { answersMessageSentDuringIdleStop, startIdleStopComputer } from './idleStopWaitingMessage.testkit';

vi.mock('node:fs/promises', async importOriginal => {
  const filesystem = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...filesystem,
    // An ordinary computer's daemon runs outside the test host's jobs slice.
    readFile: (...args: Parameters<typeof filesystem.readFile>) => args[0] === '/proc/self/cgroup'
      ? Promise.resolve('0::/\n') : filesystem.readFile(...args),
  };
});

it('answers a message once in an encrypted Session when it arrives while the idle stop is ending the runner', async () => {
  const computer = await startIdleStopComputer({ encrypted: true,
    registerCleanup: cleanup => { onTestFinished(cleanup, 120_000); } });
  const sessionId = await answersMessageSentDuringIdleStop(computer);
  const response = await fetch(`${computer.fixture.home.baseUrl}/v1/sessions/${sessionId}/messages`, {
    headers: { authorization: `Bearer ${computer.fixture.home.token}`,
      [ACCOUNT_STORED_CONTENT_COMPATIBILITY_HTTP_HEADER]: String(CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION) },
  });
  const body = await response.text();
  expect(response.status, body).toBe(200);
  const { messages } = SessionMessagesPageV1Schema.parse(JSON.parse(body));
  expect(messages.filter(message => message.messageRole === 'user'))
    .toMatchObject([{ content: { t: 'encrypted' } }, { content: { t: 'encrypted' } }]);
  // Home can't read either message.
  expect(body).not.toContain('IDLE_STOP');
}, 400_000);
