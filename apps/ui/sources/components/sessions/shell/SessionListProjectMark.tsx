import * as React from 'react';
import { Platform, View } from 'react-native';
import { HappierCollectionSpaceIcon } from '@happier-dev/plugin-ui/presentation';
import MaskedView from '@react-native-masked-view/masked-view';
import Svg, { Path } from 'react-native-svg';
import { useUnistyles } from 'react-native-unistyles';

import { Icon } from '@/components/ui/icons/Icon';
import type { WorkspaceFavicon } from '@/sync/ops/workspaceFavicon';

/**
 * The badge's place on a mark of `size` (lab `.ls-mk2`): a 0.6 badge overhanging the bottom-right
 * corner by a fifth, cut out of the mark with a hairline of clearance so it reads on any row paint.
 */
export function resolveSessionListProjectMarkBadgeGeometry(size: number, badgeScale = 0.6) {
  const badge = Math.round(size * badgeScale);
  const overhang = Math.round(size * 0.2);
  const center = size + overhang - badge / 2;
  const radius = badge / 2 + size * 0.075;
  return { badge, overhang, center, radius };
}

/**
 * The Project-led leading mark (P5 `clctx:marks`): the Project's favicon, or the folder fallback when
 * there is none, with the Agent as a small badge cut out of its corner (a mask, never a tile).
 */
export function SessionListProjectMark(
  props: Readonly<{
    favicon: WorkspaceFavicon | null;
    size: number;
    badge: React.ReactNode | null;
    testID?: string;
  }>,
) {
  const { theme } = useUnistyles();
  const { size } = props;
  const mark = <HappierCollectionSpaceIcon
    size={size}
    testID={props.testID}
    mark={{ kind: 'project', favicon: props.favicon,
      fallback: <Icon name="folder" size={size} color={theme.colors.text.tertiary} /> }}
  />;
  return <SessionListMarkBadge size={size} badge={props.badge}>{mark}</SessionListMarkBadge>;
}

/**
 * Any leading mark with a small badge cut out of one corner (a mask, never a tile). The Project mark's Agent
 * badge and the coordinator sub-badge share this one geometry; `corner` keeps two badges off each other.
 */
export function SessionListMarkBadge(
  props: Readonly<{
    size: number;
    badge: React.ReactNode | null;
    corner?: 'bottomRight' | 'topRight';
    /** The badge's share of the mark; a large mark (the Avatar) takes a smaller one so the badge stays a sub-mark. */
    badgeScale?: number;
    children: React.ReactNode;
  }>,
) {
  const { size } = props;
  if (!props.badge) {
    return (
      <View
        style={{
          width: size,
          height: size,
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        {props.children}
      </View>
    );
  }
  const geometry = resolveSessionListProjectMarkBadgeGeometry(size, props.badgeScale);
  const top = props.corner === 'topRight';
  const centerY = top ? geometry.badge / 2 - geometry.overhang : geometry.center;
  return (
    <View style={{ width: size, height: size }}>
      <SessionListProjectMarkCutout
        size={size}
        centerX={geometry.center}
        centerY={centerY}
        radius={geometry.radius}
      >
        {props.children}
      </SessionListProjectMarkCutout>
      <View
        pointerEvents="none"
        style={{
          position: 'absolute',
          right: -geometry.overhang,
          ...(top ? { top: -geometry.overhang } : { bottom: -geometry.overhang }),
          width: geometry.badge,
          height: geometry.badge,
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        {props.badge}
      </View>
    </View>
  );
}

function SessionListProjectMarkCutout(
  props: Readonly<{
    size: number;
    centerX: number;
    centerY: number;
    radius: number;
    children: React.ReactNode;
  }>,
) {
  const { size, centerX, centerY, radius } = props;
  const sizeStyle = React.useMemo(() => ({ width: size, height: size }), [size]);
  const centeredBoxStyle = React.useMemo(
    () => ({
      width: size,
      height: size,
      alignItems: 'center' as const,
      justifyContent: 'center' as const,
    }),
    [size],
  );
  const webCutoutStyle = React.useMemo(() => {
    if (Platform.OS !== 'web') return null;
    // Half a pixel of feather, as the lab's gradient stop pair.
    const mask = `radial-gradient(circle at ${centerX}px ${centerY}px, transparent ${radius - 0.25}px, #000 ${radius + 0.25}px)`;
    return [centeredBoxStyle, { maskImage: mask, WebkitMaskImage: mask } as object];
  }, [centerX, centerY, centeredBoxStyle, radius]);
  const nativeMaskElement = React.useMemo(() => {
    if (Platform.OS === 'web') return null;
    // The mask is opaque everywhere but the badge's disc (even-odd: the square minus the circle).
    const hole = `M0 0H${size}V${size}H0Z M${centerX - radius} ${centerY}a${radius} ${radius} 0 1 0 ${radius * 2} 0a${radius} ${radius} 0 1 0 ${-radius * 2} 0Z`;
    return (
      <Svg width={size} height={size}>
        <Path d={hole} fill="#000" fillRule="evenodd" />
      </Svg>
    );
  }, [centerX, centerY, radius, size]);

  if (Platform.OS === 'web') {
    return (
      <View style={webCutoutStyle}>
        {props.children}
      </View>
    );
  }
  return (
    <MaskedView
      style={sizeStyle}
      maskElement={nativeMaskElement!}
    >
      <View style={centeredBoxStyle}>
        {props.children}
      </View>
    </MaskedView>
  );
}
