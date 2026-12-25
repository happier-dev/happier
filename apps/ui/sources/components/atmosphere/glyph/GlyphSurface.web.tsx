import * as React from 'react';
import { StyleSheet, View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import {
    createGlyphFrameSampler,
    glyphDigitStepS,
    glyphFieldDurationS,
    glyphFieldRippleLifeS,
    glyphFieldTrailLifeS,
    type GlyphLayer,
} from '@happier-dev/brand/glyph-scene';

import { registerWebCanvasReplay, releaseCanvasBackingStore } from '@/components/ui/media/canvasBackingStore';
import { useReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';

import { useGlyphClock } from '../moments/useMomentClock';
import type { GlyphSurfaceProps, GlyphSurfaceReadiness, WebGlyphSurfaceWarmup } from './glyphSurfaceTypes';

type Backend = typeof import('./glyphPainter.web');
type Prepared = {
    backend: Backend;
    painter: ReturnType<Backend['createWebGlyphPainter']>;
    atlas: Awaited<ReturnType<Backend['warmWebGlyphAtlas']>>;
};

export type { GlyphSurfaceProps, GlyphSurfaceReadiness, GlyphMotion } from './glyphSurfaceTypes';

const defaultCell = [8, 16] as const;
const readPixelRatio = () => typeof window === 'undefined' ? 1 : window.devicePixelRatio || 1;
const atlasGrid = (w: number, h: number, dpr: number) => ({
    cell: [Math.round(w * dpr), Math.round(h * dpr)] as const,
    cols: 0, rows: 0, origin: [0, 0] as const,
});

function appendVisualSignature(parts: string[], value: unknown, depth: number): boolean {
    if (depth > 8) return false;
    if (value === null) { parts.push('null'); return true; }
    if (value === undefined) { parts.push('undef'); return true; }
    const kind = typeof value;
    if (kind === 'number') {
        parts.push(Number.isFinite(value as number) ? String(value) : 'NaN');
        return true;
    }
    if (kind === 'boolean') { parts.push(value ? '1' : '0'); return true; }
    if (kind === 'string') { parts.push(JSON.stringify(value)); return true; }
    if (kind !== 'object') return false;
    if (Array.isArray(value)) {
        parts.push('[');
        for (let i = 0; i < value.length; i += 1) {
            if (i > 0) parts.push(',');
            if (!appendVisualSignature(parts, value[i], depth + 1)) return false;
        }
        parts.push(']');
        return true;
    }
    if (ArrayBuffer.isView(value)) {
        // Key small numeric typed arrays (e.g. createLoadingMarkScene's 22-particle Float32Array)
        // so still-frame caching skips megabyte RGBA pixel hashing without unbounded key strings.
        if (value instanceof DataView || value.byteLength > 2048) return false;
        const view = value as unknown as ArrayLike<number>;
        parts.push(value.constructor.name, '[');
        for (let i = 0; i < view.length; i += 1) {
            if (i > 0) parts.push(',');
            const item = view[i]!;
            parts.push(Number.isFinite(item) ? String(item) : 'NaN');
        }
        parts.push(']');
        return true;
    }
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) return false;
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record).sort();
    parts.push('{');
    let wrote = false;
    for (let i = 0; i < keys.length; i += 1) {
        const key = keys[i]!;
        const entry = record[key];
        if (entry === undefined) continue;
        if (wrote) parts.push(',');
        wrote = true;
        parts.push(key, ':');
        if (!appendVisualSignature(parts, entry, depth + 1)) return false;
    }
    parts.push('}');
    return true;
}

let loadedWebGlyphBackend: Backend | null = null;
function loadWebGlyphBackend(): Promise<Backend> {
    if (loadedWebGlyphBackend) return Promise.resolve(loadedWebGlyphBackend);
    return import('./glyphPainter.web').then((backend) => {
        loadedWebGlyphBackend = backend;
        return backend;
    });
}

/**
 * Canonicalizes layers whose transient motion has mathematically completed into their
 * equivalent resting form so `field-calm` settle -> `motion=null` hits the exact same still cache key.
 * Matches `packages/brand/glyph-field.mjs` (`phase = phaseS + glyphFieldPhase(elapsedS)`) and
 * `packages/brand/glyph-scene.mjs` (`progress = smooth((time - startS) / durationS)`).
 */
function hasExtraFieldPlanetKeys(planet: Record<string, unknown>): boolean {
    for (const key in planet) {
        if (!Object.hasOwn(planet, key)) continue;
        if (key !== 'cx' && key !== 'cy' && key !== 'R' && planet[key] !== undefined) return true;
    }
    return false;
}

function canonicalizeLayersForStillKey(layers: readonly GlyphLayer[], seconds: number): readonly GlyphLayer[] {
    let changed = false;
    const out: GlyphLayer[] = new Array(layers.length);
    for (let i = 0; i < layers.length; i += 1) {
        const layer = layers[i]!;
        if (layer.kind === 'field') {
            const isSettledAnimated = layer.mode === 'animated'
                && layer.elapsedS !== undefined && layer.elapsedS >= glyphFieldDurationS
                && layer.stampTimeS !== undefined
                && !(layer.stirs?.some((s) => layer.stampTimeS! >= s.at && layer.stampTimeS! - s.at < glyphFieldTrailLifeS) ?? false)
                && !(layer.ripples?.some((r) => layer.stampTimeS! >= r.at && layer.stampTimeS! - r.at < glyphFieldRippleLifeS) ?? false);
            if (isSettledAnimated || layer.mode === 'still') {
                const planet = layer.planet;
                const planetHasExtraKeys = planet !== undefined && hasExtraFieldPlanetKeys(planet as unknown as Record<string, unknown>);
                const hasEmptyQuiet = layer.quiet !== undefined && layer.quiet.length === 0;
                const hasDefaultSeed = layer.seed === 0;
                const hasDefaultStrength = layer.strength === 1;
                const hasDefaultPhase = layer.phaseS === 0;
                const needsCanonicalField = isSettledAnimated
                    || layer.elapsedS !== undefined
                    || layer.stampTimeS !== undefined
                    || layer.stirs !== undefined
                    || layer.ripples !== undefined
                    || planetHasExtraKeys
                    || hasEmptyQuiet
                    || hasDefaultSeed
                    || hasDefaultStrength
                    || hasDefaultPhase;
                if (needsCanonicalField) {
                    changed = true;
                    out[i] = {
                        ...layer,
                        mode: 'still',
                        elapsedS: undefined,
                        stampTimeS: undefined,
                        stirs: undefined,
                        ripples: undefined,
                        ...(hasEmptyQuiet ? { quiet: undefined } : {}),
                        ...(hasDefaultSeed ? { seed: undefined } : {}),
                        ...(hasDefaultStrength ? { strength: undefined } : {}),
                        ...(hasDefaultPhase ? { phaseS: undefined } : {}),
                        ...(planet ? { planet: { cx: planet.cx, cy: planet.cy, R: planet.R } } : {}),
                    };
                    continue;
                }
            }
        }
        if (layer.kind === 'planet') {
            const settleDone = layer.settle !== undefined
                && seconds >= (layer.settle.startS ?? 0) + layer.settle.durationS;
            const hasDefaultIntensity = layer.intensity === 'full';
            const hasDefaultSoft = layer.soft === false;
            const hasDefaultDigits = layer.digits === false;
            const hasIgnoredDigitTime = !layer.digits && layer.digitTimeS !== undefined;
            const quantizedDigitTime = layer.digits && typeof layer.digitTimeS === 'number' && Number.isFinite(layer.digitTimeS)
                ? Math.floor(layer.digitTimeS / glyphDigitStepS) * glyphDigitStepS
                : layer.digitTimeS;
            const hasUnquantizedDigitTime = Boolean(layer.digits) && quantizedDigitTime !== layer.digitTimeS;
            if (settleDone || hasDefaultIntensity || hasDefaultSoft || hasDefaultDigits || hasIgnoredDigitTime || hasUnquantizedDigitTime) {
                changed = true;
                out[i] = {
                    ...layer,
                    ...(settleDone ? { settle: undefined } : {}),
                    ...(hasDefaultIntensity ? { intensity: undefined } : {}),
                    ...(hasDefaultSoft ? { soft: undefined } : {}),
                    ...(hasDefaultDigits ? { digits: undefined } : {}),
                    ...(hasIgnoredDigitTime ? { digitTimeS: undefined } : {}),
                    ...(hasUnquantizedDigitTime ? { digitTimeS: quantizedDigitTime } : {}),
                };
                continue;
            }
        }
        out[i] = layer;
    }
    return changed ? out : layers;
}

function fmtNum(value: number | undefined): string {
    return value === undefined ? '' : Number.isFinite(value) ? String(value) : 'NaN';
}

/**
 * Allocation-free fast encoder for resting field and planet layers.
 * Falls back to appendVisualSignature if any non-standard property is present.
 */
function tryEncodeCanonicalRestingLayer(layer: GlyphLayer): string | null {
    const rec = layer as unknown as Record<string, unknown>;
    if (layer.kind === 'field' && (layer.mode === 'still' || layer.mode === 'off')) {
        for (const k in rec) {
            if (!Object.hasOwn(rec, k) || rec[k] === undefined) continue;
            if (k !== 'kind' && k !== 'mode' && k !== 'quiet' && k !== 'seed' && k !== 'strength' && k !== 'phaseS' && k !== 'planet') {
                return null;
            }
        }
        let quietPart = '';
        if (layer.quiet && layer.quiet.length > 0) {
            for (let i = 0; i < layer.quiet.length; i += 1) {
                const q = layer.quiet[i] as Record<string, unknown>;
                for (const qk in q) {
                    if (!Object.hasOwn(q, qk) || q[qk] === undefined) continue;
                    if (qk !== 'x' && qk !== 'y' && qk !== 'width' && qk !== 'height' && qk !== 'level' && qk !== 'feather') {
                        return null;
                    }
                }
                const qr = layer.quiet[i]!;
                quietPart += `(${fmtNum(qr.x)},${fmtNum(qr.y)},${fmtNum(qr.width)},${fmtNum(qr.height)},${fmtNum(qr.level)},${fmtNum(qr.feather)})`;
            }
        }
        const p = layer.planet;
        const planetPart = p ? `${fmtNum(p.cx)},${fmtNum(p.cy)},${fmtNum(p.R)}` : '';
        return `F|${layer.mode}|${fmtNum(layer.seed)}|${fmtNum(layer.strength)}|${fmtNum(layer.phaseS)}|${planetPart}|${quietPart}`;
    }
    if (layer.kind === 'planet') {
        for (const k in rec) {
            if (!Object.hasOwn(rec, k) || rec[k] === undefined) continue;
            if (k !== 'kind' && k !== 'geometry' && k !== 'intensity' && k !== 'digits' && k !== 'digitTimeS' && k !== 'fade' && k !== 'soft') {
                return null;
            }
        }
        const g = layer.geometry as unknown as Record<string, unknown> | undefined;
        if (!g || typeof g !== 'object') return null;
        for (const gk in g) {
            if (!Object.hasOwn(g, gk) || g[gk] === undefined) continue;
            if (gk !== 'cx' && gk !== 'cy' && gk !== 'R' && gk !== 'rotate' && gk !== 'halo') return null;
        }
        const halo = layer.geometry.halo as Record<string, unknown> | undefined;
        let haloPart = '';
        if (halo) {
            for (const hk in halo) {
                if (!Object.hasOwn(halo, hk) || halo[hk] === undefined) continue;
                if (hk !== 'top' && hk !== 'right' && hk !== 'bottom' && hk !== 'left') return null;
            }
            const h = layer.geometry.halo!;
            haloPart = `${fmtNum(h.top)},${fmtNum(h.right)},${fmtNum(h.bottom)},${fmtNum(h.left)}`;
        }
        const fade = layer.fade as Record<string, unknown> | undefined;
        let fadePart = '';
        if (fade) {
            for (const fk in fade) {
                if (!Object.hasOwn(fade, fk) || fade[fk] === undefined) continue;
                if (fk !== 'from' && fk !== 'to') return null;
            }
            fadePart = `${fmtNum(layer.fade!.from)},${fmtNum(layer.fade!.to)}`;
        }
        return `P|${fmtNum(layer.geometry.cx)},${fmtNum(layer.geometry.cy)},${fmtNum(layer.geometry.R)},${fmtNum(layer.geometry.rotate)}|${haloPart}|${layer.intensity ?? ''}|${layer.digits ? 1 : 0}|${fmtNum(layer.digitTimeS)}|${fadePart}|${layer.soft ? 1 : 0}`;
    }
    return null;
}

function buildStaticLayersSignature(layers: readonly GlyphLayer[]): string | null {
    const len = layers.length;
    if (len === 0) return '[]';
    if (len === 1) {
        const fast0 = tryEncodeCanonicalRestingLayer(layers[0]!);
        if (fast0 !== null) return fast0;
    } else if (len === 2) {
        const fast0 = tryEncodeCanonicalRestingLayer(layers[0]!);
        if (fast0 !== null) {
            const fast1 = tryEncodeCanonicalRestingLayer(layers[1]!);
            if (fast1 !== null) return `${fast0};${fast1}`;
        }
    }
    const parts: string[] = [];
    return appendVisualSignature(parts, layers, 0) ? parts.join('') : null;
}

/**
 * Matches `createGlyphFrameSampler` in `@happier-dev/brand/glyph-scene`:
 * only layers whose sampling actually reads `motion.time` need `seconds` in the still cache key.
 * Static resting planets (explicit `digitTimeS`, no unfinished `assemble`/`fall`/`settle`) and settled `still` fields
 * produce bit-identical frames regardless of whether `motion` ended at `seconds=5` or `motion=null` (`seconds=0`).
 */
function layersDependOnSampleTime(layers: readonly GlyphLayer[]): boolean {
    for (let i = 0; i < layers.length; i += 1) {
        const layer = layers[i]!;
        if (layer.kind === 'placed') continue;
        if (layer.kind === 'field') {
            if (layer.mode === 'off' || layer.mode === 'still') continue;
            if (layer.stampTimeS === undefined || layer.elapsedS === undefined) return true;
            continue;
        }
        if (layer.kind === 'planet') {
            if (layer.assemble !== undefined || layer.fall !== undefined || layer.settle !== undefined) return true;
            if (layer.digits && layer.digitTimeS === undefined) return true;
            continue;
        }
        return true;
    }
    return false;
}

export function warmGlyphSurface(): WebGlyphSurfaceWarmup {
    const dpr = readPixelRatio();
    const atlas = loadWebGlyphBackend().then(backend => backend.warmWebGlyphAtlas(atlasGrid(...defaultCell, dpr), dpr));
    // The boot can settle to Still before any canvas consumes this preparation.
    void atlas.catch(() => {});
    return { dpr, atlas };
}

export const GlyphSurface = React.memo(function GlyphSurface({
    width, height, scene, motion = null, theme: themeOverride, cell, pixelRatio, style, testID, onReady, onPaint, onWebPaint, drawAtRef, warmWhenHidden, warmup, viewport, digitCadence, copyLastWebFrame,
}: GlyphSurfaceProps) {
    const { theme: appTheme } = useUnistyles();
    const theme = themeOverride ?? (appTheme.dark ? 'dark' : 'light');
    const reduced = useReducedMotionPreference();
    const dpr = pixelRatio ?? readPixelRatio();
    const pixelWidth = Math.round(width * dpr), pixelHeight = Math.round(height * dpr);
    const [cellW, cellH] = cell ?? defaultCell;
    const webgl = React.useRef<HTMLCanvasElement>(null);
    const still = React.useRef<HTMLCanvasElement>(null);
    const prepared = React.useRef<Prepared | null>(null);
    const currentCanvas = React.useRef<HTMLCanvasElement>(null);
    const [ready, setReady] = React.useState<GlyphSurfaceReadiness | null>(null);
    const sample = React.useMemo(createGlyphFrameSampler, []);
    const onReadyRef = React.useRef(onReady);
    onReadyRef.current = onReady;
    const onPaintRef = React.useRef(onPaint);
    onPaintRef.current = onPaint;
    const onWebPaintRef = React.useRef(onWebPaint);
    onWebPaintRef.current = onWebPaint;
    const lastPaintRef = React.useRef<Readonly<{
        state: Prepared;
        target: HTMLCanvasElement;
        scene: GlyphSurfaceProps['scene'];
        layersKey: string | null;
        seconds: number;
        digitSeconds: number;
        width: number;
        height: number;
        pixelWidth: number;
        pixelHeight: number;
        dpr: number;
        theme: string;
        cellW: number;
        cellH: number;
        readiness: GlyphSurfaceReadiness | null;
    }> | null>(null);

    React.useEffect(() => {
        const canvas = webgl.current;
        if (!canvas) return;
        currentCanvas.current = canvas;
        let disposed = false;
        let painter: Prepared['painter'] | undefined;
        const stillCanvas = still.current;
        setReady(null);
        paintedStatus.current = null;
        lastPaintRef.current = null;
        void loadWebGlyphBackend().then(async backend => {
            if (disposed) return;
            painter = backend.createWebGlyphPainter(canvas, () => {
                canvas.dataset.glyphContextLost = String(painter?.lost ?? 0);
                lastPaintRef.current = null;
                if (prepared.current) setReady('still');
            }, (restored) => {
                canvas.dataset.glyphLinked = String(restored);
                lastPaintRef.current = null;
                if (prepared.current) setReady(restored ? 'ready' : 'still');
            });
            const atlas = await (warmup && 'atlas' in warmup && warmup.dpr === dpr && cellW === defaultCell[0] && cellH === defaultCell[1]
                ? warmup.atlas : backend.warmWebGlyphAtlas(atlasGrid(cellW, cellH, dpr), dpr));
            if (disposed) return;
            canvas.dataset.glyphRenderer = painter.renderer ?? 'unavailable';
            canvas.dataset.glyphLinked = String(painter.ready);
            prepared.current = { backend, painter, atlas };
            setReady(painter.ready ? 'ready' : 'still');
        }).catch(() => {
            if (disposed) return;
            canvas.dataset.glyphRenderer = painter?.renderer ?? 'unavailable';
            canvas.dataset.glyphLinked = String(painter?.ready ?? false);
            setReady('still');
        });
        return () => {
            disposed = true;
            currentCanvas.current = null;
            prepared.current = null;
            lastPaintRef.current = null;
            painter?.dispose(() => currentCanvas.current !== canvas);
            releaseCanvasBackingStore(stillCanvas);
        };
    }, [cellW, cellH, dpr, warmup]);

    const readiness = reduced && ready ? 'still' : ready;
    const paintedStatus = React.useRef<GlyphSurfaceReadiness | null>(null);
    const lastWebFrame = React.useRef<ReturnType<ReturnType<typeof createGlyphFrameSampler>> | null>(null);
    React.useLayoutEffect(() => {
        if (!copyLastWebFrame || !webgl.current) return;
        const unregister = registerWebCanvasReplay(webgl.current, () => {
            const state = prepared.current;
            if (state && lastWebFrame.current) state.painter.paint(lastWebFrame.current, state.atlas);
        });
        return () => {
            unregister();
            lastWebFrame.current = null;
        };
    }, [copyLastWebFrame, dpr, cellH, cellW]);
    const paint = React.useCallback((seconds: number, digitSeconds = 0) => {
        // Backend loss/restoration changes the paint target even if motion stays reduced.
        const state = ready ? prepared.current : null;
        const canvas = webgl.current;
        const staticCanvas = still.current;
        if (!canvas || !staticCanvas || pixelWidth <= 0 || pixelHeight <= 0) return;
        const expectedTarget = state ? (state.painter.ready ? canvas : staticCanvas) : null;
        const canReuseStaticFrame = motion === null || readiness === 'still';
        const lastPaint = lastPaintRef.current;
        if (state && expectedTarget && canReuseStaticFrame && lastPaint
            && lastPaint.state === state
            && lastPaint.target === expectedTarget
            && lastPaint.scene === scene
            && lastPaint.seconds === seconds
            && lastPaint.digitSeconds === digitSeconds
            && lastPaint.width === width
            && lastPaint.height === height
            && lastPaint.pixelWidth === pixelWidth
            && lastPaint.pixelHeight === pixelHeight
            && lastPaint.dpr === dpr
            && lastPaint.theme === theme
            && lastPaint.cellW === cellW
            && lastPaint.cellH === cellH
            && lastPaint.readiness === readiness
            && expectedTarget.width === pixelWidth
            && expectedTarget.height === pixelHeight) {
            return;
        }
        const start = performance.now();
        const layers = typeof scene === 'function' ? scene(seconds, readiness ?? undefined, digitSeconds) : scene;
        const canKeyStillLayers = state !== null && (canReuseStaticFrame || !state.painter.ready);
        const canonicalLayers = canKeyStillLayers ? canonicalizeLayersForStillKey(layers, seconds) : layers;
        const layersKey = canKeyStillLayers
            ? buildStaticLayersSignature(canonicalLayers)
            : null;
        const needsSampleTime = layersKey !== null && layersDependOnSampleTime(canonicalLayers);
        if (state && expectedTarget && canReuseStaticFrame && layersKey !== null && lastPaint
            && lastPaint.state === state
            && lastPaint.target === expectedTarget
            && lastPaint.layersKey === layersKey
            && (!needsSampleTime || lastPaint.seconds === seconds)
            && lastPaint.width === width
            && lastPaint.height === height
            && lastPaint.pixelWidth === pixelWidth
            && lastPaint.pixelHeight === pixelHeight
            && lastPaint.dpr === dpr
            && lastPaint.theme === theme
            && lastPaint.cellW === cellW
            && lastPaint.cellH === cellH
            && lastPaint.readiness === readiness
            && expectedTarget.width === pixelWidth
            && expectedTarget.height === pixelHeight) {
            // The glyphs are unchanged, but what the caller draws around them may not be.
            lastPaintRef.current = { ...lastPaint, scene, seconds, digitSeconds };
            onWebPaintRef.current?.(expectedTarget);
            return;
        }
        let target: HTMLCanvasElement | null = null;
        if (state) {
            target = expectedTarget!;
            if (target.width !== pixelWidth) target.width = pixelWidth;
            if (target.height !== pixelHeight) target.height = pixelHeight;
            const stillSceneKey = !state.painter.ready && !copyLastWebFrame && layersKey !== null
                ? `${pixelWidth}x${pixelHeight}:${dpr}:${theme}:${cellW}x${cellH}:${needsSampleTime ? seconds : 'static'}:${state.backend.readWebGlyphAtlasDigest(state.atlas)}:${layersKey}`
                : undefined;
            if (stillSceneKey && state.backend.paintCachedWebStill(target, stillSceneKey, pixelWidth, pixelHeight)) {
                // Reused cached offscreen still bitmap directly, skipping both glyph-scene sampling and CPU rasterization.
            } else {
                const frame = sample({ view: { w: width, h: height }, dpr, theme, layers, cell: [cellW, cellH] }, { time: seconds });
                if (copyLastWebFrame) lastWebFrame.current = frame;
                if (state.painter.ready) state.painter.paint(frame, state.atlas);
                else state.backend.paintWebStill(target, frame, state.atlas, stillSceneKey);
            }
            lastPaintRef.current = canReuseStaticFrame ? {
                state, target, scene, layersKey, seconds, digitSeconds, width, height, pixelWidth, pixelHeight, dpr, theme, cellW, cellH, readiness,
            } : null;
        } else {
            lastPaintRef.current = null;
        }
        canvas.style.visibility = target === canvas ? 'visible' : 'hidden';
        staticCanvas.style.visibility = target === staticCanvas ? 'visible' : 'hidden';
        onWebPaintRef.current?.(target);
        if (readiness && paintedStatus.current !== readiness) {
            paintedStatus.current = readiness;
            if (target) canvas.dataset.glyphFirstDrawMs = String(performance.now() - start);
            onReadyRef.current?.(readiness);
        }
        onPaintRef.current?.();
    }, [cellH, cellW, copyLastWebFrame, dpr, height, motion, pixelHeight, pixelWidth, ready, readiness, sample, scene, theme, width]);
    React.useImperativeHandle(drawAtRef, () => readiness ? paint : (() => {}), [paint, readiness]);
    useGlyphClock(motion, readiness, paint, warmWhenHidden, viewport, digitCadence);

    return <View pointerEvents="none" testID={testID} style={[style, { width, height }]}>
        <canvas key={`gl-${dpr}-${cellW}-${cellH}`} ref={webgl} width={0} height={0} aria-hidden style={{ ...StyleSheet.absoluteFill, width, height, visibility: 'hidden' }} />
        <canvas key={`still-${dpr}-${cellW}-${cellH}`} ref={still} width={0} height={0} aria-hidden style={{ ...StyleSheet.absoluteFill, width, height, visibility: 'hidden' }} />
    </View>;
});
