import type { SessionInputHeldCauseV1 } from '@happier-dev/protocol/sessions/metadata/sessionExplicitStopV1';

import { t } from '@/text';

import type { PendingActivationBannerPresentation } from './resolvePendingActivationBanner';

/** A held Session's body names whose Stop holds it. */
const HELD_BODY = {
  held_by_person: () => t('session.pendingActivation.held.body'),
  held_by_manager: () => t('session.pendingActivation.held.managerBody'),
} satisfies Record<SessionInputHeldCauseV1, () => string>;

/**
 * The words the composer's status line says for queued input waiting on this Session to start
 * (`resolvePendingActivationBanner` decides the kind and action). The line names the Machine
 * while offline and when a held message can resume.
 */
export function pendingActivationLineCopy(
  kind: PendingActivationBannerPresentation['kind'],
  machine: string,
  primaryAction: PendingActivationBannerPresentation['primaryAction'] = null,
  holdCause: SessionInputHeldCauseV1 = 'held_by_person',
  /** The Session owner's name, or null while this device has none. */
  owner: string | null = null,
): Readonly<{ text: string; detail: string }> {
  switch (kind) {
    case 'queued_offline':
      return {
        text: t('session.pendingActivation.queued_offline.title', { machine }),
        detail: t('session.pendingActivation.queued_offline.body'),
      };
    case 'held_offline':
      return {
        text: t('session.pendingActivation.held_offline.title', { machine }),
        detail: t('session.pendingActivation.held_offline.body', { machine }),
      };
    case 'waiting_offline':
      return {
        text: t('session.pendingActivation.waiting_offline.title', { machine }),
        detail: t('session.pendingActivation.waiting_offline.body', { machine }),
      };
    case 'queued':
      return {
        text: t('session.pendingActivation.queued.title'),
        detail: t('session.pendingActivation.queued.body'),
      };
    case 'held':
      return {
        text: primaryAction === 'resume'
          ? t('session.pendingActivation.held.machineBackTitle', { machine })
          : t('session.pendingActivation.held.title'),
        detail: HELD_BODY[holdCause](),
      };
    case 'waiting_for_owner':
      return {
        text: t('session.pendingActivation.waiting_for_owner.title', { owner }),
        detail: t('session.pendingActivation.waiting_for_owner.body'),
      };
    case 'waiting':
      return {
        text: t('session.pendingActivation.waiting.title'),
        detail: t('session.pendingActivation.waiting.body'),
      };
    case 'failed':
      return {
        text: t('session.pendingActivation.failed.title'),
        detail: t('session.pendingActivation.failed.body'),
      };
  }
}
