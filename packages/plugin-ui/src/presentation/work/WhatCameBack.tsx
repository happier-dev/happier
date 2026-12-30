import { memo, type ReactNode } from 'react';
import { View } from 'react-native';
import { Path } from 'react-native-svg';

import { useOptionalHappierUiPlatform } from '../../environment/context.js';
import { HappierDecorativeSvg as Svg } from '../content/DecorativeSvg.js';
import { HappierPressable } from '../interaction/Pressable.js';
import { HappierPageSheet } from '../layout/PageSection.js';
import { resolveHappierWorkHost, useHappierWorkTheme, type HappierWorkHost, type HappierWorkTheme } from './workTheme.js';

/** One picture of the result. Two are before and now, in this order; one stands alone. */
export type WhatCameBackPicture = Readonly<{
  key: string;
  /** "Before", "Now". */
  label: string;
  /** Who took it and when. */
  detail?: string;
  /** Where it was taken, as a browser shows it. */
  address?: string;
  /** The picture itself, as wide as its place. */
  picture: ReactNode;
  /** Makes it larger. */
  open?: Readonly<{ label: string; onPress: () => void }>;
}>;

type Shared = Readonly<{
  narrow?: boolean;
  /** Happier core passes its own; a plugin surface draws in its environment's. */
  theme?: HappierWorkTheme;
  host?: HappierWorkHost;
  testID?: string;
}>;

/** Every field is drawn only when it is given: nothing holds an empty place. */
export type WhatCameBackProps = Shared & Readonly<{
  /** The part's own name ("What came back"). */
  heading: string;
  /** The mark of who brought it. */
  mark?: ReactNode;
  /** When it came back. */
  when?: string;
  /** Which version this is: words, or the control that chooses one. */
  version?: ReactNode;
  /** The one sentence for the person. It leads. */
  say?: string;
  /** What else belongs to that sentence. */
  more?: string;
  pictures?: readonly WhatCameBackPicture[];
  /** What was measured, drawn by its own part. */
  measured?: ReactNode;
  /** What was tried, drawn by its own part. */
  tried?: ReactNode;
  /** What is still open. */
  left?: Readonly<{ title: string; items: readonly string[] }>;
  /** What was handed over, listed by the place that shows it. */
  children?: ReactNode;
}>;

export type WhatCameBackSmallProps = Shared & Readonly<{
  title: string;
  /** The glyph of its kind, before the kind's words. */
  mark?: ReactNode;
  /** What opening it opens ("Pull request #48 · Version 1"). */
  kind?: string;
  /** The one sentence for the person. */
  say?: string;
  /** The whole card opens it (a phone). Where there is room for a button, that button stands in `actions` instead. */
  open?: Readonly<{ label: string; onPress: () => void }>;
  /** The card's own controls, at the end of its first line. */
  actions?: ReactNode;
  /** Closes the card: where it stands. */
  children?: ReactNode;
}>;

/** Lab agents-at-work-1227, story 10 (`.cm-ba`): the pictures lie on clay, on paper of their own in every theme. */
const TRAY = { light: '#e4b48f', dark: '#a97c5c' } as const;
const PAPER = { ink: '#3a2a1e', ground: '#fbf6ee', bar: '#efe6d8', address: '#6f655a', edge: 'rgba(60,40,20,0.12)' } as const;

/** What came back, large: the sentence for the person first, then only what there is to show. It reads nothing itself. */
export const WhatCameBack = memo(function WhatCameBack(props: WhatCameBackProps) {
  const theme = useHappierWorkTheme(props.theme);
  const dark = useOptionalHappierUiPlatform()?.colorScheme === 'dark';
  const { Text } = resolveHappierWorkHost(props.host);
  const { colors } = theme;
  const narrow = props.narrow === true;
  const quiet = { color: colors.secondaryText };
  return (
    <HappierPageSheet colors={theme.palette} rowDividers={false} {...(props.testID === undefined ? {} : { testID: props.testID })}>
      <View role="region" aria-label={props.heading}
        style={narrow ? { paddingTop: 11, paddingHorizontal: 14, paddingBottom: 16 } : { paddingTop: 14, paddingHorizontal: 20, paddingBottom: 20 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', columnGap: 8, minHeight: 28 }}>
          {props.mark}
          <Text role="backName" style={{ flexShrink: 0, color: colors.text }}>{props.heading}</Text>
          {props.when === undefined ? null : <Text role="backFact" style={{ ...quiet, flexShrink: 0 }}>{props.when}</Text>}
          <View style={{ flexGrow: 1 }} />
          {typeof props.version === 'string' ? <Text role="backFact" style={{ ...quiet, flexShrink: 0 }}>{props.version}</Text> : props.version}
        </View>
        {props.say === undefined ? null : <Text role="backSay" accessibilityRole="header"
          style={{ color: colors.text, marginTop: 8, maxWidth: 600, textWrap: 'balance' }}>{props.say}</Text>}
        {props.more === undefined ? null : <Text role="backMore" style={{ ...quiet, marginTop: 6, maxWidth: 580 }}>{props.more}</Text>}
        {props.pictures === undefined || props.pictures.length === 0 ? null
          : <Pictures pictures={props.pictures} narrow={narrow} dark={dark} Text={Text} />}
        {props.measured === undefined ? null : <View style={{ marginTop: 18 }}>{props.measured}</View>}
        {props.tried === undefined ? null : <View style={{ marginTop: 24 }}>{props.tried}</View>}
        {props.left === undefined || props.left.items.length === 0 ? null : (
          <View style={{ marginTop: 18 }}>
            <Text role="backTitle" style={{ color: colors.text }}>{props.left.title}</Text>
            {props.left.items.map((item, index) => <Text key={index} role="backFact" style={{ ...quiet, marginTop: 3 }}>{item}</Text>)}
          </View>
        )}
        {props.children === undefined || props.children === null ? null : <View style={{ marginTop: 18 }}>{props.children}</View>}
      </View>
    </HappierPageSheet>
  );
});

function Pictures(props: Readonly<{ pictures: readonly WhatCameBackPicture[]; narrow: boolean; dark: boolean; Text: HappierWorkHost['Text'] }>) {
  const { Text, narrow, pictures } = props;
  return (
    <View style={{
      flexDirection: 'row', justifyContent: 'center', marginTop: 18, borderRadius: 14, backgroundColor: props.dark ? TRAY.dark : TRAY.light,
      ...(narrow ? { gap: 10, paddingTop: 12, paddingHorizontal: 10, paddingBottom: 14, marginHorizontal: -4 }
        : { gap: 22, paddingTop: 18, paddingHorizontal: 26, paddingBottom: 26 }),
    }}>
      {pictures.map((picture) => {
        const frame = <>
          {picture.address === undefined ? null : (
            <View style={{ height: 24, paddingHorizontal: 8, alignItems: 'center', justifyContent: 'center', backgroundColor: PAPER.bar }}>
              <Text role="backAddress" numberOfLines={1} style={{ color: PAPER.address }}>{picture.address}</Text>
            </View>
          )}
          {picture.picture}
        </>;
        const paper = { borderRadius: 11, borderWidth: 1, borderColor: PAPER.edge, overflow: 'hidden', backgroundColor: PAPER.ground } as const;
        return (
          <View key={picture.key} style={pictures.length === 1 ? { flexShrink: 1, width: 340 } : { flexGrow: 1, flexShrink: 1, flexBasis: 0, minWidth: 0 }}>
            <View style={{ marginLeft: 2, marginBottom: 9, columnGap: 7, ...(narrow ? {} : { flexDirection: 'row', alignItems: 'baseline' }) }}>
              <Text role="backTitle" style={{ color: PAPER.ink }}>{picture.label}</Text>
              {picture.detail === undefined ? null : <Text role="standsDetail" style={{ color: PAPER.ink, flexShrink: 1, opacity: 0.86 }}>{picture.detail}</Text>}
            </View>
            {picture.open === undefined ? <View style={paper}>{frame}</View>
              : <HappierPressable accessibilityRole="button" accessibilityLabel={picture.open.label} onPress={picture.open.onPress} style={paper}>{frame}</HappierPressable>}
          </View>
        );
      })}
    </View>
  );
}

/** What came back, small: one thing on its card, what it is, its sentence, the way to it, and where it stands. */
export const WhatCameBackSmall = memo(function WhatCameBackSmall(props: WhatCameBackSmallProps) {
  const theme = useHappierWorkTheme(props.theme);
  const { Text } = resolveHappierWorkHost(props.host);
  const { colors } = theme;
  const { open } = props;
  const words = (
    <View style={{ flexGrow: 1, flexShrink: 1, flexBasis: 0, minWidth: 0 }}>
      <Text role="backTitle" style={{ color: colors.text, textWrap: 'balance' }}>{props.title}</Text>
      {props.kind === undefined ? null : (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 3 }}>
          {props.mark}
          <Text role="backFact" style={{ flexShrink: 1, color: colors.secondaryText }}>{props.kind}</Text>
        </View>
      )}
      {props.say === undefined ? null : <Text role="backWords" style={{ color: colors.text, marginTop: 8 }}>{props.say}</Text>}
    </View>
  );
  const row = { flexGrow: 1, flexShrink: 1, flexBasis: 0, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 14, paddingTop: 12, paddingBottom: 14, paddingLeft: 14 } as const;
  return (
    <HappierPageSheet colors={theme.palette} rowDividers={false} {...(props.testID === undefined ? {} : { testID: props.testID })}>
      <View style={{ flexDirection: 'row', alignItems: 'flex-start' }}>
        {open === undefined ? <View style={{ ...row, paddingRight: 14 }}>{words}</View> : (
          <HappierPressable accessibilityRole="link" accessibilityLabel={[props.title, props.kind, props.say, open.label].filter(Boolean).join('. ')}
            onPress={open.onPress}
            style={({ hovered, pressed }) => ({ ...row, paddingRight: 14, ...(pressed ? { backgroundColor: colors.selected } : hovered ? { backgroundColor: colors.hover } : {}) })}>
            {words}
            <Svg width={15} height={15} viewBox="0 0 24 24" style={props.actions === undefined ? undefined : { alignSelf: 'flex-start', marginTop: 7 }}>
              <Path d="m9 5 7 7-7 7" fill="none" stroke={colors.text} strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" />
            </Svg>
          </HappierPressable>
        )}
        {props.actions === undefined ? null : <View style={{ paddingTop: 12, paddingRight: 12 }}>{props.actions}</View>}
      </View>
      {props.children === undefined || props.children === null ? null : <View>{props.children}</View>}
    </HappierPageSheet>
  );
});
