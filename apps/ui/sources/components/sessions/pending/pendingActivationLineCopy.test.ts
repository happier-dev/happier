import { describe, expect, it } from 'vitest';

import { getMachineSentenceName } from '@/utils/sessions/machineDisplayNames';

import { pendingActivationLineCopy } from './pendingActivationLineCopy';

describe('pendingActivationLineCopy', () => {
  it.each(['queued_offline', 'held_offline', 'waiting_offline'] as const)(
    'names the offline Machine the message waits for (%s)',
    (kind) => {
      const copy = pendingActivationLineCopy(kind, 'Studio Mac');
      expect(copy.text).toContain('Studio Mac');
      expect(copy.detail).not.toBe(copy.text);
    },
  );

  it('names the computer an accepted message is waking', () => {
    expect(pendingActivationLineCopy('waking', 'Studio Mac').text).toBe('Waking Studio Mac…');
  });

  it('tells a stopped Session apart from an unstopped one while the Machine is offline', () => {
    expect(
      pendingActivationLineCopy('held_offline', 'Studio Mac').text,
    ).not.toBe(pendingActivationLineCopy('queued_offline', 'Studio Mac').text);
  });

  it('says a held Session is stopped, never that its reachable Machine was away', () => {
    expect(pendingActivationLineCopy('held', 'Studio Mac').text).toBe('Stopped');
  });

  it('keeps the existing held-offline line', () => {
    expect(pendingActivationLineCopy('held_offline', 'Studio Mac').text).toBe(
      'Stopped · resume once Studio Mac is back',
    );
  });

  it('uses the existing Machine fallback when the name is unavailable', () => {
    expect(pendingActivationLineCopy('queued_offline', getMachineSentenceName(null)).text).toBe('This machine is offline');
  });

  it.each(['queued', 'held', 'waiting', 'failed'] as const)(
    'says no Machine condition once it is reachable (%s)',
    (kind) => {
      expect(pendingActivationLineCopy(kind, 'Studio Mac').text).not.toContain(
        'Studio Mac',
      );
    },
  );

  it('says which computer’s old terminal window to close', () => {
    expect(pendingActivationLineCopy('open_in_older_terminal', 'Studio Mac').text).toBe(
      'This session is still open in a terminal with an older Happier on Studio Mac. Close that window and your message is sent.',
    );
  });

  it('names the owner a guest’s message waits for, and says so plainly without a name', () => {
    expect(pendingActivationLineCopy('waiting_for_owner', 'Studio Mac', undefined, 'Alice Martin').text).toBe(
      'Waits until Alice Martin resumes this session',
    );
    expect(pendingActivationLineCopy('waiting_for_owner', 'Studio Mac').text).toBe(
      'Waits until its owner resumes this session',
    );
  });
});
