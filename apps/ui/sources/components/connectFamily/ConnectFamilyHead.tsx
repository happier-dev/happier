import * as React from 'react';
import { PixelRatio, Platform, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import {
  createDotIconDots,
  createDotMarkDots,
  fitDotIcon,
  type DotIconName,
} from '@happier-dev/brand/dot-icons';

import { PlanetCanvas } from '@/components/atmosphere/PlanetCanvas';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import type { PlanetMarkDot } from '@/components/atmosphere/planetCanvasDots';
import { useDeviceType } from '@/utils/platform/responsive';

/** What stands at the end of the line: the machine, phone, Team, link or certificate key being connected. */
export type ConnectFamilyEnd = Exclude<DotIconName, 'person'>;

/**
 * `checking`: the line reaches Home only, the far end faint. `ready` / `problem`: the whole line, the far end grey
 * until it joins. `running`: the far end half inked while the request settles (the button carries the activity, so
 * the picture stays still). `joined`: the far end in full ink.
 */
export type ConnectFamilyPhase =
  | 'checking'
  | 'ready'
  | 'running'
  | 'problem'
  | 'joined';

/**
 * The family picture's own geometry (connect lab final-1212): the icons 48 px and Home's mark a tad bigger at 52, the
 * ends `span` from the mark's centre, all on one arc so the ends hang a little lower than the mark, with a dotted line
 * from each end's edge to the mark's edge.
 */
const GEOMETRY = Object.freeze({
  wide: Object.freeze({ span: 172, arcRadius: 836 }),
  compact: Object.freeze({ span: 132, arcRadius: 704 }),
  iconPx: 48,
  markPx: 52,
  /** The line starts this far outside the mark's half width and stops this far short of an end's edge. */
  lineFromMarkPx: 14,
  lineToIconPx: 8,
  lineDotPitchPx: 6,
  lineDotRadiusPx: 0.95,
});

/** Opacity of a dot of strength `strength`: the lab's floor keeps faint dots legible on each theme. */
function dotOpacity(strength: number, dark: boolean, presence: number): number {
  const floor = dark ? 0.42 : 0.62;
  return (floor + (1 - floor) * strength) * presence;
}

const END_PRESENCE: Readonly<Record<ConnectFamilyPhase, number>> =
  Object.freeze({
    checking: 0.22,
    ready: 0.42,
    running: 0.7,
    problem: 0.42,
    joined: 1,
  });

type Point = Readonly<{ x: number; y: number }>;

type HeadLayout = Readonly<{
  width: number;
  height: number;
  dots: readonly PlanetMarkDot[];
}>;

const NO_RGB = [0, 0, 0] as const;

function buildHeadLayout(
  input: Readonly<{
    compact: boolean;
    dark: boolean;
    pixelRatio: number;
    phase: ConnectFamilyPhase;
    end: ConnectFamilyEnd;
  }>,
): HeadLayout {
  const { span, arcRadius } = input.compact ? GEOMETRY.compact : GEOMETRY.wide;
  const icon = fitDotIcon(GEOMETRY.iconPx, input.pixelRatio);
  const mark = fitDotIcon(GEOMETRY.markPx, input.pixelRatio);
  const width = Math.ceil(2 * span + icon.size);
  const cx = width / 2;
  const markR = mark.size / 2;
  // The arc's centre sits under the mark; an end's centre is on the same circle, `drop` lower than the mark's.
  const arcY = (x: number) =>
    markR + arcRadius - Math.sqrt(arcRadius * arcRadius - (x - cx) * (x - cx));
  const drop = arcY(cx + span) - markR;
  const height = Math.ceil(markR + drop + icon.size / 2);
  const dots: PlanetMarkDot[] = [];
  const place = (
    list: ReturnType<typeof createDotIconDots>,
    left: number,
    top: number,
    presence: number,
  ) => {
    for (const dot of list) {
      dots.push({
        x: left + dot.x,
        y: top + dot.y,
        r: dot.r,
        rgb: NO_RGB,
        opacity: dotOpacity(dot.strength, input.dark, presence),
      });
    }
  };
  place(
    createDotIconDots('person', icon.size, icon.columns),
    cx - span - icon.size / 2,
    markR + drop - icon.size / 2,
    1,
  );
  place(createDotMarkDots(mark.size, mark.columns), cx - markR, 0, 1);
  place(
    createDotIconDots(input.end, icon.size, icon.columns),
    cx + span - icon.size / 2,
    markR + drop - icon.size / 2,
    END_PRESENCE[input.phase],
  );

  const legStart = markR + GEOMETRY.lineFromMarkPx;
  const legEnd = span - icon.size / 2 - GEOMETRY.lineToIconPx;
  const steps = Math.max(
    1,
    Math.round((legEnd - legStart) / GEOMETRY.lineDotPitchPx),
  );
  const leg = (side: -1 | 1): Point[] =>
    Array.from({ length: steps + 1 }, (_, i) => {
      const x = cx + side * (legStart + ((legEnd - legStart) * i) / steps);
      return { x, y: arcY(x) };
    });
  const left = leg(-1).reverse(); // from you towards Home
  const right = leg(1); // from Home towards the end
  const lineOpacity = input.dark ? 0.5 : 0.42;
  for (const point of left)
    dots.push({
      x: point.x,
      y: point.y,
      r: GEOMETRY.lineDotRadiusPx,
      rgb: NO_RGB,
      opacity: lineOpacity,
    });
  if (input.phase !== 'checking') {
    for (const point of right)
      dots.push({
        x: point.x,
        y: point.y,
        r: GEOMETRY.lineDotRadiusPx,
        rgb: NO_RGB,
        opacity: lineOpacity,
      });
  }
  return { width, height, dots };
}

/** What one of the picture's three ends does, said under it: you, Home, then the thing being connected. */
export type ConnectFamilyCaption = Readonly<{
  name: string;
  /** What this end does, one short sentence. */
  says?: string;
  /** What tells this end apart (an address, where it returns to), one short line each. */
  facts?: readonly string[];
  /** One quiet way on under the line, such as "Not you?" under the person. */
  action?: Readonly<{ label: string; onPress: () => void; testID?: string }>;
}>;

const stylesheet = StyleSheet.create((theme) => ({
  captioned: {
    alignSelf: 'stretch',
    alignItems: 'center',
    // The head's own inset keeps a title off the controls; the three columns reach past it, each under its end.
    marginHorizontal: -26,
  },
  captionedCompact: {
    marginHorizontal: -14,
  },
  captionsCompact: {
    marginBottom: 0,
  },
  // Three columns under the picture, each centred under its end: the row is the picture's three spans wide and only
  // narrows (its columns drifting a little inwards) where the sheet is narrower than that.
  captions: {
    width: '100%',
    flexDirection: 'row',
    marginTop: theme.space.s20,
    // The question starts its own block under the three ends.
    marginBottom: theme.space.s12,
  },
  caption: {
    flex: 1,
    alignItems: 'center',
    gap: theme.space.s2,
    paddingHorizontal: theme.space.s4,
  },
  captionName: {
    ...Typography.variant('label', 'semiBold'),
    color: theme.colors.text.primary,
    textAlign: 'center',
    // A name wider than its column ends in an ellipsis; it never breaks inside a word.
    ...(Platform.OS === 'web' ? ({ overflowWrap: 'normal', wordBreak: 'normal' } as object) : null),
  },
  // The link centres under its line like the caption's text, not on the column's start edge.
  captionAction: {
    alignSelf: 'center',
  },
  captionSays: {
    ...Typography.variant('reading'),
    color: theme.colors.text.secondary,
    textAlign: 'center',
  },
  // A fact is looked up, not read: one step quieter than a sentence, and a long address breaks on any character.
  captionFact: {
    ...Typography.variant('body'),
    color: theme.colors.text.secondary,
    textAlign: 'center',
    maxWidth: '100%',
    ...(Platform.OS === 'web' ? ({ overflowWrap: 'anywhere' } as object) : null),
  },
}));

/**
 * The connect family's picture: you, Home's mark in dots and the thing being connected at the end of one arc. Painted
 * once per phase and never animated, so nothing runs at rest or while hidden. Decorative: the sheet's title says it in
 * words.
 */
export const ConnectFamilyHead = React.memo(function ConnectFamilyHead(
  props: Readonly<{
    end: ConnectFamilyEnd;
    phase: ConnectFamilyPhase;
    /** How it works: what each end does, read under the picture (the picture itself stays decorative). */
    captions?: readonly [ConnectFamilyCaption, ConnectFamilyCaption, ConnectFamilyCaption];
    /** The host is as narrow as a phone's sheet: the picture takes the phone's span. */
    compact?: boolean;
    testID?: string;
  }>,
) {
  const { theme } = useUnistyles();
  const phone = useDeviceType() === 'phone';
  const compact = phone || props.compact === true;
  const pixelRatio = PixelRatio.get();
  const layout = React.useMemo(
    () =>
      buildHeadLayout({
        compact,
        dark: theme.dark,
        pixelRatio,
        phase: props.phase,
        end: props.end,
      }),
    [compact, theme.dark, pixelRatio, props.phase, props.end],
  );
  const picture = (
    <View
      testID={props.testID ?? 'connect-family-head'}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      aria-hidden
      style={{ width: layout.width, height: layout.height }}
    >
      <PlanetCanvas
        width={layout.width}
        height={layout.height}
        dots={layout.dots}
        ink={theme.colors.text.primary}
      />
    </View>
  );
  if (!props.captions) return picture;
  const { span } = compact ? GEOMETRY.compact : GEOMETRY.wide;
  return (
    <View style={[stylesheet.captioned, compact ? stylesheet.captionedCompact : null]}>
      {picture}
      <View style={[stylesheet.captions, compact ? stylesheet.captionsCompact : null, { maxWidth: 3 * span }]}>
        {props.captions.map((caption, end) => (
          // The three ends stand in a fixed order; their names may repeat (a machine named like its Home).
          <View key={end} style={stylesheet.caption}>
            <Text style={stylesheet.captionName} numberOfLines={2}>{caption.name}</Text>
            {caption.says ? <Text style={stylesheet.captionSays}>{caption.says}</Text> : null}
            {caption.facts?.map((fact) => <Text key={fact} style={stylesheet.captionFact}>{fact}</Text>)}
            {caption.action ? (
              <View style={stylesheet.captionAction}>
                <TextLinkButton testID={caption.action.testID} label={caption.action.label} onPress={caption.action.onPress} size="meta" />
              </View>
            ) : null}
          </View>
        ))}
      </View>
    </View>
  );
});
