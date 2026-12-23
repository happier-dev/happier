import type { GlyphFrame, GlyphGrid } from '@happier-dev/brand/glyph-scene';

import { releaseCanvasBackingStore } from '@/components/ui/media/canvasBackingStore';

import { planetCanvasFonts } from './glyphAtlas.web';
import { glyphAtlasColumns } from './glyphAtlasLayout';
import { createGlyphRasterCanvases, rasterGlyphFrame, releaseGlyphRasterScratch, warmGlyphAtlas, type GlyphAtlasPixels } from './glyphRaster.web';

const spriteVertex = `#version 300 es
precision highp float;
layout(location=0) in vec2 centre;
layout(location=1) in float glyph;
layout(location=2) in vec4 colour;
uniform vec2 size;
uniform vec2 cell;
out vec2 uv;
out vec4 ink;
out vec2 pixel;
void main() {
    vec2 corner = vec2(gl_VertexID & 1, gl_VertexID >> 1);
    vec2 point = centre + (corner - 0.5) * cell;
    gl_Position = vec4(point / size * vec2(2., -2.) + vec2(-1., 1.), 0., 1.);
    uv = vec2((glyph + corner.x) / ${glyphAtlasColumns}.0, corner.y);
    ink = colour;
    pixel = point;
}`;
const spriteFragment = `#version 300 es
precision highp float;
in vec2 uv;
in vec4 ink;
in vec2 pixel;
uniform sampler2D atlas;
uniform sampler2D mask;
uniform vec2 maskExtent;
uniform bool isField;
out vec4 colour;
void main() {
    float veil = isField ? texture(mask, pixel / maskExtent).a : 1.;
    colour = vec4(ink.rgb, ink.a * texture(atlas, uv).a * veil);
}`;
const bodyVertex = `#version 300 es
precision highp float;
out vec2 point;
uniform vec2 size;
void main() {
    point = vec2(gl_VertexID & 1, gl_VertexID >> 1) * size;
    gl_Position = vec4(point / size * vec2(2., -2.) + vec2(-1., 1.), 0., 1.);
}`;
const bodyFragment = `#version 300 es
precision highp float;
in vec2 point;
uniform vec2 textureSizePx;
uniform vec3 disc;
uniform sampler2D body;
uniform sampler2D foot;
uniform vec2 footSize;
uniform sampler2D clip;
uniform vec4 clipRect;
out vec4 colour;
void main() {
    vec4 c = texture(body, point / textureSizePx);
    float limb = 1. - smoothstep(disc.z - 0.5, disc.z + 0.5, distance(point, disc.xy));
    float fade = texture(foot, vec2(fract(point.x / footSize.x), point.y / footSize.y)).a;
    vec2 within = (point - clipRect.xy) / clipRect.zw;
    float shape = clipRect.z > 0. ? texture(clip, within).a * step(0., within.x) * step(within.x, 1.) * step(0., within.y) * step(within.y, 1.) : 1.;
    colour = vec4(c.rgb, c.a * limb * fade * shape);
}`;

function createProgram(gl: WebGL2RenderingContext, vertex: string, fragment: string) {
    const program = gl.createProgram();
    if (!program) return null;
    for (const [type, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]] as const) {
        const shader = gl.createShader(type);
        if (!shader) {
            gl.deleteProgram(program);
            return null;
        }
        gl.shaderSource(shader, source);
        gl.compileShader(shader);
        gl.attachShader(program, shader);
        const compiled = gl.getShaderParameter(shader, gl.COMPILE_STATUS);
        gl.deleteShader(shader);
        if (!compiled) {
            gl.deleteProgram(program);
            return null;
        }
    }
    gl.linkProgram(program);
    if (gl.getProgramParameter(program, gl.LINK_STATUS)) return program;
    gl.deleteProgram(program);
    return null;
}

type Atlas = GlyphAtlasPixels;
export function warmWebGlyphAtlas(grid: GlyphGrid, dpr: number): Promise<Atlas> {
    return warmGlyphAtlas(grid, dpr, planetCanvasFonts().regular);
}

function upload(gl: WebGL2RenderingContext, texture: WebGLTexture | null, unit: number, width: number, height: number, bytes: Uint8Array | Uint8ClampedArray, linear = false) {
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, linear ? gl.LINEAR : gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, linear ? gl.LINEAR : gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, bytes);
}

const opaque = new Uint8Array([255, 255, 255, 255]);

function preparePrograms(gl: WebGL2RenderingContext) {
    const sprite = createProgram(gl, spriteVertex, spriteFragment);
    const body = createProgram(gl, bodyVertex, bodyFragment);
    if (!sprite || !body) {
        gl.deleteProgram(sprite);
        gl.deleteProgram(body);
        return null;
    }
    const uniforms = (program: WebGLProgram, names: readonly string[]) =>
        Object.fromEntries(names.map((name) => [name, gl.getUniformLocation(program, name)]));
    const spriteUniform = uniforms(sprite, ['size', 'cell', 'atlas', 'mask', 'maskExtent', 'isField']);
    const bodyUniform = uniforms(body, ['size', 'textureSizePx', 'disc', 'body', 'foot', 'footSize', 'clip', 'clipRect']);

    const bodyTexture = gl.createTexture(), footTexture = gl.createTexture(), atlasTexture = gl.createTexture();
    const clipTexture = gl.createTexture();
    const fieldTexture = gl.createTexture();
    upload(gl, fieldTexture, 3, 1, 1, opaque);
    const bodyVao = gl.createVertexArray();
    function batch() {
        const vao = gl.createVertexArray();
        const buffers = [gl.createBuffer(), gl.createBuffer(), gl.createBuffer()];
        gl.bindVertexArray(vao);
        for (const [index, elements, type, normalized] of [[0, 2, gl.UNSIGNED_SHORT, false], [1, 1, gl.UNSIGNED_BYTE, false], [2, 4, gl.UNSIGNED_BYTE, true]] as const) {
            gl.bindBuffer(gl.ARRAY_BUFFER, buffers[index]);
            gl.enableVertexAttribArray(index);
            gl.vertexAttribPointer(index, elements, type, normalized, 0, 0);
            gl.vertexAttribDivisor(index, 1);
        }
        return { vao, buffers };
    }
    const dynamic = batch(), stipple = batch();
    let uploadedStipple: GlyphFrame['sprites'] | undefined;
    let fieldRevision = -1;
    function drawSprites(frame: GlyphFrame, atlas: Atlas, field: GlyphFrame['field']) {
        const sprites = field?.sprites ?? frame.sprites;
        if (sprites.glyph.length === 0) return;
        gl.useProgram(sprite);
        const { vao, buffers } = field ? stipple : dynamic;
        gl.bindVertexArray(vao);
        gl.uniform2f(spriteUniform.size, frame.width, frame.height);
        gl.uniform2f(spriteUniform.cell, frame.grid.cell[0], frame.grid.cell[1]);
        if (uploadedAtlas !== atlas) {
            upload(gl, atlasTexture, 0, atlas.width, atlas.height, atlas.pixels);
            uploadedAtlas = atlas;
        }
        gl.uniform1i(spriteUniform.atlas, 0);
        gl.uniform1i(spriteUniform.mask, 3);
        gl.uniform1i(spriteUniform.isField, field ? 1 : 0);
        if (field) {
            gl.uniform2f(spriteUniform.maskExtent, ...field.maskExtent);
            if (uploadedFieldWidth !== field.mask.width || uploadedFieldHeight !== field.mask.height) {
                upload(gl, fieldTexture, 3, field.mask.width, field.mask.height, field.mask.rgba, true);
                uploadedFieldWidth = field.mask.width;
                uploadedFieldHeight = field.mask.height;
            } else if (uploadedStipple !== sprites || fieldRevision !== field.revision) {
                gl.activeTexture(gl.TEXTURE3);
                gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, field.mask.width, field.mask.height, gl.RGBA, gl.UNSIGNED_BYTE, field.mask.rgba);
            }
            fieldRevision = field.revision;
        }
        if (!field || uploadedStipple !== sprites) {
            const fields = [sprites.at, sprites.glyph, sprites.rgba];
            for (let i = 0; i < fields.length; i++) {
                gl.bindBuffer(gl.ARRAY_BUFFER, buffers[i]);
                gl.bufferData(gl.ARRAY_BUFFER, fields[i], field ? gl.STATIC_DRAW : gl.STREAM_DRAW);
            }
            if (field) uploadedStipple = sprites;
        }
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, sprites.glyph.length);
    }
    gl.enable(gl.BLEND);
    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    let uploadedBody: GlyphFrame['body'];
    let uploadedFieldWidth = 1, uploadedFieldHeight = 1;
    let uploadedFoot: NonNullable<GlyphFrame['body']>['fadeMask'];
    let uploadedClip: NonNullable<NonNullable<GlyphFrame['body']>['clip']>['mask'] | undefined;
    let uploadedAtlas: Atlas | undefined;
    return {
        paint(frame: GlyphFrame, atlas: Atlas) {
            const { width, height, grid, field, body: disc } = frame;
            gl.viewport(0, 0, width, height);
            gl.clearColor(0, 0, 0, 0);
            gl.clear(gl.COLOR_BUFFER_BIT);
            if (field) drawSprites(frame, atlas, field);
            if (disc) {
                gl.useProgram(body);
                gl.bindVertexArray(bodyVao);
                gl.uniform2f(bodyUniform.size, width, height);
                gl.uniform2f(bodyUniform.textureSizePx, grid.cell[0] * disc.cols, grid.cell[1] * disc.rows);
                gl.uniform3f(bodyUniform.disc, disc.disc.cx, disc.disc.cy, disc.disc.R);
                if (uploadedBody !== disc) {
                    if (uploadedBody?.cols === disc.cols && uploadedBody.rows === disc.rows) {
                        gl.activeTexture(gl.TEXTURE1);
                        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, disc.cols, disc.rows, gl.RGBA, gl.UNSIGNED_BYTE, disc.rgba);
                    } else {
                        upload(gl, bodyTexture, 1, disc.cols, disc.rows, disc.rgba, true);
                    }
                    uploadedBody = disc;
                }
                if (uploadedFoot !== disc.fadeMask) {
                    upload(gl, footTexture, 2, disc.fadeMask?.width ?? 1, disc.fadeMask?.height ?? 1, disc.fadeMask?.rgba ?? opaque);
                    uploadedFoot = disc.fadeMask;
                }
                gl.uniform2f(bodyUniform.footSize, disc.fadeMask?.width ?? 1, disc.fadeMask?.height ?? height);
                gl.uniform1i(bodyUniform.body, 1);
                gl.uniform1i(bodyUniform.foot, 2);
                // The body's own silhouette (the mark): its coverage mask over its rect.
                const clip = disc.clip;
                if (clip && uploadedClip !== clip.mask) {
                    upload(gl, clipTexture, 4, clip.mask.width, clip.mask.height, clip.mask.rgba, true);
                    uploadedClip = clip.mask;
                }
                gl.uniform4f(bodyUniform.clipRect, clip?.rect.x ?? 0, clip?.rect.y ?? 0, clip?.rect.width ?? 0, clip?.rect.height ?? 0);
                gl.uniform1i(bodyUniform.clip, 4);
                gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
            }
            drawSprites(frame, atlas, null);
        },
        dispose() {
            gl.deleteTexture(atlasTexture);
            gl.deleteTexture(bodyTexture);
            gl.deleteTexture(footTexture);
            gl.deleteTexture(fieldTexture);
            gl.deleteTexture(clipTexture);
            for (const { buffers, vao } of [dynamic, stipple]) {
                for (const buffer of buffers) gl.deleteBuffer(buffer);
                gl.deleteVertexArray(vao);
            }
            gl.deleteVertexArray(bodyVao);
            gl.deleteProgram(sprite);
            gl.deleteProgram(body);
        },
    };
}

// Avoid repeating the hardware WebGL2 probe across glyph surfaces in the same document.
const unavailableWebGl2Documents = new WeakSet<Document>();

export function createWebGlyphPainter(canvas: HTMLCanvasElement, onLost: () => void, onRestored: (ready: boolean) => void) {
    const doc = canvas.ownerDocument;
    const context = doc && unavailableWebGl2Documents.has(doc)
        ? null
        : canvas.getContext('webgl2', { failIfMajorPerformanceCaveat: true, depth: false, antialias: false });
    const info = context?.getExtension('WEBGL_debug_renderer_info');
    const renderer = info && context ? String(context.getParameter(info.UNMASKED_RENDERER_WEBGL)) : null;
    // Chromium can grant SwiftShader despite the caveat flag. Presenting the
    // animated canvas on that renderer caused synchronous compositor readbacks.
    const gl = renderer?.includes('SwiftShader') ? null : context;
    if (context && !gl) releaseCanvasBackingStore(canvas, context);
    if (!gl && doc) unavailableWebGl2Documents.add(doc);
    let resources = gl && !gl.isContextLost() ? preparePrograms(gl) : null;
    let lost = 0;
    const handleLoss = (event: Event) => { event.preventDefault(); lost++; resources = null; onLost(); };
    const handleRestore = () => { resources = gl && preparePrograms(gl); onRestored(resources !== null); };
    if (gl) {
        canvas.addEventListener('webglcontextlost', handleLoss);
        canvas.addEventListener('webglcontextrestored', handleRestore);
        if (gl.isContextLost()) gl.getExtension('WEBGL_lose_context')?.restoreContext();
    }
    return {
        get ready() { return resources !== null; },
        get lost() { return lost; },
        renderer,
        paint(frame: GlyphFrame, atlas: Atlas) { resources?.paint(frame, atlas); },
        dispose(release: () => boolean) {
            if (gl) {
                canvas.removeEventListener('webglcontextlost', handleLoss);
                canvas.removeEventListener('webglcontextrestored', handleRestore);
            }
            resources?.dispose();
            releaseCanvasBackingStore(canvas);
            // Activity and StrictMode can replay setup for the same DOM canvas.
            if (gl) queueMicrotask(() => { if (release()) releaseCanvasBackingStore(canvas, gl); });
        },
    };
}

const MAX_STILL_CACHE_ENTRIES = 16;
// Sized to hold two full-window DPR=2 route stills (e.g. 1440x960 @ 2x = ~22.1 MiB each for Home + /new)
// plus smaller atmosphere surfaces without thrashing Home's cached still on route navigation/reveal.
const MAX_STILL_CACHE_BYTES = 64 * 1024 * 1024;
type StillCacheEntry = Readonly<{ canvas: HTMLCanvasElement; bytes: number; sceneKeys: Set<string> }>;
type StillDocumentCache = {
    entries: Map<string, StillCacheEntry>;
    sceneKeyToFrameKey: Map<string, string>;
    totalBytes: number;
    mruKey: string | null;
};
const stillCacheByDocument = new WeakMap<Document, StillDocumentCache>();
const atlasPixelDigestCache = new WeakMap<Uint8Array, string>();

type HashState = { h1: number; h2: number };

function mixHash32(state: HashState, value: number): void {
    const v = value | 0;
    state.h1 = Math.imul(state.h1 ^ v, 0x01000193) >>> 0;
    state.h2 = Math.imul(state.h2 ^ ((v + 0x9e3779b9) | 0), 0x85ebca6b) >>> 0;
}

function mixFloat(state: HashState, value: number): void {
    // Multiply by 1024 before truncating so fractional disc/extent coordinates stay distinct.
    mixHash32(state, Math.round(value * 1024));
}

function mixBytes(state: HashState, bytes: Uint8Array | Uint8ClampedArray): void {
    const len = bytes.length;
    mixHash32(state, len);
    let i = 0;
    if ((bytes.byteOffset & 3) === 0 && len >= 4) {
        const words = new Uint32Array(bytes.buffer, bytes.byteOffset, len >>> 2);
        let h1 = state.h1;
        let h2 = state.h2;
        for (let w = 0; w < words.length; w++) {
            const word = words[w]! | 0;
            h1 = Math.imul(h1 ^ word, 0x01000193) >>> 0;
            h2 = Math.imul(h2 ^ ((word + 0x9e3779b9) | 0), 0x85ebca6b) >>> 0;
        }
        state.h1 = h1;
        state.h2 = h2;
        i = words.length << 2;
    } else {
        for (; i + 3 < len; i += 4) {
            const word = (bytes[i]! | (bytes[i + 1]! << 8) | (bytes[i + 2]! << 16) | (bytes[i + 3]! << 24)) | 0;
            mixHash32(state, word);
        }
    }
    for (; i < len; i++) mixHash32(state, bytes[i]!);
}

function mixUint16(state: HashState, values: Uint16Array): void {
    mixHash32(state, values.length);
    const len = values.length;
    let i = 0;
    for (; i + 1 < len; i += 2) {
        mixHash32(state, (values[i]! | (values[i + 1]! << 16)) | 0);
    }
    if (i < len) mixHash32(state, values[i]!);
}

function mixSprites(state: HashState, sprites: GlyphFrame['sprites']): void {
    mixUint16(state, sprites.at);
    mixBytes(state, sprites.glyph);
    mixBytes(state, sprites.rgba);
}

function atlasDigest(atlas: Atlas): string {
    const cached = atlasPixelDigestCache.get(atlas.pixels);
    if (cached !== undefined) return cached;
    const state: HashState = { h1: 0x811c9dc5, h2: 0x9e3779b9 };
    mixHash32(state, atlas.width);
    mixHash32(state, atlas.height);
    mixBytes(state, atlas.pixels);
    const digest = `${atlas.width}x${atlas.height}:${state.h1.toString(36)}:${state.h2.toString(36)}`;
    atlasPixelDigestCache.set(atlas.pixels, digest);
    return digest;
}

function stillFrameCacheKey(frame: GlyphFrame, atlas: Atlas): string {
    const state: HashState = { h1: 0x811c9dc5, h2: 0x9e3779b9 };
    mixHash32(state, frame.width);
    mixHash32(state, frame.height);
    mixHash32(state, frame.grid.cell[0]);
    mixHash32(state, frame.grid.cell[1]);
    mixSprites(state, frame.sprites);
    if (frame.field) {
        mixHash32(state, 1);
        mixSprites(state, frame.field.sprites);
        mixHash32(state, frame.field.mask.width);
        mixHash32(state, frame.field.mask.height);
        mixBytes(state, frame.field.mask.rgba);
        mixFloat(state, frame.field.maskExtent[0]);
        mixFloat(state, frame.field.maskExtent[1]);
    } else {
        mixHash32(state, 0);
    }
    if (frame.body) {
        mixHash32(state, 2);
        mixHash32(state, frame.body.cols);
        mixHash32(state, frame.body.rows);
        mixFloat(state, frame.body.disc.cx);
        mixFloat(state, frame.body.disc.cy);
        mixFloat(state, frame.body.disc.R);
        mixBytes(state, frame.body.rgba);
        if (frame.body.fadeMask) {
            mixHash32(state, 3);
            mixHash32(state, frame.body.fadeMask.width);
            mixHash32(state, frame.body.fadeMask.height);
            mixBytes(state, frame.body.fadeMask.rgba);
        } else {
            mixHash32(state, 0);
        }
        if (frame.body.clip) {
            mixHash32(state, 4);
            mixFloat(state, frame.body.clip.rect.x);
            mixFloat(state, frame.body.clip.rect.y);
            mixFloat(state, frame.body.clip.rect.width);
            mixFloat(state, frame.body.clip.rect.height);
        }
    } else {
        mixHash32(state, 0);
    }
    return `${frame.width}x${frame.height}:${frame.grid.cell[0]}x${frame.grid.cell[1]}:${atlasDigest(atlas)}:${state.h1.toString(36)}:${state.h2.toString(36)}`;
}

export function readWebGlyphAtlasDigest(atlas: Atlas): string {
    return atlasDigest(atlas);
}

function getStillDocumentCache(doc: Document): StillDocumentCache {
    let cache = stillCacheByDocument.get(doc);
    if (!cache) {
        cache = { entries: new Map(), sceneKeyToFrameKey: new Map(), totalBytes: 0, mruKey: null };
        stillCacheByDocument.set(doc, cache);
    }
    return cache;
}

function detachStillEntrySceneKeys(cache: StillDocumentCache, entry: StillCacheEntry): void {
    for (const sceneKey of entry.sceneKeys) {
        cache.sceneKeyToFrameKey.delete(sceneKey);
    }
    entry.sceneKeys.clear();
}

function bindStillSceneKey(cache: StillDocumentCache, frameKey: string, entry: StillCacheEntry, sceneKey: string | undefined): void {
    if (!sceneKey) return;
    const previousFrameKey = cache.sceneKeyToFrameKey.get(sceneKey);
    if (previousFrameKey !== undefined && previousFrameKey !== frameKey) {
        cache.entries.get(previousFrameKey)?.sceneKeys.delete(sceneKey);
    }
    cache.sceneKeyToFrameKey.set(sceneKey, frameKey);
    entry.sceneKeys.add(sceneKey);
}

function storeStillCacheEntry(
    doc: Document,
    key: string,
    canvas: HTMLCanvasElement,
    bytes: number,
    sceneKey?: string,
): boolean {
    if (bytes <= 0 || bytes > MAX_STILL_CACHE_BYTES) return false;
    const cache = getStillDocumentCache(doc);
    const existing = cache.entries.get(key);
    let sceneKeys: Set<string>;
    if (existing) {
        cache.totalBytes -= existing.bytes;
        cache.entries.delete(key);
        sceneKeys = existing.sceneKeys;
        if (existing.canvas !== canvas) releaseCanvasBackingStore(existing.canvas);
    } else {
        sceneKeys = new Set<string>();
    }
    const entry: StillCacheEntry = { canvas, bytes, sceneKeys };
    cache.entries.set(key, entry);
    cache.mruKey = key;
    bindStillSceneKey(cache, key, entry, sceneKey);
    cache.totalBytes += bytes;
    while (cache.entries.size > MAX_STILL_CACHE_ENTRIES || cache.totalBytes > MAX_STILL_CACHE_BYTES) {
        const oldestKey = cache.entries.keys().next().value;
        if (oldestKey === undefined || oldestKey === key) break;
        const oldest = cache.entries.get(oldestKey)!;
        cache.entries.delete(oldestKey);
        detachStillEntrySceneKeys(cache, oldest);
        cache.totalBytes -= oldest.bytes;
        releaseCanvasBackingStore(oldest.canvas);
    }
    return true;
}

function promoteStillCacheHit(cache: StillDocumentCache, frameKey: string, cached: StillCacheEntry): void {
    if (cache.mruKey !== frameKey) {
        cache.entries.delete(frameKey);
        cache.entries.set(frameKey, cached);
        cache.mruKey = frameKey;
    }
}

function paintCachedWebStillWithContext(
    target: CanvasRenderingContext2D,
    doc: Document,
    sceneKey: string,
    width: number,
    height: number,
): boolean {
    const cache = stillCacheByDocument.get(doc);
    if (!cache) return false;
    const frameKey = cache.sceneKeyToFrameKey.get(sceneKey);
    if (frameKey === undefined) return false;
    const cached = cache.entries.get(frameKey);
    if (!cached || cached.canvas.width !== width || cached.canvas.height !== height) {
        cache.sceneKeyToFrameKey.delete(sceneKey);
        return false;
    }
    promoteStillCacheHit(cache, frameKey, cached);
    target.globalCompositeOperation = 'copy';
    target.drawImage(cached.canvas, 0, 0);
    target.globalCompositeOperation = 'source-over';
    return true;
}

export function paintCachedWebStill(
    canvas: HTMLCanvasElement,
    sceneKey: string,
    width: number,
    height: number,
): boolean {
    if (!sceneKey || width <= 0 || height <= 0) return false;
    const cache = stillCacheByDocument.get(canvas.ownerDocument);
    if (!cache) return false;
    const frameKey = cache.sceneKeyToFrameKey.get(sceneKey);
    if (frameKey === undefined) return false;
    const cached = cache.entries.get(frameKey);
    if (!cached || cached.canvas.width !== width || cached.canvas.height !== height) {
        cache.sceneKeyToFrameKey.delete(sceneKey);
        return false;
    }
    const target = canvas.getContext('2d');
    if (!target) return false;
    promoteStillCacheHit(cache, frameKey, cached);
    target.globalCompositeOperation = 'copy';
    target.drawImage(cached.canvas, 0, 0);
    target.globalCompositeOperation = 'source-over';
    return true;
}

export function paintWebStill(canvas: HTMLCanvasElement, frame: GlyphFrame, atlas: Atlas, sceneKey?: string) {
    const target = canvas.getContext('2d');
    const { width, height } = frame;
    if (!target || width <= 0 || height <= 0) return;
    const doc = canvas.ownerDocument;
    if (sceneKey && paintCachedWebStillWithContext(target, doc, sceneKey, width, height)) {
        return;
    }
    const bytes = width * height * 4;
    if (bytes > MAX_STILL_CACHE_BYTES) {
        const canvases = createGlyphRasterCanvases(doc, canvas);
        try {
            rasterGlyphFrame(canvases, frame, atlas);
        } finally {
            releaseGlyphRasterScratch(canvases);
        }
        return;
    }
    // When a deterministic sceneKey is supplied by GlyphSurface, key the cache directly by it
    // instead of scanning megabytes of RGBA frame pixels byte-by-byte on cold paint.
    const cacheKey = sceneKey ? `scene:${sceneKey}` : stillFrameCacheKey(frame, atlas);
    const cache = getStillDocumentCache(doc);
    const cached = cache.entries.get(cacheKey);
    if (cached && cached.canvas.width === width && cached.canvas.height === height) {
        // Promote hit to MRU and blit directly without re-running CPU sprite rasterization.
        promoteStillCacheHit(cache, cacheKey, cached);
        bindStillSceneKey(cache, cacheKey, cached, sceneKey);
        target.globalCompositeOperation = 'copy';
        target.drawImage(cached.canvas, 0, 0);
        target.globalCompositeOperation = 'source-over';
        return;
    }
    const canvases = createGlyphRasterCanvases(doc);
    const { composed } = canvases;
    let retainedInCache = false;
    try {
        if (!rasterGlyphFrame(canvases, frame, atlas)) return;
        target.globalCompositeOperation = 'copy';
        target.drawImage(composed, 0, 0);
        target.globalCompositeOperation = 'source-over';
        retainedInCache = storeStillCacheEntry(doc, cacheKey, composed, width * height * 4, sceneKey);
    } finally {
        releaseGlyphRasterScratch(canvases);
        if (!retainedInCache) releaseCanvasBackingStore(composed);
    }
}
