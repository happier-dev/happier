import type { PopoverAnchor } from '@/components/ui/popover';
import { createAnchoredSheetChrome } from '@/modal/components/card/anchoredSheetChrome';
import type { CustomModalChromeCardConfig } from '@/modal/types';
import { t } from '@/text';
import { keepHyphenatedNameTogether } from '@/utils/sessions/machineDisplayNames';

/** What the sheet's head names: reviewers, reviewers and testers, or testers alone on their Machine (Run QA, or going through the whole app). */
export type ReviewStartSheetHead = Readonly<{ kind: 'review' | 'reviewAndTry' | 'qa' | 'app' | 'document'; machine: string | null }>;

/** What the start is called and does, following its steps; the sheet's head and the pane's lead both say it. */
export function reviewStartHeadWords(head?: ReviewStartSheetHead): Readonly<{ title: string; description: string }> {
    const machine = head?.machine ? keepHyphenatedNameTogether(head.machine) : null;
    if (head?.kind === 'qa') return { title: t('reviewWalkthrough.start.tryIt.runQa'),
        description: t('reviewWalkthrough.start.tryIt.runQaDescription', { machine }) };
    if (head?.kind === 'app') return { title: t('appMap.startTitle'), description: t('appMap.startLine', { machine }) };
    if (head?.kind === 'document') return { title: t('documentReview.have'), description: t('documentReview.startHint') };
    return { title: t('commandPalette.commands.startReviewRunTitle'),
        description: t(head?.kind === 'reviewAndTry' ? 'reviewWalkthrough.start.tryIt.description' : 'reviewWalkthrough.start.sheetDescription') };
}

/**
 * The Review start is a flow sheet (DESIGN.md → Flow surfaces; Presets & Crews r16 `review-a`, `review-p`): the question
 * head with its dot band over a body that scrolls under it, as tall as the window below its top edge. Open it with
 * `webPlacement: 'top'`. A host's selector hung from its control keeps that anchored placement and its bound.
 */
export function createReviewStartSheetChrome(anchor?: PopoverAnchor, head?: ReviewStartSheetHead): CustomModalChromeCardConfig {
    const { title, description } = reviewStartHeadWords(head);
    const sheet = createAnchoredSheetChrome({ title, subtitle: description, anchor });
    return { ...sheet, header: 'question', bodyScroll: 'auto', ...(anchor ? {} : { dimensions: { size: 'md' } }) };
}
