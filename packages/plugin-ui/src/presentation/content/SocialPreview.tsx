import { useState, type ReactElement, type ReactNode } from 'react';
import { View } from 'react-native';
import { Circle, Path } from 'react-native-svg';

import type { HappierUiTheme } from '../../environment/types.js';
import {
  useOptionalHappierUiLocalization,
  useOptionalHappierUiTypography,
} from '../../environment/context.js';
import { HappierDecorativeSvg as Svg } from './DecorativeSvg.js';
import { HappierPressable } from '../interaction/Pressable.js';
import { happierFocusRingStyle } from '../interaction/focusVisible.js';
import { HappierText } from '../text/Text.js';
import { resolveHappierTypeRoleStyle } from '../text/typeRole.js';
import type { HappierPortableStyle } from '../portableTypes.js';

/** The networks a shared link unfurls on; each draws the same page tags in its own card. */
export type HappierSocialNetwork =
  | 'x'
  | 'linkedin'
  | 'bluesky'
  | 'instagram'
  | 'facebook'
  | 'threads'
  | 'mastodon'
  | 'devto';

/** What a page sends when it is shared (its og:/twitter: tags as read), never a guess at what a network adds. */
export type HappierSocialCard = Readonly<{
  /** The host the network shows ("lumen.dev"). */
  domain: string;
  title?: string;
  description?: string;
  /** The page's own card image at its 1.91:1 frame; absent, the card reads as type on the page's paper. */
  image?: ReactNode;
}>;

export type HappierSocialCardPreviewProps = Readonly<{
  theme: HappierUiTheme;
  card: HappierSocialCard;
  /** `bare`: the small link summary a page without a card gets. `rich`: the large card. */
  form: 'bare' | 'rich';
  network?: HappierSocialNetwork;
  /** One quiet line under the card naming where it was read ("Card read from /changelog/1-42 by SEO, today 11:42"). */
  source?: ReactNode;
  testID?: string;
}>;

const CARD_RADIUS = 12;
const BARE_THUMB = 76;

function useRoles(theme: HappierUiTheme) {
  const typography = useOptionalHappierUiTypography();
  const role = (
    name: 'body' | 'meta' | 'micro',
    emphasis?: 'medium' | 'semiBold',
  ) => resolveHappierTypeRoleStyle(name, theme, typography, emphasis);
  return {
    body: { ...role('body'), color: theme.colors.text },
    meta: { ...role('meta'), color: theme.colors.mutedText },
    metaStrong: { ...role('meta', 'semiBold'), color: theme.colors.text },
    micro: { ...role('micro'), color: theme.colors.mutedText },
    microStrong: { ...role('micro', 'semiBold'), color: theme.colors.text },
  };
}

/** A hairline drawn inside an image's edge, so a light or dark picture keeps its frame on any paper. */
function InnerOutline(
  props: Readonly<{ theme: HappierUiTheme; radius: number }>,
) {
  return (
    <View
      pointerEvents="none"
      style={{
        position: 'absolute',
        left: 0,
        right: 0,
        top: 0,
        bottom: 0,
        borderRadius: props.radius,
        borderWidth: 1,
        borderColor: props.theme.colors.divider,
      }}
    />
  );
}

function LinkGlyph(props: Readonly<{ color: string }>) {
  return (
    <Svg width={20} height={20} viewBox="0 0 20 20">
      <Path
        d="M8.5 11.5a3 3 0 0 0 4.2 0l2.6-2.6a3 3 0 0 0-4.2-4.2l-.9.9M11.5 8.5a3 3 0 0 0-4.2 0l-2.6 2.6a3 3 0 0 0 4.2 4.2l.9-.9"
        stroke={props.color}
        strokeWidth={1.5}
        fill="none"
        strokeLinecap="round"
      />
    </Svg>
  );
}

/**
 * How a shared link unfurls: the bare summary a page without a card gets, or the large card its tags make, in the
 * network's own anatomy. The audit's "how a share looks" and a post's link read through this one card.
 */
export function HappierSocialCardPreview(
  props: HappierSocialCardPreviewProps,
): ReactElement {
  const { theme, card } = props;
  const roles = useRoles(theme);
  const localization = useOptionalHappierUiLocalization();
  const network = props.network ?? 'x';
  const from = (
    localization?.translate('happier.plugin-ui.social.from', 'From {domain}') ??
    'From {domain}'
  ).replace('{domain}', card.domain);
  const source = props.source ? (
    <View style={{ marginTop: 6 }}>
      {typeof props.source === 'string' ? (
        <HappierText style={roles.micro}>{props.source}</HappierText>
      ) : (
        props.source
      )}
    </View>
  ) : null;
  if (network === 'instagram') {
    // Instagram unfurls no card and a caption link is plain text there: the bare summary, and one line that says so.
    const untappable =
      localization?.translate(
        'happier.plugin-ui.social.untappable',
        'Links in captions can\u2019t be tapped on Instagram.',
      ) ?? 'Links in captions can\u2019t be tapped on Instagram.';
    return (
      <View testID={props.testID} style={{ alignSelf: 'stretch' }}>
        <HappierSocialCardPreview theme={theme} card={card} form="bare" />
        <HappierText
          testID={props.testID ? `${props.testID}-untappable` : undefined}
          style={{ ...roles.micro, marginTop: 6 }}
        >
          {untappable}
        </HappierText>
        {source}
      </View>
    );
  }
  if (props.form === 'bare') {
    return (
      <View testID={props.testID} style={{ alignSelf: 'stretch' }}>
        <View
          testID={props.testID ? `${props.testID}-bare` : undefined}
          style={{
            flexDirection: 'row',
            alignItems: 'stretch',
            borderRadius: CARD_RADIUS,
            borderWidth: 1,
            borderColor: theme.colors.divider,
            overflow: 'hidden',
          }}
        >
          <View
            style={{
              width: BARE_THUMB,
              height: BARE_THUMB,
              alignItems: 'center',
              justifyContent: 'center',
              backgroundColor: theme.colors.control,
              borderRightWidth: 1,
              borderRightColor: theme.colors.divider,
            }}
          >
            <LinkGlyph color={theme.colors.mutedText} />
          </View>
          <View
            style={{
              flex: 1,
              minWidth: 0,
              justifyContent: 'center',
              paddingHorizontal: 12,
              gap: 2,
            }}
          >
            <HappierText style={roles.meta} numberOfLines={1}>
              {card.domain}
            </HappierText>
            {card.title ? (
              <HappierText style={roles.body} numberOfLines={1}>
                {card.title}
              </HappierText>
            ) : null}
          </View>
        </View>
        {source}
      </View>
    );
  }
  // The card's picture: the page's own image, or its title set on the page's paper when it sends none.
  const picture = (
    <View
      testID={props.testID ? `${props.testID}-image` : undefined}
      style={{
        aspectRatio: 1200 / 630,
        width: '100%',
        borderRadius: network === 'x' ? CARD_RADIUS : 0,
        overflow: 'hidden',
        backgroundColor: theme.colors.control,
        justifyContent: 'flex-end',
      }}
    >
      {card.image ??
        (card.title ? (
          <HappierText
            style={{ ...roles.metaStrong, padding: 16 }}
            numberOfLines={3}
          >
            {card.title}
          </HappierText>
        ) : null)}
      {network === 'x' ? (
        <InnerOutline theme={theme} radius={CARD_RADIUS} />
      ) : null}
    </View>
  );
  if (network === 'x') {
    return (
      <View testID={props.testID} style={{ alignSelf: 'stretch' }}>
        {picture}
        <HappierText style={{ ...roles.meta, marginTop: 4 }} numberOfLines={1}>
          {from}
        </HappierText>
        {source}
      </View>
    );
  }
  // LinkedIn, Bluesky, Mastodon, Facebook, Threads and DEV frame the picture and its words in one bordered card;
  // Bluesky and Mastodon also carry the page's description.
  const describes = network === 'bluesky' || network === 'mastodon';
  return (
    <View testID={props.testID} style={{ alignSelf: 'stretch' }}>
      <View
        style={{
          borderRadius: CARD_RADIUS,
          borderWidth: 1,
          borderColor: theme.colors.divider,
          overflow: 'hidden',
        }}
      >
        {picture}
        <View
          style={{
            paddingHorizontal: 12,
            paddingVertical: 10,
            gap: 2,
            borderTopWidth: 1,
            borderTopColor: theme.colors.divider,
          }}
        >
          {card.title ? (
            <HappierText style={roles.metaStrong} numberOfLines={2}>
              {card.title}
            </HappierText>
          ) : null}
          {describes && card.description ? (
            <HappierText style={roles.meta} numberOfLines={2}>
              {card.description}
            </HappierText>
          ) : null}
          <HappierText style={roles.micro} numberOfLines={1}>
            {card.domain}
          </HappierText>
        </View>
      </View>
      {source}
    </View>
  );
}

/** One attachment as the person reviews it: its picture when the host can show one, its name otherwise. */
export type HappierSocialPostMedia = Readonly<{
  name: string;
  kind: 'image' | 'video';
  altText?: string;
  /** A video's length as read ("0:24"); absent when nothing measured it. */
  duration?: string;
  /** The attachment's picture (a host image or a frame); absent, the tile names the file. */
  preview?: ReactNode;
  /** Where it came from ("Happier Design"), read quietly beside its alt text. */
  source?: string;
  /**
   * The frame the network shows it in: `landscape` 16:9, `square` 1:1 (an Instagram feed post or carousel slide),
   * `portrait` 4:5, `reel` 9:16. Absent, the thread's network decides (square on Instagram, landscape elsewhere).
   */
  frame?: HappierSocialMediaFrame;
}>;

export type HappierSocialMediaFrame = 'landscape' | 'square' | 'portrait' | 'reel';

const FRAME_RATIO: Readonly<Record<HappierSocialMediaFrame, number>> = {
  landscape: 16 / 9,
  square: 1,
  portrait: 4 / 5,
  reel: 9 / 16,
};
/** Upright frames sit narrower at rest so a thread keeps its rhythm; a phone sets every frame full width. */
const FRAME_WIDTH: Readonly<Record<HappierSocialMediaFrame, number>> = {
  landscape: 240,
  square: 200,
  portrait: 180,
  reel: 150,
};

export type HappierSocialPostPart = Readonly<{
  text: string;
  media?: readonly HappierSocialPostMedia[];
  /** The part's link card, usually a `HappierSocialCardPreview`. */
  card?: ReactNode;
}>;

export type HappierSocialThreadPreviewProps = Readonly<{
  theme: HappierUiTheme;
  /**
   * Who posts it. Absent when the reviewer's context already names the account (an approval's title and facts):
   * the rail then marks each part with a quiet node and the parts carry no attribution line of their own.
   */
  author?: Readonly<{ name: string; handle?: string; mark?: ReactNode }>;
  /** A quiet reading after the handle ("2m", "Tomorrow 9:00"). */
  meta?: string;
  parts: readonly HappierSocialPostPart[];
  /**
   * The network's own limit and the publisher's own count in its unit (X weighted characters, Bluesky graphemes);
   * each part then carries its live counter. The caller passes the count that decides `too_long`, never a second one.
   */
  length?: Readonly<{ max: number; measure: (text: string) => number }>;
  /** `phone` sets media at full width. */
  narrow?: boolean;
  /** The network the thread goes out on; it sets each attachment's default frame. */
  network?: HappierSocialNetwork;
  testID?: string;
}>;

const RAIL = 28;
const SPINE = 2;
const RING = 14;
/** A counter turns amber once a part passes this share of its limit, rose past the limit. */
const NEAR_LIMIT = 0.9;

function CountRing(
  props: Readonly<{
    theme: HappierUiTheme;
    count: number;
    max: number;
    ink: string;
  }>,
) {
  const r = 5.5;
  const circumference = 2 * Math.PI * r;
  const filled = Math.min(1, props.count / props.max) * circumference;
  return (
    <Svg width={RING} height={RING} viewBox="0 0 14 14">
      <Circle
        cx={7}
        cy={7}
        r={r}
        stroke={props.theme.colors.divider}
        strokeWidth={1.5}
        fill="none"
      />
      <Circle
        cx={7}
        cy={7}
        r={r}
        stroke={props.ink}
        strokeWidth={1.5}
        fill="none"
        strokeLinecap="round"
        strokeDasharray={[filled, circumference]}
        transform="rotate(-90 7 7)"
      />
    </Svg>
  );
}

function PlayGlyph(props: Readonly<{ theme: HappierUiTheme }>) {
  return (
    <View
      style={{
        width: 36,
        height: 36,
        borderRadius: 18,
        alignItems: 'center',
        justifyContent: 'center',
        // accent/onAccent is the theme's contrast pair in both schemes; the scrim's ink is not (dark on dark there).
        backgroundColor: props.theme.colors.accent,
      }}
    >
      <Svg width={12} height={12} viewBox="0 0 12 12">
        <Path d="M3 1.5v9l7.5-4.5z" fill={props.theme.colors.onAccent} />
      </Svg>
    </View>
  );
}

function MediaTile(
  props: Readonly<{
    theme: HappierUiTheme;
    media: HappierSocialPostMedia;
    frame: HappierSocialMediaFrame;
    narrow?: boolean;
    testID?: string;
  }>,
) {
  const { theme, media, frame } = props;
  const roles = useRoles(theme);
  return (
    <View
      testID={props.testID}
      {...{ dataSet: { frame } }}
      style={{
        width: props.narrow ? '100%' : FRAME_WIDTH[frame],
        maxWidth: '100%',
        aspectRatio: FRAME_RATIO[frame],
        borderRadius: CARD_RADIUS,
        overflow: 'hidden',
        backgroundColor: theme.colors.control,
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      {media.preview ?? (
        // No picture: the file's name, under the play glyph for a video so the two never overlap.
        <View style={{ alignItems: 'center', gap: 8 }}>
          {media.kind === 'video' ? <PlayGlyph theme={theme} /> : null}
          <HappierText
            style={{ ...roles.micro, paddingHorizontal: 12, textAlign: 'center' }}
            numberOfLines={2}
          >
            {media.name}
          </HappierText>
        </View>
      )}
      {media.kind === 'video' && media.preview ? (
        <View
          pointerEvents="none"
          style={{
            position: 'absolute',
            left: 0,
            right: 0,
            top: 0,
            bottom: 0,
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <PlayGlyph theme={theme} />
        </View>
      ) : null}
      {media.kind === 'video' && media.duration ? (
        <View
          testID={props.testID ? `${props.testID}-duration` : undefined}
          style={{
            position: 'absolute',
            right: 8,
            bottom: 8,
            paddingHorizontal: 5,
            paddingVertical: 1,
            borderRadius: 4,
            backgroundColor: theme.colors.accent,
          }}
        >
          <HappierText
            style={{ ...roles.micro, color: theme.colors.onAccent }}
            tabularNumbers
          >
            {media.duration}
          </HappierText>
        </View>
      ) : null}
      <InnerOutline theme={theme} radius={CARD_RADIUS} />
    </View>
  );
}

function AltLine(
  props: Readonly<{
    theme: HappierUiTheme;
    media: HappierSocialPostMedia;
    testID?: string;
  }>,
) {
  const { theme, media } = props;
  const roles = useRoles(theme);
  const localization = useOptionalHappierUiLocalization();
  const described = Boolean(media.altText?.trim());
  const missing =
    localization?.translate(
      'happier.plugin-ui.social.altMissing',
      'No alt text',
    ) ?? 'No alt text';
  return (
    <View
      testID={props.testID}
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
        marginTop: 6,
        minWidth: 0,
      }}
    >
      <View
        testID={
          props.testID
            ? `${props.testID}-${described ? 'described' : 'missing'}`
            : undefined
        }
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: 4,
          paddingHorizontal: 4,
          paddingVertical: 1,
          borderRadius: 4,
          borderWidth: 1,
          borderColor: theme.colors.divider,
        }}
      >
        <View
          style={{
            width: 5,
            height: 5,
            borderRadius: 3,
            backgroundColor: described
              ? theme.colors.success
              : theme.colors.warning,
          }}
        />
        <HappierText
          style={{
            ...roles.microStrong,
            color: described ? theme.colors.text : theme.colors.attention,
          }}
        >
          ALT
        </HappierText>
      </View>
      <HappierText
        style={{ ...roles.micro, flex: 1, minWidth: 0 }}
        numberOfLines={1}
      >
        {described ? media.altText : missing}
      </HappierText>
      {media.source ? (
        <HappierText style={roles.micro} numberOfLines={1}>
          {media.source}
        </HappierText>
      ) : null}
      <HappierText
        style={{ ...roles.micro, fontFamily: theme.typography.code.fontFamily }}
        numberOfLines={1}
      >
        {media.name}
      </HappierText>
    </View>
  );
}

function AttachmentPreview({ theme, media, network, narrow, partId }: Readonly<{
  theme: HappierUiTheme;
  media: readonly HappierSocialPostMedia[];
  network?: HappierSocialNetwork;
  narrow?: boolean;
  partId?: string;
}>) {
  const [index, setIndex] = useState(0);
  const localization = useOptionalHappierUiLocalization();
  const roles = useRoles(theme);
  const multipleImages = media.length > 1 && media.every(entry => entry.kind === 'image');
  const grid = multipleImages && network === 'x';
  const layout = grid ? 'grid' : multipleImages && network === 'linkedin' ? 'carousel' : media.length > 1 && network === 'instagram' ? 'paged' : 'stack';
  const defaultFrame = layout === 'paged' ? 'portrait'
    : network === 'instagram' && media[0]?.kind === 'video' ? 'reel'
    : network === 'instagram' || grid ? 'square' : 'landscape';
  const paged = layout === 'paged' || layout === 'carousel';
  const active = Math.min(index, media.length - 1);
  const entries = paged ? [[media[active]!, active] as const] : media.map((entry, slot) => [entry, slot] as const);
  return (
    <View testID={partId ? `${partId}-attachments` : undefined} {...{ dataSet: { layout } }}
      style={grid ? { flexDirection: 'row', flexWrap: 'wrap', columnGap: 6 } : undefined}>
      {entries.map(([entry, mediaIndex]) => (
        <View key={`${entry.name}:${mediaIndex}`} style={{ marginTop: 8, ...(grid ? { flexBasis: '47%', minWidth: 0 } : {}) }}>
          <MediaTile theme={theme} media={entry} narrow={narrow || grid}
            frame={entry.frame ?? defaultFrame}
            testID={partId ? `${partId}-media-${mediaIndex}` : undefined} />
          <AltLine theme={theme} media={entry} testID={partId ? `${partId}-alt-${mediaIndex}` : undefined} />
        </View>
      ))}
      {paged ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, marginTop: 8 }}>
          {([-1, 1] as const).map(direction => {
            const previous = direction === -1;
            const label = previous
              ? multipleImages
                ? localization?.translate('happier.plugin-ui.social.previousImage', 'Previous image') ?? 'Previous image'
                : localization?.translate('happier.plugin-ui.social.previousMedia', 'Previous') ?? 'Previous'
              : multipleImages
                ? localization?.translate('happier.plugin-ui.social.nextImage', 'Next image') ?? 'Next image'
                : localization?.translate('happier.plugin-ui.social.nextMedia', 'Next') ?? 'Next';
            return (
              <HappierPressable key={direction} accessibilityRole="button" accessibilityLabel={label}
                disabled={active + direction < 0 || active + direction >= media.length} onPress={() => setIndex(active + direction)}
                style={({ focused, disabled }) => ({ borderRadius: 4, padding: 6, opacity: disabled ? 0.4 : 1,
                  ...happierFocusRingStyle({ visible: focused, color: theme.colors.accent }) })}>
                <HappierText style={roles.metaStrong}>{previous ? '‹' : '›'}</HappierText>
              </HappierPressable>
            );
          })}
          <HappierText style={roles.meta} tabularNumbers>{`${active + 1} / ${media.length}`}</HappierText>
        </View>
      ) : null}
    </View>
  );
}

/**
 * A post or thread exactly as it goes out: one rail of faces joined by a continuous spine, each part with its live
 * counter in the network's unit, its media with alt-text state, and its link card. The Session approval card, the
 * Social queue's detail and the audit's share comparison show posts through this one preview.
 */
export function HappierSocialThreadPreview(
  props: HappierSocialThreadPreviewProps,
): ReactElement {
  const { theme, author, parts, length } = props;
  const roles = useRoles(theme);
  const localization = useOptionalHappierUiLocalization();
  const face = !author ? (
    <View style={{ height: RAIL / 2, justifyContent: 'center' }}>
      <View style={{ width: 8, height: 8, borderRadius: 4, borderWidth: SPINE, borderColor: theme.colors.divider }} />
    </View>
  ) : author.mark ?? (
    <View
      style={{
        width: RAIL,
        height: RAIL,
        borderRadius: RAIL / 2,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: theme.colors.text,
      }}
    >
      <HappierText style={{ ...roles.microStrong, color: theme.colors.canvas }}>
        {author.name.slice(0, 1).toUpperCase()}
      </HappierText>
    </View>
  );
  const ofLabel =
    localization?.translate(
      'happier.plugin-ui.social.lengthOf',
      '{count} of {max}',
    ) ?? '{count} of {max}';
  return (
    <View testID={props.testID} role="list">
      {parts.map((part, index) => {
        const more = index < parts.length - 1;
        const count = length
          ? length.measure(part.text)
          : null;
        const ink =
          count === null || !length
            ? theme.colors.mutedText
            : count > length.max
              ? theme.colors.danger
              : count > length.max * NEAR_LIMIT
                ? theme.colors.attention
                : theme.colors.mutedText;
        const partId = props.testID
          ? `${props.testID}-part-${index}`
          : undefined;
        return (
          <View
            key={index}
            testID={partId}
            role="listitem"
            style={{ flexDirection: 'row', gap: 10 }}
          >
            <View style={{ width: RAIL, alignItems: 'center' }}>
              {face}
              {more ? (
                <View
                  testID={partId ? `${partId}-spine` : undefined}
                  style={{
                    flex: 1,
                    width: SPINE,
                    marginTop: 4,
                    borderRadius: 1,
                    backgroundColor: theme.colors.divider,
                  }}
                />
              ) : null}
            </View>
            <View
              style={{ flex: 1, minWidth: 0, paddingBottom: more ? 16 : 0 }}
            >
              <View
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: 6,
                  minHeight: RAIL / 2,
                }}
              >
                {author ? (
                  <HappierText style={roles.metaStrong} numberOfLines={1}>
                    {author.name}
                  </HappierText>
                ) : null}
                {author?.handle || props.meta ? (
                  <HappierText
                    style={{ ...roles.meta, flexShrink: 1 }}
                    numberOfLines={1}
                  >
                    {[author?.handle, props.meta].filter(Boolean).join(' · ')}
                  </HappierText>
                ) : null}
                <View style={{ flex: 1 }} />
                {count !== null && length ? (
                  <View
                    testID={partId ? `${partId}-count` : undefined}
                    accessibilityLabel={ofLabel
                      .replace('{count}', String(count))
                      .replace('{max}', String(length.max))}
                    style={{
                      flexDirection: 'row',
                      alignItems: 'center',
                      gap: 4,
                    }}
                  >
                    <CountRing
                      theme={theme}
                      count={count}
                      max={length.max}
                      ink={ink}
                    />
                    <HappierText
                      style={{ ...roles.meta, color: ink }}
                      tabularNumbers
                    >{`${count}/${length.max}`}</HappierText>
                  </View>
                ) : null}
                {parts.length > 1 ? (
                  <HappierText
                    style={
                      {
                        ...roles.meta,
                        paddingLeft: 6,
                        borderLeftWidth: 1,
                        borderLeftColor: theme.colors.divider,
                      } satisfies HappierPortableStyle
                    }
                    tabularNumbers
                  >{`${index + 1}/${parts.length}`}</HappierText>
                ) : null}
              </View>
              <HappierText style={{ ...roles.body, marginTop: 2 }} selectable>
                {part.text}
              </HappierText>
              {part.media?.length ? <AttachmentPreview key={props.network} theme={theme} media={part.media}
                network={props.network} narrow={props.narrow} partId={partId} /> : null}
              {part.card ? (
                <View
                  style={{
                    marginTop: 8,
                    maxWidth: props.narrow ? undefined : 300,
                  }}
                >
                  {part.card}
                </View>
              ) : null}
            </View>
          </View>
        );
      })}
    </View>
  );
}
