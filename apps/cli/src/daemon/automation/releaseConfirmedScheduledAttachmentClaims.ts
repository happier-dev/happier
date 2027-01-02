import type {
  ComposerAttachmentStageHandleV1, ScheduledAttachmentClaimantV1,
} from '@happier-dev/protocol/runtime/input/composerContentV1';
import type { ComposerMediaStageStore } from '@/transfers/staging/composerMediaStageStore';
import { logAutomationWarn } from './automationTelemetry';

export async function releaseConfirmedScheduledAttachmentClaims(
  stages: ComposerMediaStageStore,
  claimant: ScheduledAttachmentClaimantV1,
  handles: readonly ComposerAttachmentStageHandleV1[],
): Promise<void> {
  const confirmation = { status: 'removed' as const, ...claimant };
  for (const handle of handles) {
    try {
      const result = await stages.releaseScheduledAttachment({ handle, claimant, confirmation });
      if (result.status === 'unavailable' && result.reason !== 'notFound') {
        logAutomationWarn('Scheduled attachment claim could not be released', new Error(result.reason));
      }
    } catch (error) {
      logAutomationWarn('Scheduled attachment claim could not be released', error);
    }
  }
}
