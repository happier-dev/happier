import type { PopoverAnchor } from '@/components/ui/popover';
import { createAnchoredSheetChrome } from '@/modal/components/card/anchoredSheetChrome';
import type { CustomModalChromeCardConfig } from '@/modal/types';
import { t } from '@/text';

/**
 * The Review start is a flow sheet (DESIGN.md → Flow surfaces; Presets & Crews r16 `review-a`, `review-p`): the question
 * head with its dot band over a body that scrolls under it, as tall as the window below its top edge. Open it with
 * `webPlacement: 'top'`. A host's selector hung from its control keeps that anchored placement and its bound.
 */
export function createReviewStartSheetChrome(anchor?: PopoverAnchor): CustomModalChromeCardConfig {
    const sheet = createAnchoredSheetChrome({ title: t('commandPalette.commands.startReviewRunTitle'),
        subtitle: t('reviewWalkthrough.start.sheetDescription'), anchor });
    return { ...sheet, header: 'question', bodyScroll: 'auto', ...(anchor ? {} : { dimensions: { size: 'md' } }) };
}
