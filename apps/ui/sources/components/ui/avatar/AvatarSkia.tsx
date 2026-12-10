import * as React from "react";
import { Canvas, Rect, Group, Skia } from "@shopify/react-native-skia";

const ELEMENTS = 64;
const GRID_SIZE = 8; // 8x8 grid

function hashCode(str: string): number {
    let hash = 0;
    for (let i = 0; i < str.length; i++) {
        const char = str.charCodeAt(i);
        hash = ((hash << 5) - hash) + char;
        hash = hash & hash;
    }
    return Math.abs(hash);
}

function getRandomColor(number: number, colors?: string[], range?: number): string {
    if (colors && range) {
        return colors[number % range];
    }

    const hue = (number * 137.508) % 360;
    return `hsl(${hue}, 45%, 65%)`;
}

const HSL_COLOR_RE = /hsl\((\d+),\s*(\d+)%,\s*(\d+)%\)/;

function hslToGrayscale(hslColor: string): string {
    if (hslColor.charCodeAt(0) === 35) return hslColor;
    const match = HSL_COLOR_RE.exec(hslColor);
    if (!match) return hslColor;

    const [, , , lightness] = match;
    return `hsl(0, 0%, ${lightness}%)`;
}

function generateColors(name: string, colors?: string[], monochrome?: boolean): string[] {
    const numFromName = hashCode(name);
    const range = colors?.length;

    const colorList = Array.from({ length: ELEMENTS }, (_, i) => {
        const color = getRandomColor(numFromName % (i + 1), colors, range);
        return monochrome ? hslToGrayscale(color) : color;
    });

    return colorList;
}

interface AvatarProps {
    id: string;
    title?: boolean;
    square?: boolean;
    size?: number;
    monochrome?: boolean;
}

const colors = ['#0a0310', '#49007e', '#ff005b', '#ff7d10', '#ffb238'];
const grayscaleColors = ['#070707', '#242424', '#575757', '#979797', '#bbbbbb'];

export const AvatarSkia = React.memo((props: AvatarProps) => {
    const { id, square, size = 48, monochrome } = props;

    const defaultColors = monochrome ? grayscaleColors : colors;
    const pixelColors = React.useMemo(
        () => generateColors(id, defaultColors, monochrome),
        [id, defaultColors, monochrome],
    );

    // Calculate cell size based on the avatar size
    const cellSize = size / GRID_SIZE;

    // Generate rect positions
    const rects = React.useMemo(() => {
        const positions: Array<{ x: number; y: number; colorIndex: number }> = [];
        let colorIndex = 0;

        for (let row = 0; row < GRID_SIZE; row++) {
            for (let col = 0; col < GRID_SIZE; col++) {
                positions.push({
                    x: col * cellSize,
                    y: row * cellSize,
                    colorIndex: colorIndex++
                });
            }
        }

        return positions;
    }, [cellSize]);

    // Create clipping path
    const clipPath = React.useMemo(() => {
        const builder = Skia.PathBuilder.Make();
        if (square) {
            builder.addRect(Skia.XYWHRect(0, 0, size, size));
        } else {
            builder.addRRect(Skia.RRectXY(Skia.XYWHRect(0, 0, size, size), size/2, size/2));
        }
        const path = builder.detach();
        builder.dispose();
        return path;
    }, [square, size]);

    React.useEffect(() => () => {
        clipPath.dispose?.();
    }, [clipPath]);

    const canvasStyle = React.useMemo(() => ({ width: size, height: size }), [size]);

    return (
        <Canvas style={canvasStyle}>
            <Group clip={clipPath}>
                {rects.map((rect, index) => (
                    <Rect
                        key={index}
                        x={rect.x}
                        y={rect.y}
                        width={cellSize}
                        height={cellSize}
                        color={pixelColors[rect.colorIndex]}
                    />
                ))}
            </Group>
        </Canvas>
    );
});