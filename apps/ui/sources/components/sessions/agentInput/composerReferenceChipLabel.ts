import { readComposerReferenceChipLabelV1 } from '@happier-dev/protocol/runtime/input/inlineReferenceTokenV1';

import { t } from '@/text';

/**
 * What an inline reference chip reads: the reference's own label, else the label its token
 * carries, else the reference's opaque identity. The live composer and its static picture both
 * name a chip through this one rule.
 */
export function resolveComposerReferenceChipLabel(
  reference: Readonly<{
    ref: string;
    token: string;
    label?: string;
  }>,
): string {
  return readComposerReferenceChipLabelV1(reference) ?? t('common.unavailable');
}
