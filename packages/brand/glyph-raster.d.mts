import type { AtmosphereGlyphAtlas } from './atmosphere.mjs';
import type { GlyphFrame, GlyphGrid } from './glyph-scene.mjs';

export const glyphAtlasChars: string;
export const glyphAtlasColumns: number;
export const glyphRampHeight: number;

export type PackedGlyphAtlas = Readonly<{
  width: number;
  height: number;
  pixels: Uint8Array;
}>;

export type CompiledGlyphTile = Readonly<{
  dx: Uint16Array;
  dy: Uint16Array;
  alpha: Uint8Array;
  count: number;
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}>;

export type CompiledGlyphAtlas = Readonly<{
  W: number;
  H: number;
  tiles: readonly CompiledGlyphTile[];
}>;

export type GlyphRasterDirtyRect = Readonly<{
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}>;

export type GlyphRasterResult = Readonly<{
  canvas: HTMLCanvasElement;
  dirty: GlyphRasterDirtyRect | null;
}>;

export type GlyphFrameRaster = Readonly<{
  canvas: HTMLCanvasElement;
  draw(frame: GlyphFrame, atlas: CompiledGlyphAtlas): GlyphRasterResult;
  paint(
    targetCtx: CanvasRenderingContext2D,
    frame: GlyphFrame,
    atlas: CompiledGlyphAtlas,
    destX: number,
    destY: number,
    alpha?: number,
  ): boolean;
  release(): void;
}>;

export function rasterGlyphMaskAtlas(
  spec: Readonly<{ w: number; h: number; chars: string }>,
  dpr: number,
  font: string,
  options?: Readonly<{ doc?: Document; waitForFont?: boolean }>,
): Promise<AtmosphereGlyphAtlas>;

export function packGlyphAtlas(
  grid: GlyphGrid,
  regular: AtmosphereGlyphAtlas,
  small: AtmosphereGlyphAtlas,
  ramp: AtmosphereGlyphAtlas,
  dpr: number,
): PackedGlyphAtlas;

export function compileGlyphAtlas(
  packed: PackedGlyphAtlas,
  cellW: number,
  cellH: number,
): CompiledGlyphAtlas;

export function buildGlyphRasterAtlas(
  cell: readonly [number, number],
  dpr: number,
  font: string,
  options?: Readonly<{ doc?: Document; waitForFont?: boolean }>,
): Promise<CompiledGlyphAtlas>;

export function warmGlyphMaskGeometry(
  mask: Readonly<{ rgba: Uint8ClampedArray; width: number; height: number }> | null | undefined,
): void;

export function createGlyphFrameRaster(
  options?: Readonly<{ doc?: Document; composed?: HTMLCanvasElement }>,
): GlyphFrameRaster;
