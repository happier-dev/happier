import { Modal } from '@/modal';

import { HappierVoiceMinutesSheet } from './HappierVoiceMinutesSheet';

/** Opens the read-only balance; the balance resource owns the active Account. */
export function showHappierVoiceMinutesSheet(): void {
  Modal.show({ component: HappierVoiceMinutesSheet, props: {} });
}
