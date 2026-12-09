import { Modal } from '@/modal';
import { storage } from '@/sync/domains/state/storage';

import { HappierVoiceMinutesSheet } from './HappierVoiceMinutesSheet';

/**
 * Opens the Happier Voice minutes sheet. Every "Add minutes" (the Voice status card, Dictation's Happier Voice row,
 * the live dock at 0 minutes) calls this one opener, so the Account and the checkout are decided in one place.
 */
export function showHappierVoiceMinutesSheet(
  params: Readonly<{ onResume?: () => void }> = {},
): void {
  Modal.show({
    component: HappierVoiceMinutesSheet,
    props: {
      accountId: storage.getState().profile.id,
      ...(params.onResume ? { onResume: params.onResume } : {}),
    },
  });
}
