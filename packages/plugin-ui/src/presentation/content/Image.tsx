import { useState, type ComponentType, type ReactElement } from 'react';
import { Image as ReactNativeImage, View } from 'react-native';

import type { HappierUiTheme } from '../../environment/types.js';
import { HappierText } from '../text/Text.js';
import { readHappierRenderableImageSource } from './renderableImage.js';

export type HappierImageSize = 'small' | 'medium' | 'large';

// Host-private structural image sources preserve native assets and URI variants
// without importing the renderer's ambient declarations (RN 0.83 ImageSource).
type ImageHostUriSource = Readonly<{
  uri?: string;
  bundle?: string;
  method?: string;
  headers?: Readonly<Record<string, string>>;
  cache?: 'default' | 'reload' | 'force-cache' | 'only-if-cached';
  body?: string;
  width?: number;
  height?: number;
  scale?: number;
}>;
type ImageHostSource = number | ImageHostUriSource | ImageHostUriSource[];

/** A parent may wrap the same single address in a new object on every draw. */
function isSameImageSource(a: ImageHostSource | undefined, b: ImageHostSource | undefined): boolean {
  if (a === b) return true;
  return typeof a === 'object' && typeof b === 'object' && !Array.isArray(a) && !Array.isArray(b)
    && a.uri !== undefined && a.uri === b.uri;
}

// Describe only what this renderer supplies. Native Image types would load its
// ambient globals into every external author using the public brand mark.
type ImageHostProps = Readonly<{
  source: ImageHostSource;
  onError: () => void;
  accessibilityLabel?: string;
  accessible: boolean;
  testID?: string;
  resizeMode: 'contain';
  tintColor?: string;
  style: Readonly<{ width: number; height: number }>;
}>;

const IMAGE_SIZE: Readonly<Record<HappierImageSize, number>> = Object.freeze({
  small: 32,
  medium: 48,
  large: 72,
});

function takeLeadingGraphemes(value: string, maximum: number): string {
  const Segmenter = typeof Intl === 'undefined' ? undefined : Intl.Segmenter;
  if (typeof Segmenter === 'function') {
    const segments: string[] = [];
    for (const { segment } of new Segmenter('und', { granularity: 'grapheme' }).segment(value)) {
      segments.push(segment);
      if (segments.length === maximum) break;
    }
    return segments.join('');
  }
  // Printable ASCII has one code unit per grapheme, including on native runtimes
  // without Segmenter. Keep those initials instead of replacing known names.
  if (/^[\x20-\x7e]+$/.test(value)) return value.slice(0, maximum);
  // Without a Unicode grapheme segmenter there is no small, correct
  // approximation of UAX #29 (Indic conjuncts, Hangul, emoji tags and CRLF all
  // have distinct rules). A bounded neutral marker preserves the compact image
  // fallback contract without corrupting or partially rendering a grapheme.
  return '?';
}

/** One size projection shared by the package Resource adapter and core chrome. */
export function resolveHappierImagePixels(size: HappierImageSize | undefined, pixelSize?: number): number {
  return pixelSize === undefined ? IMAGE_SIZE[size ?? 'medium'] : Math.max(1, pixelSize);
}

/** One neutral textual fallback; manifest projection remains the brand owner. */
export function resolveHappierBrandFallback(displayName: string): string {
  const value = displayName.trim();
  return takeLeadingGraphemes(value.toLocaleUpperCase(), 1) || '?';
}

/** Preserve two visible graphemes when the runtime can segment them exactly. */
export function resolveHappierImageFallback(fallback: string): string {
  return takeLeadingGraphemes(fallback, 2);
}

/**
 * One bounded PNG/fallback renderer.
 *
 * Byte acquisition AND materialization stay with the adapter that admits the
 * bytes: `renderableImage.ts` records a source when an owner admits one, and
 * this render can only read that record. Bytes no owner admitted — or that a
 * product ceiling refused — take the same neutral fallback an absent mark does,
 * so a render can never be made to pay for a conversion.
 */
export function HappierImage(props: Readonly<{
  bytes?: Uint8Array;
  size?: HappierImageSize;
  accessibilityLabel?: string;
  fallback: string;
  theme: HappierUiTheme;
  testID?: string;
  /** Internal: manifest-owned single-color glyph, never a backing tile. */
  monochrome?: boolean;
  /** Internal: the artwork is still being read, so the slot stays blank; the letter means there is none to draw. */
  resolving?: boolean;
  /** Internal: marks and their text fallback remain bare; ordinary media keeps its placeholder. */
  brandMark?: boolean;
  /** Internal: an adjacent canonical label makes this fallback initial decorative. */
  fallbackAccessibilityHidden?: boolean;
  /** Internal author diagnostic emitted by the Resource-owning component. */
  onDecodeError?: () => void;
  /** Package-private host binding, absent from public image/brand wrappers. */
  source?: ImageHostSource;
  imageHost?: ComponentType<ImageHostProps>;
}>): ReactElement {
  const pixels = resolveHappierImagePixels(props.size);
  const source = props.source ?? readHappierRenderableImageSource(props.bytes);
  const ImageHost = props.imageHost ?? ReactNativeImage;
  const [failedSource, setFailedSource] = useState<typeof source>();
  const renderableSource = isSameImageSource(source, failedSource) ? undefined : source;
  if (renderableSource) {
    return (
      <ImageHost
        source={renderableSource}
        onError={() => {
          setFailedSource(renderableSource);
          props.onDecodeError?.();
        }}
        accessibilityLabel={props.accessibilityLabel}
        accessible={Boolean(props.accessibilityLabel)}
        testID={props.testID}
        resizeMode="contain"
        // A prop, not a style: style compilers (Unistyles on web) drop the non-CSS `tintColor` key.
        tintColor={props.monochrome ? props.theme.colors.text : undefined}
        style={{ width: pixels, height: pixels }}
      />
    );
  }
  const hideFallbackFromAccessibility = props.fallbackAccessibilityHidden === true
    && props.accessibilityLabel === undefined;
  return (
    <View
      accessibilityLabel={props.accessibilityLabel}
      accessible={hideFallbackFromAccessibility ? false : Boolean(props.accessibilityLabel)}
      accessibilityElementsHidden={hideFallbackFromAccessibility || undefined}
      importantForAccessibility={hideFallbackFromAccessibility ? 'no-hide-descendants' : undefined}
      aria-hidden={hideFallbackFromAccessibility || undefined}
      testID={props.testID}
      style={{
        width: pixels,
        height: pixels,
        alignItems: 'center',
        justifyContent: 'center',
        ...(props.brandMark ? {} : {
          borderRadius: props.theme.radii.control,
          backgroundColor: props.theme.colors.control,
        }),
      }}
    >
      <HappierText {...(props.brandMark
        ? { textScale: 1, style: { color: props.theme.colors.secondaryText, fontSize: pixels * 0.75, lineHeight: pixels, fontWeight: '600', textAlign: 'center' } }
        : { tone: 'secondary' })}
      >
        {props.resolving ? '' : resolveHappierImageFallback(props.fallback)}
      </HappierText>
    </View>
  );
}

/** Canonical display-name accessibility for an optional packaged brand mark. */
export type HappierBrandMarkProps = Readonly<{
  displayName: string;
  bytes?: Uint8Array;
  size?: HappierImageSize;
  /** Exact mark slot supplied by the containing presentation owner. */
  pixelSize?: number;
  showName?: boolean;
  theme: HappierUiTheme;
  /** Projected package declaration; colored artwork is otherwise unchanged. */
  monochrome?: boolean;
  testID?: string;
  /** An adjacent host-owned label already names the brand; keep the mark decorative. */
  externallyLabelled?: boolean;
  /**
   * Called when the platform decoder rejects an already-admitted PNG. The mark
   * has already changed to its ordinary neutral fallback; no image bytes or
   * host-private decoder details are exposed to the callback.
   */
  onDecodeError?: () => void;
}>;

export function HappierBrandMark(props: HappierBrandMarkProps): ReactElement {
  return (
    <HappierBrandMarkInternal
      displayName={props.displayName}
      bytes={props.bytes}
      size={props.size}
      pixelSize={props.pixelSize}
      showName={props.showName}
      theme={props.theme}
      monochrome={props.monochrome}
      testID={props.testID}
      externallyLabelled={props.externallyLabelled}
      onDecodeError={props.onDecodeError}
    />
  );
}

/** Host-only admitted artwork; intentionally absent from every public barrel. */
export type HostCatalogMark = Readonly<{
  displayName: string;
  bytes?: Uint8Array;
  light?: ImageHostSource;
  dark?: ImageHostSource;
  monochrome?: boolean;
  /** The declared artwork is still being read: the mark's slot stays blank rather than drawing a letter first. */
  resolving?: true;
  /** Drawn this much smaller inside its box, so a solid mark carries an open mark's weight (bundled marks' producer). */
  opticalScale?: number;
}>;

/** The single drawing/fallback owner behind both public and private bindings. */
export function HappierBrandMarkInternal(props: HappierBrandMarkProps & Readonly<{
  source?: ImageHostSource;
  imageHost?: ComponentType<ImageHostProps>;
  opticalScale?: number;
  resolving?: boolean;
}>): ReactElement {
  const showName = props.showName === true;
  const fallback = resolveHappierBrandFallback(props.displayName);
  const drawing = (
    <HappierImage
      bytes={props.bytes}
      source={props.source}
      imageHost={props.imageHost}
      size={props.size}
      fallback={fallback}
      resolving={props.resolving}
      theme={props.theme}
      brandMark
      monochrome={props.monochrome}
      accessibilityLabel={showName || props.externallyLabelled ? undefined : props.displayName}
      fallbackAccessibilityHidden={showName || props.externallyLabelled}
      onDecodeError={props.onDecodeError}
    />
  );
  // The box keeps its size, so the mark's neighbours do not move; only the drawing inside it is smaller.
  const image = props.opticalScale !== undefined && props.opticalScale < 1
    ? <View style={{ transform: [{ scale: props.opticalScale }] }}>{drawing}</View>
    : drawing;
  const basePixels = resolveHappierImagePixels(props.size);
  const pixelSize = props.pixelSize === undefined ? undefined : resolveHappierImagePixels(props.size, props.pixelSize);
  const mark = pixelSize === undefined ? image : (
    <View
      testID={showName ? undefined : props.testID}
      style={{ width: pixelSize, height: pixelSize, alignItems: 'center', justifyContent: 'center', overflow: 'hidden' }}
    >
      <View style={{ width: basePixels, height: basePixels, transform: [{ scale: pixelSize / basePixels }] }}>
        {image}
      </View>
    </View>
  );
  if (pixelSize !== undefined && !showName) return mark;
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }} testID={props.testID}>
      {mark}
      {showName ? <HappierText>{props.displayName}</HappierText> : null}
    </View>
  );
}
