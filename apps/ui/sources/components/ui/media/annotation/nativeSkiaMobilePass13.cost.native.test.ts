import { beforeEach, describe, expect, it, vi } from 'vitest';

const skiaCounters = vi.hoisted(() => ({
    colorCalls: 0,
    createdFonts: [] as Array<{ typeface: unknown; size: number; disposed: number }>,
    createdPaints: [] as Array<{ disposed: number }>,
    createdPaths: [] as Array<{ disposed: number }>,
    createdSurfaces: [] as Array<{ disposed: number }>,
    createdSvgs: [] as Array<{ disposed: number }>,
    failSnapshot: false,
    loadedTypeface: { id: 'inter-semibold' },
}));

vi.mock('expo-asset', () => ({
    Asset: {
        fromModule: () => ({
            localUri: 'file:///fonts/Inter-SemiBold.ttf',
            uri: 'file:///fonts/Inter-SemiBold.ttf',
            downloadAsync: vi.fn(async () => {}),
        }),
    },
}));

vi.mock('@/assets/fonts/Inter-SemiBold.ttf', () => ({ default: 1 }));

vi.mock('@shopify/react-native-skia', () => ({
    BlendMode: { Multiply: 1, SrcOver: 0 },
    PaintStyle: { Fill: 0, Stroke: 1 },
    StrokeCap: { Round: 1 },
    StrokeJoin: { Round: 1 },
    Skia: {
        Color: (value: string) => {
            skiaCounters.colorCalls += 1;
            return new Float32Array([value.length / 255, 0.25, 0.5, 1]);
        },
        Data: {
            fromURI: vi.fn(async () => ({ dispose: vi.fn() })),
        },
        Typeface: {
            MakeFreeTypeFaceFromData: vi.fn(() => skiaCounters.loadedTypeface),
        },
        Font: (typeface: unknown, size: number) => {
            const record = { typeface, size, disposed: 0 };
            skiaCounters.createdFonts.push(record);
            return {
                getTextWidth: (text: string) => text.length * size * 0.5,
                dispose: () => {
                    record.disposed += 1;
                },
            };
        },
        Paint: () => {
            const record = { disposed: 0 };
            skiaCounters.createdPaints.push(record);
            return {
                setAntiAlias: vi.fn(),
                setAlphaf: vi.fn(),
                setBlendMode: vi.fn(),
                setStyle: vi.fn(),
                setColor: vi.fn(),
                setStrokeWidth: vi.fn(),
                setStrokeCap: vi.fn(),
                setStrokeJoin: vi.fn(),
                dispose: () => {
                    record.disposed += 1;
                },
            };
        },
        Path: {
            MakeFromSVGString: () => {
                const record = { disposed: 0 };
                skiaCounters.createdPaths.push(record);
                return {
                    dispose: () => {
                        record.disposed += 1;
                    },
                };
            },
        },
        Image: {
            MakeImageFromEncoded: () => null,
        },
        SVG: {
            MakeFromData: () => {
                const record = { disposed: 0 };
                skiaCounters.createdSvgs.push(record);
                return {
                    dispose: () => {
                        record.disposed += 1;
                    },
                };
            },
        },
        FontMgr: {
            System: () => ({}),
        },
        Surface: {
            Make: () => {
                const record = { disposed: 0 };
                skiaCounters.createdSurfaces.push(record);
                return {
                    getCanvas: () => ({ drawSvg: vi.fn() }),
                    flush: vi.fn(),
                    makeImageSnapshot: () => {
                        if (skiaCounters.failSnapshot) throw new Error('snapshot-boom');
                        return { kind: 'snapshot' };
                    },
                    dispose: () => {
                        record.disposed += 1;
                    },
                };
            },
        },
    },
}));

describe('native Skia mobile pass 13 cost and lifecycle contracts', () => {
    beforeEach(() => {
        skiaCounters.colorCalls = 0;
        skiaCounters.createdFonts = [];
        skiaCounters.createdPaints = [];
        skiaCounters.createdPaths = [];
        skiaCounters.createdSurfaces = [];
        skiaCounters.createdSvgs = [];
        skiaCounters.failSnapshot = false;
    });

    it('disposes SkSurface and SkSVG after decoding an SVG annotation image and on failure', async () => {
        const { decodeAnnotationImage } = await import('./decodeAnnotationImage.native');
        const snapshot = decodeAnnotationImage({} as never, { width: 1024, height: 768 });
        expect(snapshot).toEqual({ kind: 'snapshot' });
        expect(skiaCounters.createdSurfaces).toHaveLength(1);
        expect(skiaCounters.createdSurfaces[0]!.disposed).toBe(1);
        expect(skiaCounters.createdSvgs).toHaveLength(1);
        expect(skiaCounters.createdSvgs[0]!.disposed).toBe(1);

        skiaCounters.failSnapshot = true;
        expect(() => decodeAnnotationImage({} as never, { width: 1024, height: 768 })).toThrow('snapshot-boom');
        expect(skiaCounters.createdSurfaces[1]!.disposed).toBe(1);
        expect(skiaCounters.createdSvgs[1]!.disposed).toBe(1);
    });

    it('disposes every SkPath and SkPaint in drawMarkGeometry and caches SkFont across draws and measures', async () => {
        vi.resetModules();
        const { drawMarkGeometry } = await import('./drawMarkSkia.native');
        const { loadMarkTypeface, measureMarkText } = await import('./markTextFont.native');

        const drawPath = vi.fn();
        const drawText = vi.fn();
        const canvas = { drawPath, drawText } as never;

        // Repeated text measurements across 2 font sizes should reuse cached SkFont instances.
        for (let i = 0; i < 6; i += 1) {
            expect(measureMarkText('hello', 16)).toBeGreaterThan(0);
            expect(measureMarkText('world', 20)).toBeGreaterThan(0);
        }
        expect(skiaCounters.createdFonts).toHaveLength(2);
        expect(skiaCounters.createdFonts.every((font) => font.disposed === 0)).toBe(true);

        drawMarkGeometry(canvas, {
            bounds: { x: 0, y: 0, width: 60, height: 60 },
            paths: [
                { d: 'M0 0 L10 10', fill: '#ff0000', stroke: '#00ff00', strokeWidth: 2, opacity: 0.8 },
                { d: 'M1 1 L5 5', stroke: '#0000ff', blendMode: 'multiply', opacity: 0.35 },
                { d: 'M2 2 L8 8', fill: '#112233' },
            ],
            texts: [
                { text: 'A', x: 10, y: 20, fontSize: 16, color: '#ffffff', align: 'center' },
                { text: 'B', x: 30, y: 40, fontSize: 20, color: '#000000', align: 'left' },
                { text: 'C', x: 50, y: 60, fontSize: 16, color: '#123456', align: 'center' },
            ],
        });

        expect(drawPath).toHaveBeenCalledTimes(4);
        expect(drawText).toHaveBeenCalledTimes(3);
        expect(skiaCounters.createdPaths).toHaveLength(3);
        expect(skiaCounters.createdPaths.every((path) => path.disposed === 1)).toBe(true);
        expect(skiaCounters.createdPaints.length).toBeGreaterThan(0);
        expect(skiaCounters.createdPaints.every((paint) => paint.disposed === 1)).toBe(true);
        // Drawing text marks at already-cached sizes allocates 0 additional SkFonts.
        expect(skiaCounters.createdFonts).toHaveLength(2);

        // Once the bundled typeface finishes loading, fallback fonts are disposed and replaced cleanly.
        await loadMarkTypeface();
        expect(skiaCounters.createdFonts[0]!.disposed).toBe(1);
        expect(skiaCounters.createdFonts[1]!.disposed).toBe(1);
        expect(measureMarkText('loaded', 16)).toBeGreaterThan(0);
        expect(skiaCounters.createdFonts).toHaveLength(3);
        expect(skiaCounters.createdFonts[2]!.typeface).toBe(skiaCounters.loadedTypeface);
    });

    it('hoists Skia.Color(ink) and reuses one Float32Array(4) across all dots in paintNativePlanetDots', async () => {
        const { paintNativePlanetDots } = await import('../../../atmosphere/planetCanvasPaintDots.native');
        const dots = Array.from({ length: 300 }, (_, i) => ({
            x: i,
            y: i * 2,
            r: 1.5,
            rgb: [i % 256, (i * 3) % 256, (i * 7) % 256] as const,
            opacity: 0.5,
        }));

        const observedBuffers = new Set<unknown>();
        const observedFirstRgb: number[] = [];
        const paint = {
            setColor: vi.fn((color: Float32Array) => {
                observedBuffers.add(color);
                if (observedFirstRgb.length < 4) {
                    observedFirstRgb.push(color[0]!, color[1]!, color[2]!, color[3]!);
                }
            }),
            setAlphaf: vi.fn(),
        } as never;
        const canvas = { drawCircle: vi.fn() } as never;

        paintNativePlanetDots(canvas, paint, dots, '#336699');
        expect(skiaCounters.colorCalls).toBe(1);
        expect((canvas as unknown as { drawCircle: ReturnType<typeof vi.fn> }).drawCircle).toHaveBeenCalledTimes(300);

        observedBuffers.clear();
        observedFirstRgb.length = 0;
        paintNativePlanetDots(canvas, paint, dots);
        expect(observedBuffers.size).toBe(1);
        expect(observedFirstRgb).toEqual([0, 0, 0, 1]);
        expect((canvas as unknown as { drawCircle: ReturnType<typeof vi.fn> }).drawCircle).toHaveBeenCalledTimes(600);
    });
});
