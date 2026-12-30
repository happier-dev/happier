import type { ReactElement, ReactNode } from 'react';
import { View } from 'react-native';
import { resolveHappierUiPalette, useHappierUiTheme, useOptionalHappierUiPalette } from '../../environment/context.js';
import { HAPPIER_SPACE_STEPS } from '../../environment/spacing.js';
import { HAPPIER_PAGE_METRICS } from '../layout/pageMetrics.js';
import { HappierWidgetFrame } from '../layout/WidgetFrame.js';
import type { HappierPortableStyle } from '../portableTypes.js';
import { HappierText } from '../text/Text.js';

/** A cover's width ÷ height when the caller states none: the Store's listing cover band (lab ssc, 16:10). */
const DEFAULT_COVER_ASPECT_RATIO = 16 / 10;

export type HappierStoreListingCardProps = Readonly<{
  /** A string is drawn as the card's title; an element (a link to the listing) is drawn as-is. */
  title: ReactNode;
  /** Who published it and what it is ("Ana Ruiz · Design template"), under the title; an element is drawn as-is. */
  byline?: ReactNode;
  summary?: string | null;
  /** The cover picture, drawn by the host (an app image, a server-rendered `img`) to fill the band. */
  cover?: ReactNode;
  /** The cover's width ÷ height. */
  coverAspectRatio?: number;
  /** Without a cover: the item's mark beside its title. */
  mark?: ReactNode;
  /** The foot's quiet facts: its start ("1.2k uses", "New") and its end ("214 likes", or a drawn count). */
  factsStart?: string | null;
  factsEnd?: ReactNode;
  testID?: string;
}>;

/**
 * One Store listing as the Store shows it (lab sharing-store-client-review-1205: the Publish preview, a creator's
 * "Published in Store"): the cover band, the title, the byline, two lines of summary and the adoption facts. It lays
 * out by flex, so a page that cannot measure (the server's profile render) draws it whole. It opens nothing itself:
 * a caller that leads somewhere passes a linked title. The Store's own catalogue grid keeps its measured cards.
 */
export function HappierStoreListingCard(props: HappierStoreListingCardProps): ReactElement {
  const theme = useHappierUiTheme();
  const palette = useOptionalHappierUiPalette(theme) ?? resolveHappierUiPalette(theme);
  const ratio = props.coverAspectRatio ?? DEFAULT_COVER_ASPECT_RATIO;
  const covered = props.cover !== undefined && props.cover !== null;
  const testID = props.testID ?? 'store-listing-card';
  const hasFacts = Boolean(props.factsStart || props.factsEnd);
  // The band stands over the frame's top, inside its edge, as a catalogue card's preview does; the frame's own top
  // padding holds the band's room as a share of the card's width, so the band needs no measurement.
  return (
    <View style={cardStyle} testID={testID}>
      <HappierWidgetFrame
        frameStyle="card"
        placement="board"
        anatomy={covered ? 'previewItem' : 'item'}
        cardStyle={[frameStyle, { backgroundColor: palette.sheet, borderColor: palette.sheetBorder },
          covered ? { paddingTop: `${100 / ratio}%` } : null]}
        mark={covered ? undefined : props.mark}
        title={props.title}
        source={props.byline || props.summary ? (
          <View style={sourceStyle}>
            {typeof props.byline === 'string' && props.byline ? <HappierText variant="meta" tone="muted" numberOfLines={1} testID={`${testID}:byline`}>{props.byline}</HappierText> : props.byline}
            {props.summary ? <HappierText variant="body" tone="secondary" numberOfLines={2} testID={`${testID}:summary`}>{props.summary}</HappierText> : null}
          </View>
        ) : undefined}
        facts={hasFacts ? (
          <View style={factsStyle} testID={`${testID}:facts`}>
            {props.factsStart ? <HappierText variant="meta" tone="muted" numberOfLines={1} tabularNumbers style={shrinkStyle}>{props.factsStart}</HappierText> : null}
            {typeof props.factsEnd === 'string' && props.factsEnd ? <HappierText variant="meta" tone="muted" numberOfLines={1} tabularNumbers style={endStyle}>{props.factsEnd}</HappierText>
              : props.factsEnd ? <View style={endStyle}>{props.factsEnd}</View> : null}
          </View>
        ) : null}
        testID={`${testID}:frame`}
      />
      {covered ? (
        <View pointerEvents="none" style={[coverStyle, { aspectRatio: ratio, borderBottomColor: palette.rowDivider }]} testID={`${testID}:cover`}>
          <View style={fillStyle}>{props.cover}</View>
        </View>
      ) : null}
    </View>
  );
}

const EDGE = 1;
const cardStyle: HappierPortableStyle = { minWidth: 0, flexGrow: 1, position: 'relative' };
const coverStyle: HappierPortableStyle = {
  position: 'absolute',
  top: EDGE,
  left: EDGE,
  right: EDGE,
  overflow: 'hidden',
  borderTopLeftRadius: HAPPIER_PAGE_METRICS.sheetRadiusPx - EDGE,
  borderTopRightRadius: HAPPIER_PAGE_METRICS.sheetRadiusPx - EDGE,
  borderBottomWidth: 1,
};
const fillStyle: HappierPortableStyle = { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0 };
const frameStyle: HappierPortableStyle = { borderWidth: EDGE, borderRadius: HAPPIER_PAGE_METRICS.sheetRadiusPx, flexGrow: 1 };
const sourceStyle: HappierPortableStyle = { gap: HAPPIER_SPACE_STEPS.s4, minWidth: 0 };
const factsStyle: HappierPortableStyle = { flexDirection: 'row', alignItems: 'baseline', gap: HAPPIER_SPACE_STEPS.s8, flexGrow: 1, minWidth: 0 };
const shrinkStyle: HappierPortableStyle = { flexShrink: 1, minWidth: 0 };
const endStyle: HappierPortableStyle = { marginLeft: 'auto', flexShrink: 0 };
