import * as React from 'react';
import Svg, { Circle } from 'react-native-svg';
import { PLANET_PALETTES, PLANET_SAMPLER, type PlanetRgb } from '@happier-dev/brand/planet';

import type { UsageStatCardTone } from './usageStatCardStyles';

/**
 * Figures and fields drawn in the Brand planet's dots (lab `screens-s2.js` `dm`): a round-dot lattice coloured along
 * the planet's own light, with the unlit dots left faintly visible.
 */

/** The lit dot's radius as a share of its pitch, and the unlit dot's as a share of the lit one. */
const DOT_RADIUS = 0.42;
const UNLIT_SCALE = 0.62;
/** The planet's body runs on into a near-black rim; a figure stops before it so its last digit keeps its colour. */
const RAMP_END = 0.72;
/**
 * On the night sky the ramp's plum and indigo stretch sinks toward the background, so a lone lit dot (a streak's one
 * active day) read quieter than on paper, where `inkDot` deepens it (GO 344 RI D6). A dark-tone lit dot keeps its hue
 * and is lifted until its brightest channel reaches this floor, so every lit dot reads at full strength.
 */
const DARK_LIT_PEAK_FLOOR = 200;

function liftDarkDot(rgb: PlanetRgb): PlanetRgb {
    const [red, green, blue] = rgb;
    const peak = Math.max(red, green, blue);
    if (peak >= DARK_LIT_PEAK_FLOOR || peak <= 0) return rgb;
    const lift = DARK_LIT_PEAK_FLOOR / peak;
    return [Math.min(255, red * lift), Math.min(255, green * lift), Math.min(255, blue * lift)];
}

type DotLatticeProps = Readonly<{
    columns: number;
    /** Row by row: 0 is an unlit dot, above it a lit one at that share of its full size, NaN no dot at all. */
    cells: readonly number[];
    pitch: number;
    tone: UsageStatCardTone;
    /** The unlit dots' ink. */
    field: string;
}>;

/** Decorative: what the dots say is written beside them, so the drawing itself stays out of the accessibility tree. */
export const DotLattice = React.memo(function DotLattice(props: DotLatticeProps) {
    const { columns, cells, pitch, tone } = props;
    const width = columns * pitch;
    const height = Math.ceil(cells.length / columns) * pitch;
    const body = PLANET_PALETTES[tone].body;
    // The light falls from the top left; a wide figure spends most of the ramp along its width.
    const fall = height * 1.6;
    const span = width * width + fall * fall;
    return (
        <Svg width={width} height={height} aria-hidden>
            {cells.map((value, index) => {
                const x = (index % columns + 0.5) * pitch;
                const y = (Math.floor(index / columns) + 0.5) * pitch;
                if (Number.isNaN(value)) return null;
                if (value <= 0) {
                    return <Circle key={index} cx={x} cy={y} r={pitch * DOT_RADIUS * UNLIT_SCALE} fill={props.field} />;
                }
                const sampled = PLANET_SAMPLER.inkDot(PLANET_SAMPLER.gradient(body, RAMP_END * (x * width + y * fall) / span), tone);
                const [red, green, blue] = tone === 'dark' ? liftDarkDot(sampled) : sampled;
                return <Circle key={index} cx={x} cy={y} r={pitch * DOT_RADIUS * value}
                    fill={`rgb(${Math.round(red)},${Math.round(green)},${Math.round(blue)})`} />;
            })}
        </Svg>
    );
});

const GLYPH_ROWS = 7;
/** 5×7 figures, 1 a lit dot. */
const GLYPHS: Readonly<Record<string, readonly string[]>> = {
    '0': ['01110', '10001', '10011', '10101', '11001', '10001', '01110'],
    '1': ['00100', '01100', '00100', '00100', '00100', '00100', '01110'],
    '2': ['01110', '10001', '00001', '00010', '00100', '01000', '11111'],
    '3': ['11110', '00001', '00001', '01110', '00001', '00001', '11110'],
    '4': ['00010', '00110', '01010', '10010', '11111', '00010', '00010'],
    '5': ['11111', '10000', '11110', '00001', '00001', '10001', '01110'],
    '6': ['00110', '01000', '10000', '11110', '10001', '10001', '01110'],
    '7': ['11111', '00001', '00010', '00100', '01000', '01000', '01000'],
    '8': ['01110', '10001', '10001', '01110', '10001', '10001', '01110'],
    '9': ['01110', '10001', '10001', '01111', '00001', '00010', '01100'],
    '.': ['0', '0', '0', '0', '0', '0', '1'],
    ',': ['00', '00', '00', '00', '00', '01', '10'],
    K: ['10001', '10010', '10100', '11000', '10100', '10010', '10001'],
    M: ['10001', '11011', '10101', '10101', '10001', '10001', '10001'],
    B: ['11110', '10001', '10001', '11110', '10001', '10001', '11110'],
    T: ['11111', '00100', '00100', '00100', '00100', '00100', '00100'],
    $: ['00100', '01111', '10100', '01110', '00101', '11110', '00100'],
};

/** The lattice `text` draws as, or null when a character has no dots (a localized unit, a name) and it stays type. */
export function readDotFigure(text: string): Readonly<{ columns: number; cells: readonly number[] }> | null {
    const glyphs = Array.from(text, character => GLYPHS[character]);
    if (glyphs.length === 0 || glyphs.some(glyph => glyph === undefined)) return null;
    const rows = Array.from({ length: GLYPH_ROWS }, (_, row) => glyphs.map(glyph => glyph![row]!));
    const columns = rows[0]!.reduce((sum, part) => sum + part.length, glyphs.length - 1);
    // Between two glyphs the lattice has a column with no dots at all, marked with NaN.
    return { columns, cells: rows.flatMap(parts => parts.flatMap((part, index) =>
        [...(index === 0 ? [] : [Number.NaN]), ...Array.from(part, Number)])) };
}
