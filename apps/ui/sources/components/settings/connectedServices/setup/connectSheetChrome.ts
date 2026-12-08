import type { CustomModalChromeCardConfig } from '@/modal/types';

/**
 * The Connect sheet's one presentation (owner O4, 2026-11-18; flow sheet, FLOW-GRAMMAR-DECISIONS-1203): a flow
 * sheet whose head is the service's mark over the question, one width for every step, top-placed on the web and a
 * bounded bottom sheet on a phone, whichever control opened it. Decided here for the presenter and the heading alike.
 */
export function createConnectSheetChrome(input: Pick<CustomModalChromeCardConfig, 'title' | 'subtitle' | 'testID'>): CustomModalChromeCardConfig {
    return {
        kind: 'card',
        header: 'question',
        // It hangs over whatever the page shows, so its glass takes the picture-safe coat.
        material: 'overContent',
        phonePresentation: 'sheet',
        testID: input.testID,
        title: input.title,
        ...(input.subtitle ? { subtitle: input.subtitle } : {}),
        scrollHost: 'bounded',
        bodyScroll: 'none',
        dimensions: { size: 'md' },
    };
}
