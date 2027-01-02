import { createPlanetDots, type PlanetTheme } from "@happier-dev/brand/planet";
import { setImmediate as nextTurn } from "node:timers/promises";

const SIZE = 220;
const POSITIONS = 24;

/** One lattice, seen with the light at every position around it. Dots name a palette entry, or -1 for no light. */
type PlanetScene = Readonly<{
    size: number;
    radius: number;
    palette: readonly string[];
    dots: readonly (readonly [x: number, y: number, body: 0 | 1])[];
    positions: readonly (readonly number[])[];
}>;

/** Position 0 is full, half way round the light stands behind the planet. */
function lightAt(position: number): readonly [number, number, number] {
    const angle = (position / POSITIONS) * 2 * Math.PI;
    const light = [Math.sin(angle) * 0.95, -0.38, Math.cos(angle)] as const;
    const length = Math.hypot(...light);
    return [light[0] / length, light[1] / length, light[2] / length];
}

async function drawScene(theme: PlanetTheme): Promise<PlanetScene> {
    const palette: string[] = [];
    const places = new Map<number, Readonly<{ x: number; y: number; radius: number }>>();
    const lit: Map<number, number>[] = [];
    for (let position = 0; position < POSITIONS; position += 1) {
        // Home keeps answering other requests between two positions.
        await nextTurn();
        const colors = new Map<number, number>();
        for (const dot of createPlanetDots({ size: SIZE, rows: 50, theme, halo: 0.8, light: lightAt(position) })) {
            const opacity = Math.round(dot.opacity * 15) / 15;
            if (opacity < 0.04) continue;
            places.set(dot.id, places.get(dot.id) ?? dot);
            // Near colors share an entry, which keeps the page small.
            const color = [...dot.rgb.map(channel => Math.min(255, Math.round(channel / 12) * 12)), Number(opacity.toFixed(2))].join(",");
            const known = palette.indexOf(color);
            colors.set(dot.id, known >= 0 ? known : palette.push(color) - 1);
        }
        lit.push(colors);
    }
    const ids = [...places.keys()].sort((a, b) => a - b);
    const dots = [...places].sort(([a], [b]) => a - b).map(([, dot]) => dot);
    return {
        size: SIZE,
        radius: Number(Math.max(...dots.map(dot => dot.radius)).toFixed(2)),
        palette,
        dots: dots.map(({ x, y }) => [
            Number(x.toFixed(2)), Number(y.toFixed(2)), Math.hypot(x - SIZE / 2, y - SIZE / 2) <= SIZE * 0.4 ? 1 : 0,
        ]),
        positions: lit.map(colors => ids.map(id => colors.get(id) ?? -1)),
    };
}

/** The brand planet over the card's horizon, drawn once per Home process. */
export async function drawSessionRequestCardPlanet(): Promise<Readonly<Record<PlanetTheme, PlanetScene>>> {
    return { light: await drawScene("light"), dark: await drawScene("dark") };
}
