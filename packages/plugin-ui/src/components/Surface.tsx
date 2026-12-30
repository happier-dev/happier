import type { SurfaceAddress } from '@happier-dev/plugin-sdk/ui';
import type { ReactElement, ReactNode } from 'react';
import { View } from 'react-native';

import { HappierSurface, type HappierFloatingRole, type HappierMaterialSurfaceRender } from '../presentation/layout/Surface.js';
import { HAPPIER_NOTICE_SHAPE } from '../presentation/layout/noticeShape.js';
import type { HappierPortableStyle } from '../presentation/portableTypes.js';
import type { HappierMaterialRole } from '../presentation/layout/material.js';
import { useOptionalHappierUiPalette } from '../environment/context.js';
import { useOptionalPluginUiPresentationHost } from '../presentationHost/context.js';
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
  /** Observe pointer or keyboard engagement with an announced notice. */
  onNoticeInteraction?: Readonly<{ setFocused: (focused: boolean) => void; setHovered: (hovered: boolean) => void }>;
  onPress?: () => unknown;
  disabled?: boolean;
  /** Required for an actionable surface whose visible content is not its name. */
  accessibilityLabel?: string;
}>;

export type CardProps = Omit<SurfaceProps, 'announce' | 'onNoticeInteraction'>;

const ANNOUNCED_STYLE = { width: '100%', minWidth: 0 } as const;
const NOTICE_STYLE = { ...ANNOUNCED_STYLE, ...HAPPIER_NOTICE_SHAPE } as const;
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
  notice = false,
}: SurfaceProps & Readonly<{ boundedHeight?: boolean; notice?: boolean }>): ReactElement {
  const theme = usePluginTheme();
  const palette = useOptionalHappierUiPalette(theme);
  const host = useOptionalPluginUiPresentationHost();
  // What floats has no border of its own where the host draws one: the host's floating edge lies over its glass, as on
  // its own notices and bars. A border under the glass vanished at the four corners, which the frost paints square.
  const hostEdge = materialRole === 'floating' ? host?.renderSelectionBarMaterialSurface : undefined;
  const floatingEdge: HappierMaterialSurfaceRender | undefined = notice && hostEdge ? input => hostEdge({ ...input, lifted: true }) : hostEdge;
  const borderRadius = notice ? HAPPIER_NOTICE_SHAPE.borderRadius : theme.radii.panel;
  const inset = SURFACE_PADDING_BY_SIZE[padding];
  const contentStyle: HappierPortableStyle = {
    width: '100%',
    minWidth: 0,
    borderRadius,
    backgroundColor: tone === 'inset' ? palette?.segmentTrack ?? theme.colors.elevatedSurface
      : tone === 'muted' ? theme.colors.elevatedSurface : theme.colors.surface,
    borderWidth: tone === 'inset' || floatingEdge ? 0 : 1,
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
      renderMaterialSurface={floatingEdge}
      // The material and its frame both have to pass the parent's height limit on to a scrolling body.
      frameStyle={boundedHeight ? boundedHeightStyle : undefined}
      style={boundedHeight ? [contentStyle, boundedHeightStyle] : contentStyle}
      pressableStyle={{ width: '100%', borderRadius }}
      pressedStyle={{ opacity: 0.985 }}
    >
      {children}
    </HappierSurface>
  );
}

/** A semantic content surface with no implicit interior spacing. */
export function Surface({ announce, onNoticeInteraction, ...props }: SurfaceProps): ReactElement {
  // An announced floating surface is a notice over the page: it has the corner and shadow of the host's own notices.
  const notice = announce !== undefined && props.materialRole === 'floating';
  const surface = <SurfaceChrome {...props} notice={notice} />;
  const interaction = onNoticeInteraction === undefined ? undefined : {
    onMouseEnter: () => onNoticeInteraction.setHovered(true),
    onMouseLeave: () => onNoticeInteraction.setHovered(false),
    onFocus: () => onNoticeInteraction.setFocused(true),
    onBlur: () => onNoticeInteraction.setFocused(false),
  };
  return announce === undefined ? surface
    : <View role={announce} accessibilityLiveRegion={announce === 'alert' ? 'assertive' : 'polite'} style={notice ? NOTICE_STYLE : ANNOUNCED_STYLE} {...interaction}>{surface}</View>;
}

/** An in-flow card surface with the standard inset. */
export function Card({ padding = 'medium', ...props }: CardProps): ReactElement {
  return <SurfaceChrome {...props} materialRole={props.materialRole ?? 'card'} padding={padding} />;
}
