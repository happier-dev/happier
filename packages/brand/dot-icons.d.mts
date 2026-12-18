export type DotIconName = 'person' | 'machine' | 'phone' | 'team' | 'link' | 'key';
export type DotIconDot = Readonly<{ x: number; y: number; r: number; strength: number }>;
export type DotIconFit = Readonly<{ columns: number; size: number; pitch: number }>;
export const DOT_ICON_NAMES: readonly DotIconName[];
export const DOT_ICON_COLUMNS: readonly number[];
export function fitDotIcon(want: number, pixelRatio?: number, columns?: readonly number[]): DotIconFit;
export function createDotIconDots(name: DotIconName, size: number, columns: number): readonly DotIconDot[];
export function createDotMarkDots(size: number, columns: number): readonly DotIconDot[];
