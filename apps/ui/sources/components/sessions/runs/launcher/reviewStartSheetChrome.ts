import type { PopoverAnchor } from '@/components/ui/popover';
import { createAnchoredSheetChrome } from '@/modal/components/card/anchoredSheetChrome';
import type { CustomModalChromeCardConfig } from '@/modal/types';
import { t } from '@/text';

/** What the sheet's head names: reviewers, reviewers and testers, or testers alone (Run QA) on their Machine. */
export type ReviewStartSheetHead = Readonly<{ kind: 'review' | 'reviewAndTry' | 'qa'; machine: string | null }>;

/**
 * The Review start is a flow sheet (DESIGN.md → Flow surfaces; Presets & Crews r16 `review-a`, `review-p`): the question
 * head with its dot band over a body that scrolls under it, as tall as the window below its top edge. Open it with
 * `webPlacement: 'top'`. A host's selector hung from its control keeps that anchored placement and its bound.
 */
export function createReviewStartSheetChrome(anchor?: PopoverAnchor, head?: ReviewStartSheetHead): CustomModalChromeCardConfig {
    const sheet = createAnchoredSheetChrome({
        title: t(head?.kind === 'qa' ? 'reviewWalkthrough.start.tryIt.runQa' : 'commandPalette.commands.startReviewRunTitle'),
        subtitle: head?.kind === 'qa' ? t('reviewWalkthrough.start.tryIt.runQaDescription', { machine: head.machine })
            : t(head?.kind === 'reviewAndTry' ? 'reviewWalkthrough.start.tryIt.description' : 'reviewWalkthrough.start.sheetDescription'), anchor });
    return { ...sheet, header: 'question', bodyScroll: 'auto', ...(anchor ? {} : { dimensions: { size: 'md' } }) };
}
