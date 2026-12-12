import { Modal } from '@/modal';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';

import { HappierVoiceMinutesSheet } from './HappierVoiceMinutesSheet';

/**
 * Opens the Happier Voice minutes sheet. Every "Add minutes" (the Voice status card, Dictation's Happier Voice row,
 * the live dock at 0 minutes) calls this one opener, so the Account and the checkout are decided in one place.
 */
export function showHappierVoiceMinutesSheet(
  params: Readonly<{ onResume?: (scope: ServerAccountScope) => void }> = {},
): void {
  const account = captureActiveServerAccountScopeLifetime();
  if (!account) return;
  const { onResume } = params;
  Modal.show({
    component: HappierVoiceMinutesSheet,
    props: {
      account,
      ...(onResume ? { onResume: () => { if (account.isCurrent()) onResume(account.scope); } } : {}),
    },
  });
}
