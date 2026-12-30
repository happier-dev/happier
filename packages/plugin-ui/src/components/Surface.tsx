import type { SurfaceAddress } from '@happier-dev/plugin-sdk/ui';
import type { ReactElement, ReactNode } from 'react';
import { View } from 'react-native';

import { HappierSurface, type HappierFloatingRole } from '../presentation/layout/Surface.js';
import type { HappierPortableStyle } from '../presentation/portableTypes.js';
import type { HappierMaterialRole } from '../presentation/layout/material.js';
import { useOptionalHappierUiPalette } from '../environment/context.js';
import { usePluginTheme } from './PluginUiProvider.js';
import { SURFACE_PADDING_BY_SIZE } from './surfacePadding.js';

/** `inset`: a borderless well sunk into the page, for the one answer the page waits for. */
export type SurfaceTone = 'surface' | 'muted' | 'inset';
export type SurfacePadding = 'none' | 'small' | 'medium' | 'large';

export type SurfaceProps = Readonly<{
  themeSurface?: SurfaceAddress;
  children?: ReactNode;
  tone?: SurfaceTone;
  padding?: SurfacePadding;
  /** The host's material group. Surface uses content; Card uses the in-flow card group. */
  materialRole?: HappierMaterialRole;
  /** Read only by a `floating` material: `panel` takes the heavy coat of a dialog or large panel, `menu` (the default) a menu's hair. */
  floatingRole?: HappierFloatingRole;
  testID?: string;
  /** Read out when it appears: `alert` at once, `status` when the person's own words are through. */
  announce?: 'status' | 'alert';
  onPress?: () => unknown;
  disabled?: boolean;
  /** Required for an actionable surface whose visible content is not its name. */
  accessibilityLabel?: string;
}>;

export type CardProps = Omit<SurfaceProps, 'announce'>;

const ANNOUNCED_STYLE = { width: '100%', minWidth: 0 } as const;
const boundedHeightStyle: HappierPortableStyle = { flexShrink: 1 };

export function SurfaceChrome({
  themeSurface,
  children,
  tone = 'surface',
  padding = 'none',
  testID,
  onPress,
  disabled,
  accessibilityLabel,
  materialRole = 'content',
  floatingRole,
  boundedHeight = false,
}: SurfaceProps & Readonly<{ boundedHeight?: boolean }>): ReactElement {
  const theme = usePluginTheme();
  const palette = useOptionalHappierUiPalette(theme);
  const inset = SURFACE_PADDING_BY_SIZE[padding];
  const contentStyle: HappierPortableStyle = {
    width: '100%',
    minWidth: 0,
    borderRadius: theme.radii.panel,
    backgroundColor: tone === 'inset' ? palette?.segmentTrack ?? theme.colors.elevatedSurface
      : tone === 'muted' ? theme.colors.elevatedSurface : theme.colors.surface,
    borderWidth: tone === 'inset' ? 0 : 1,
    borderColor: theme.colors.border,
    paddingHorizontal: inset.horizontal,
    paddingVertical: inset.vertical,
  };

  return (
    <HappierSurface
      themeSurface={themeSurface}
      testID={testID}
      onPress={onPress}
      disabled={disabled}
      accessibilityLabel={accessibilityLabel}
      materialRole={materialRole}
      floatingRole={floatingRole}
      // The material and its frame both have to pass the parent's height limit on to a scrolling body.
      frameStyle={boundedHeight ? boundedHeightStyle : undefined}
      style={boundedHeight ? [contentStyle, boundedHeightStyle] : contentStyle}
      pressableStyle={{ width: '100%', borderRadius: theme.radii.panel }}
      pressedStyle={{ opacity: 0.985 }}
    >
      {children}
    </HappierSurface>
  );
}

/** A semantic content surface with no implicit interior spacing. */
export function Surface({ announce, ...props }: SurfaceProps): ReactElement {
  const surface = <SurfaceChrome {...props} />;
  return announce === undefined ? surface
    : <View role={announce} accessibilityLiveRegion={announce === 'alert' ? 'assertive' : 'polite'} style={ANNOUNCED_STYLE}>{surface}</View>;
}

/** An in-flow card surface with the standard inset. */
export function Card({ padding = 'medium', ...props }: CardProps): ReactElement {
  return <SurfaceChrome {...props} materialRole={props.materialRole ?? 'card'} padding={padding} />;
}
