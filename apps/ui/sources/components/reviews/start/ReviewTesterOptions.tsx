import * as React from 'react';
import { BROWSER_VIEWPORT_PRESETS } from '@happier-dev/protocol/browser/input/v1';

import { DropdownMenu, type DropdownMenuItem } from '@/components/ui/forms/dropdown/DropdownMenu';
import type { TranslationKey } from '@/text/i18n';
import { t } from '@/text';

import { REVIEW_TRY_IT_DEFAULT_SIZE, REVIEW_TRY_IT_SIZE_IDS, type ReviewTryItSizeId } from './reviewTryItDraft';

const SIZE_NAMES = {
  phone: 'reviewWalkthrough.start.tryIt.phone',
  smallPhone: 'reviewWalkthrough.start.tryIt.smallPhone',
  tablet: 'reviewWalkthrough.start.tryIt.tablet',
  laptop: 'reviewWalkthrough.start.tryIt.laptop',
  desktop: 'reviewWalkthrough.start.tryIt.desktop',
} as const satisfies Readonly<Record<ReviewTryItSizeId, TranslationKey>>;

function describeSizes(sizes: readonly ReviewTryItSizeId[]): string {
  return sizes.length === 1 ? t(SIZE_NAMES[sizes[0]!]) : t('reviewWalkthrough.start.tryIt.sizeCount', { count: sizes.length });
}

/** What one tester tries the app on, for its row's line: "Sonnet 5 · Browser", or the size it was given ("GPT-6 Sol · Phone"). */
export function describeReviewTester(line: string | null | undefined, sizes: readonly ReviewTryItSizeId[]): string {
  const usual = sizes.length === 1 && sizes[0] === REVIEW_TRY_IT_DEFAULT_SIZE;
  return [line, usual ? t('reviewWalkthrough.start.tryIt.browser') : describeSizes(sizes)].filter(Boolean).join(' · ');
}

/** One tester's own browser sizes, in its popover. */
export function ReviewTesterOptions(props: Readonly<{
  testID: string;
  sizes: readonly ReviewTryItSizeId[];
  onSizesChange: (sizes: readonly ReviewTryItSizeId[]) => void;
}>) {
  const [open, setOpen] = React.useState(false);
  const { sizes } = props;
  const items = React.useMemo<readonly DropdownMenuItem[]>(() => REVIEW_TRY_IT_SIZE_IDS.map(id => {
    const { width, height } = BROWSER_VIEWPORT_PRESETS[id];
    return { id, testID: `${props.testID}:${id}`, title: t(SIZE_NAMES[id]), subtitle: `${width} × ${height}`,
      multiSelect: true, checked: sizes.includes(id), keepMenuOpen: true,
      // A tester keeps one size: the last one on can't be taken away.
      disabled: sizes.length === 1 && sizes[0] === id };
  }), [props.testID, sizes]);
  return <DropdownMenu open={open} onOpenChange={setOpen} items={items} closeOnSelect={false}
    itemTrigger={{ title: t('reviewWalkthrough.start.tryIt.browserSizes'), detailFormatter: () => describeSizes(sizes),
      itemProps: { testID: props.testID } }}
    onSelect={id => {
      const size = REVIEW_TRY_IT_SIZE_IDS.find(entry => entry === id);
      if (size) props.onSizesChange(sizes.includes(size) ? sizes.filter(entry => entry !== size) : [...sizes, size]);
    }} />;
}
