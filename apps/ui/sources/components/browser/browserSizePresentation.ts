import { browserViewportEmulationForSizeV1, BROWSER_VIEWPORT_PRESETS } from '@happier-dev/protocol/browser/input/v1';

import { REVIEW_TRY_IT_SIZE_IDS, REVIEW_TRY_IT_SIZE_NAMES } from '@/components/reviews/start/reviewTryItDraft';
import type { IconName } from '@/components/ui/icons/Icon';
import { t } from '@/text';

/** A browser window of a size, in pixels; a size of one's own can carry the name it was given. */
export type BrowserSize = Readonly<{ name?: string; width: number; height: number }>;

/** The sizes the product offers by name, in the order every list of them keeps. */
export const NAMED_BROWSER_SIZES: readonly BrowserSize[] = REVIEW_TRY_IT_SIZE_IDS.map((id) => {
    const { width, height } = BROWSER_VIEWPORT_PRESETS[id];
    return { width, height };
});

export const browserSizeId = ({ width, height }: BrowserSize): string => `${width}x${height}`;

/** A size the product has a name for: that name, and the device it stands for. */
export function describeNamedBrowserSize(size: BrowserSize): Readonly<{ name: string; icon: IconName }> | null {
    const emulation = browserViewportEmulationForSizeV1(size);
    if (emulation.kind !== 'preset') return null;
    const id = emulation.presetId;
    return { name: t(REVIEW_TRY_IT_SIZE_NAMES[id]), icon: id === 'phone' || id === 'smallPhone' ? 'device-mobile' : id === 'tablet' ? 'device-tablet' : 'browsers' };
}

/** "Phone" and its "412 px"; a size without a name is its two sides. */
export function describeBrowserSize(size: BrowserSize): Readonly<{ name: string; width: string | null; icon: IconName }> {
    const named = describeNamedBrowserSize(size);
    if (named === null) return { name: `${size.width} × ${size.height}`, width: null, icon: 'browsers' };
    return { ...named, width: t('reviewWalkthrough.detail.tryIt.width', { width: size.width }) };
}
