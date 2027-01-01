import { useId } from 'react';
import { View } from 'react-native';
import { Circle, Path, Rect } from 'react-native-svg';

import type { HappierPortableStyle } from '../portableTypes.js';
import { HappierDecorativeSvg } from '../content/DecorativeSvg.js';
import { HAPPIER_FOCUS_RING_DELEGATED_STYLE, happierFocusRingStyle } from './focusVisible.js';
import { HappierPressable } from './Pressable.js';
import { HAPPIER_PRESS_FEEDBACK_V1 } from './pressFeedback.js';
import type { HappierSelectionActionBarAction, HappierSelectionActionBarHost } from './SelectionActionBar.js';

/** How many agents look after what was picked: one for everything, one for each, or one that sorts it for others. */
export type HappierSelectionActionBarPicture = 'oneForAll' | 'oneEach' | 'sorted';

/** Under this width the cards stand below each other, each over the bar's whole width. */
const STACKED_BELOW_PX = 640;
const DOT = 1.7;
const range = (length: number) => Array.from({ length }, (_, index) => index);

function Picture({ name, line, ink }: Readonly<{ name: HappierSelectionActionBarPicture; line: string; ink: string }>) {
  const stroke = { fill: 'none', stroke: line, strokeWidth: 1.4 } as const;
  return (
    <HappierDecorativeSvg width={56} height={30} viewBox="0 0 64 34">
      {name === 'oneForAll' ? <>
        <Rect x={17} y={2} width={30} height={30} rx={9} {...stroke} />
        {range(16).map(index => <Circle key={index} cx={23.5 + index % 4 * 5.7} cy={8.5 + Math.floor(index / 4) * 5.7} r={DOT} fill={ink} />)}
      </> : name === 'oneEach' ? range(10).flatMap(index => [
        <Rect key={`box-${index}`} x={3 + index % 5 * 12} y={3 + Math.floor(index / 5) * 15} width={10} height={13} rx={3.5} {...stroke} />,
        <Circle key={index} cx={8 + index % 5 * 12} cy={9.5 + Math.floor(index / 5) * 15} r={DOT} fill={ink} />,
      ]) : <>
        <Path d="M10 17C20 17 18 6 28 6M10 17H28M10 17C20 17 18 28 28 28" {...stroke} />
        <Circle cx={8} cy={17} r={4.5} fill="none" stroke={ink} strokeWidth={1.4} />
        {([[6, 5], [17, 3], [28, 4]] as const).flatMap(([y, count]) => [
          <Rect key={`group-${y}`} x={28} y={y - 4.5} width={count * 6 + 3} height={9} rx={4} {...stroke} />,
          ...range(count).map(index => <Circle key={`${y}-${index}`} cx={32.5 + index * 6} cy={y} r={DOT} fill={ink} />),
        ])}
      </>}
    </HappierDecorativeSvg>
  );
}

const titleStyle: HappierPortableStyle = { fontSize: 13, lineHeight: 18, fontWeight: '600' };
const wordsStyle: HappierPortableStyle = { fontSize: 12.5, lineHeight: 16, marginTop: 1 };

/** The bar's answers to its one question, each a card with a picture and what it means. At most one is the inverted one. */
export function SelectionActionBarCards({ actions, colors, availableWidth, Text }: Readonly<{
  actions: readonly HappierSelectionActionBarAction[];
  colors: Readonly<{ foreground: string; primary: Readonly<{ background: string; foreground: string }> }>;
  availableWidth: number;
  Text: HappierSelectionActionBarHost['Text'];
}>) {
  const id = useId();
  const stacked = availableWidth > 0 && availableWidth < STACKED_BELOW_PX;
  return (
    <View style={{ flexDirection: stacked ? 'column' : 'row', alignItems: 'stretch', gap: stacked ? 6 : 9 }}>
      {actions.map((action) => {
        const primary = action.emphasis === 'primary';
        const ink = primary ? colors.primary.foreground : colors.foreground;
        const card = action.card!;
        return (
          <HappierPressable key={action.id} testID={action.testID} disabled={action.disabled} busy={action.busy}
            accessibilityLabel={action.label} accessibilityHint={card.description} describedById={`${id}${action.id}`} onPress={action.onPress}
            style={({ pressed, focused }) => ({
              ...(stacked ? {} : { flex: primary ? 1.14 : 1 }), minWidth: 0,
              flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: stacked ? 10 : 12, paddingHorizontal: stacked ? 12 : 13, borderRadius: 13,
              ...HAPPIER_FOCUS_RING_DELEGATED_STYLE,
              ...(primary ? { backgroundColor: colors.primary.background } : {}),
              ...happierFocusRingStyle({ visible: focused, color: ink, placement: 'inset' }),
              opacity: action.disabled ? 0.45 : pressed ? HAPPIER_PRESS_FEEDBACK_V1.opacity : 1,
            })}
          >
            {primary ? null : <View pointerEvents="none" style={{ position: 'absolute', top: 0, right: 0, bottom: 0, left: 0,
              borderRadius: 13, borderWidth: 1, borderColor: ink, opacity: 0.14 }} />}
            <View style={{ opacity: primary ? 0.72 : 0.62 }}><Picture name={card.picture} line={ink} ink={ink} /></View>
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text style={{ ...titleStyle, color: ink }}>{action.label}</Text>
              <View nativeID={`${id}${action.id}`}><Text style={{ ...wordsStyle, color: ink, opacity: 0.7 }}>{card.description}</Text></View>
            </View>
          </HappierPressable>
        );
      })}
    </View>
  );
}
