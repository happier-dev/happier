/**
 * Raster styles of a Living Bot face — Dither, Solid and Pixel — as one RGBA image at device pixels.
 *
 * Port of the R6 lab (`lb2-engine.js` renderer K + `lb3-engine.js` shader4/draw5/drawSprite). The lab ray-marches the
 * slab on the GPU; here each sample inverts the pose onto the slab's front surface (a height field), which is exact for
 * the still list forms' gentle turn and close for the heroes' small turns. Only the done moment's full turn traces the
 * whole slab (front, back and walls). Cells and pixels are whole device pixels, so no seam can show between cells
 * (R6 seams fix).
 */
import {
    BOT_FACE_COLOURS, PIXEL_BODY8, PIXEL_FACE12, PIXEL_FACE8, PIXEL_HEAD12, PIXEL_HEAD8, PIXEL_MUTTER12, PIXEL_MUTTER8,
    PIXEL_SPRITE_OF, PIXEL_SPRITES12, PIXEL_SPRITES8, type BotFaceTheme,
} from './botFaceArt';
import {
    BOT_FACE_DEPTH, BOT_FACE_DONE_MS, BOT_FACE_NORMAL_STEP, BOT_FACE_RIM, botFaceGeometry, botFaceMorphAt, botFaceMorphGeometry, botFaceListPose, botFaceMouthStrokes, botFaceMouthWidth, botFaceSd,
    botFaceStrokesDistance, botFaceZ, type BotFaceGeometry, type BotFaceMood, type BotFaceMutter, type BotFacePose,
} from './botFaceGeometry';
import { resolveBotFaceArt, type BotFaceIdentity } from './botFaceIdentity';
import { deriveBotFaceSprite } from './botFaceSprite';
import { botFaceMomentTurn, type BotFaceChannels } from './botFaceMotionTokens';

/** `smooth`: the image is shaded below device resolution and the painter scales it with filtering, not pixel snapping. */
/** The head turn the attention brain adds to a list face (R10 A), radians, on top of the moment's own turn. */
export type BotFaceTurn = Readonly<{ yaw: number; pitch: number; roll: number }>;
export type BotFaceRasterImage = Readonly<{ width: number; height: number; data: Uint8ClampedArray<ArrayBuffer>; smooth?: boolean }>;
/** One drawing of a moving rail face: its image and the stage it stands in, `pad` css px wider than the face each side. */
export type BotFaceRasterDrawing = Readonly<{ image: BotFaceRasterImage; pad: number }>;

/** Pixel storage stays opaque to prop inspection; painters still read the original bytes. */
class BotFaceRasterResource implements BotFaceRasterImage {
    readonly width: number;
    readonly height: number;
    readonly smooth?: boolean;
    #data: Uint8ClampedArray<ArrayBuffer>;

    constructor(image: BotFaceRasterImage) {
        this.width = image.width;
        this.height = image.height;
        this.smooth = image.smooth;
        this.#data = image.data;
    }

    get data(): Uint8ClampedArray<ArrayBuffer> { return this.#data; }
}

export type BotFaceRasterInput = Readonly<{
    style: 'dither' | 'solid' | 'pixel';
    identity: BotFaceIdentity;
    /** Logical size of the square, css px. */
    size: number;
    dpr: number;
    theme: BotFaceTheme;
    mood: BotFaceMood;
    /** Absent: the list form (still). Present: the hero, drawn at this pose (and `t` ms into its moment, for Pixel). */
    hero?: Readonly<{ pose: BotFacePose; t: number; rest: boolean }>;
    /**
     * A list face mid-moment (R7, Dither and Solid): the body redrawn at the reaction's channels, its mouth morphing
     * `from` → `to` by `u`, in a stage `pad` css px wider on each side so a hop never clips. At rest channels the stage
     * holds exactly the still face, and `tx` and the lean's foot pivot move the whole cell grid by whole pixels.
     */
    moment?: Readonly<{ channels: BotFaceChannels; from: BotFaceMood; to: BotFaceMood; u: number; pad: number; turn?: BotFaceTurn }>;
    /** The working mouth's mutter step (lab R9): which of its three dots is raised. Absent: the still "…". */
    mutter?: BotFaceMutter;
    /** Pixel's look inside a moment (R8 C): its face rows step one sprite pixel toward the turn. */
    look?: -1 | 0 | 1;
    monochrome?: boolean;
}>;

type ColourStops = ReturnType<typeof BOT_FACE_COLOURS.indigo.stops>;

const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
const smoothstep = (a: number, b: number, x: number) => { const t = clamp01((x - a) / (b - a)); return t * t * (3 - 2 * t); };
const norm3 = (x: number, y: number, z: number): readonly [number, number, number] => { const l = Math.hypot(x, y, z); return [x / l, y / l, z / l]; };
const CAM = 7;
const SMILE_DARK_R = 250 / 255, SMILE_DARK_G = 247 / 255, SMILE_DARK_B = 242 / 255;
const SMILE_LIGHT_R = 1, SMILE_LIGHT_G = 1, SMILE_LIGHT_B = 1;
/** The 4×4 Bayer matrix the dither thresholds by. */
const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
const LUM_R = 0.3, LUM_G = 0.55, LUM_B = 0.15;
const MATTE_TINT_R = 0.62, MATTE_TINT_G = 0.78, MATTE_TINT_B = 1;

const L1 = norm3(-0.55, -0.78, 0.62), L2 = norm3(0.85, -0.05, 0.45), L3 = norm3(0.25, -0.55, -0.8);
const L1X = L1[0], L1Y = L1[1], L1Z = L1[2];
const L2X = L2[0], L2Y = L2[1], L2Z = L2[2];
const L3X = L3[0], L3Y = L3[1], L3Z = L3[2];
const H1 = norm3(L1X, L1Y, L1Z + 1);
const H1X = H1[0], H1Y = H1[1], H1Z = H1[2];

const K1 = norm3(-0.5, -0.78, 0.62), K2 = norm3(0.85, 0.15, 0.5), K3 = norm3(0.55, -0.55, -0.62);
const K1X = K1[0], K1Y = K1[1], K1Z = K1[2];
const K2X = K2[0], K2Y = K2[1], K2Z = K2[2];
const K3X = K3[0], K3Y = K3[1], K3Z = K3[2];
const HIGHLIGHT = norm3(K1X, K1Y, K1Z + 1);
const HLX = HIGHLIGHT[0], HLY = HIGHLIGHT[1], HLZ = HIGHLIGHT[2];

// Unboxed Float64Array scratch registers (avoids both array allocations and HeapNumber boxing on module `let` cells).
const SLAB_R = new Float64Array(9);
const SCRATCH = new Float64Array(29);
const HIT_X = 0, HIT_Y = 1, HIT_Z = 2, HIT_NX = 3, HIT_NY = 4, HIT_NZ = 5, HIT_HAS_N = 6;
const ROT_NX = 7, ROT_NY = 8, ROT_NZ = 9;
const GRAD_R = 10, GRAD_G = 11, GRAD_B = 12;
const ALB_R = 13, ALB_G = 14, ALB_B = 15;
const SHADE_R = 16, SHADE_G = 17, SHADE_B = 18;
const PROJ_X = 19, PROJ_Y = 20;
const BOX_X0 = 21, BOX_X1 = 22, BOX_Y0 = 23, BOX_Y1 = 24;
const MOUTH_X0 = 25, MOUTH_X1 = 26, MOUTH_Y0 = 27, MOUTH_Y1 = 28;

let ditherCellCap = 0;
let ditherPresent = new Uint8Array(0);
let ditherMouth = new Uint8Array(0);
let ditherAlbR = new Float64Array(0);
let ditherAlbG = new Float64Array(0);
let ditherAlbB = new Float64Array(0);
let ditherNz = new Float64Array(0);
let ditherLum = new Float64Array(0);

function ensureDitherCells(total: number): void {
    if (total > ditherCellCap) {
        ditherCellCap = total;
        ditherPresent = new Uint8Array(total);
        ditherMouth = new Uint8Array(total);
        ditherAlbR = new Float64Array(total);
        ditherAlbG = new Float64Array(total);
        ditherAlbB = new Float64Array(total);
        ditherNz = new Float64Array(total);
        ditherLum = new Float64Array(total);
    } else {
        ditherPresent.fill(0, 0, total);
        ditherMouth.fill(0, 0, total);
    }
}

/** R = Rz(roll) · Rx(pitch) · Ry(yaw), column-major, y-down world (lab `rotMat`), written into `SLAB_R`. */
function writeRotMat(yaw: number, pitch: number, roll: number): Float64Array {
    const cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch), cr = Math.cos(roll), sr = Math.sin(roll);
    const spSy = sp * sy, spCy = sp * cy;
    SLAB_R[0] = cr * cy - sr * spSy;
    SLAB_R[1] = sr * cy + cr * spSy;
    SLAB_R[2] = -cp * sy;
    SLAB_R[3] = -sr * cp;
    SLAB_R[4] = cr * cp;
    SLAB_R[5] = sp;
    SLAB_R[6] = cr * sy + sr * spCy;
    SLAB_R[7] = sr * sy - cr * spCy;
    SLAB_R[8] = cp * cy;
    return SLAB_R;
}

function sampleRotN(R: Float64Array, nx: number, ny: number, nz: number): void {
    SCRATCH[ROT_NX] = R[0] * nx + R[3] * ny + R[6] * nz;
    SCRATCH[ROT_NY] = R[1] * nx + R[4] * ny + R[7] * nz;
    SCRATCH[ROT_NZ] = R[2] * nx + R[5] * ny + R[8] * nz;
}

function sampleRotFrontNormal(R: Float64Array, G: BotFaceGeometry, x: number, y: number): void {
    const e = BOT_FACE_NORMAL_STEP;
    const zx = (botFaceZ(G, x + e, y) - botFaceZ(G, x - e, y)) / (2 * e);
    const zy = (botFaceZ(G, x, y + e) - botFaceZ(G, x, y - e)) / (2 * e);
    const l = Math.hypot(zx, zy, 1);
    const nx = -zx / l, ny = -zy / l, nz = 1 / l;
    SCRATCH[ROT_NX] = R[0] * nx + R[3] * ny + R[6] * nz;
    SCRATCH[ROT_NY] = R[1] * nx + R[4] * ny + R[7] * nz;
    SCRATCH[ROT_NZ] = R[2] * nx + R[5] * ny + R[8] * nz;
}

type Slab = Readonly<{
    G: BotFaceGeometry;
    R: Float64Array;
    scX: number; scY: number; scZ: number;
    offX: number; offY: number; offZ: number;
    view: number;
    mouth: [number, number][][];
    turn: boolean;
}>;
const listView = (G: BotFaceGeometry) => Math.max(1.12, G.ext * 1.08);
function slab(G: BotFaceGeometry, pose: BotFacePose, hero: boolean): Slab {
    const view = hero ? Math.max(1.3, G.ext * 1.22) : listView(G);
    const br = 1 + pose.breath;
    return {
        G,
        R: writeRotMat(pose.yaw + pose.spin, pose.pitch, pose.roll),
        scX: pose.sx * br, scY: pose.sy * br, scZ: br,
        offX: 0, offY: pose.ty - (pose.sy - 1) * G.bot, offZ: 0,
        view,
        mouth: botFaceMouthStrokes(G, pose.mouth),
        turn: pose.spin !== 0,
    };
}

/** The front surface point at (X, Y), or, while the done turn shows any side, the nearest point on the whole slab. */
function sampleSurfaceAt(S: Slab, X: number, Y: number): boolean {
    if (S.turn) return sampleTraceSlab(S, X, Y);
    sampleHitAt(S, X, Y);
    if (botFaceSd(S.G, SCRATCH[HIT_X], SCRATCH[HIT_Y]) < 0) {
        SCRATCH[HIT_HAS_N] = 0;
        return true;
    }
    return false;
}

/**
 * The done turn: the ray through (X, Y) traced through the slab (the outline extruded between z = ±DEPTH) from the
 * viewer's side. It enters through the front or back face when the outline covers that point there; otherwise it walks
 * the outline's distance field along the ray's footprint until it meets a wall. The rim is not rounded here: the turn
 * lasts under a second.
 */
function sampleTraceSlab(S: Slab, X: number, Y: number): boolean {
    const { R, scX, scY, scZ, offX, offY, offZ, G } = S;
    const D = BOT_FACE_DEPTH;
    // Model point m(s) = m0 + s·dm, where s is the world depth (larger is nearer the camera).
    const ax = X - offX, ay = Y - offY, az = -offZ;
    const bx = -X / CAM, by = -Y / CAM;
    const m0x = (R[0] * ax + R[1] * ay + R[2] * az) / scX;
    const m0y = (R[3] * ax + R[4] * ay + R[5] * az) / scY;
    const m0z = (R[6] * ax + R[7] * ay + R[8] * az) / scZ;
    const dmx = (R[0] * bx + R[1] * by + R[2]) / scX;
    const dmy = (R[3] * bx + R[4] * by + R[5]) / scY;
    const dmz = (R[6] * bx + R[7] * by + R[8]) / scZ;
    let near = -Infinity, far = Infinity;
    if (Math.abs(dmx) < 1e-9) {
        if (m0x < -G.ext || m0x > G.ext) return false;
    } else {
        const a = (-G.ext - m0x) / dmx, b = (G.ext - m0x) / dmx;
        near = Math.max(near, Math.min(a, b));
        far = Math.min(far, Math.max(a, b));
    }
    if (Math.abs(dmy) < 1e-9) {
        if (m0y < G.top || m0y > G.bot) return false;
    } else {
        const a = (G.top - m0y) / dmy, b = (G.bot - m0y) / dmy;
        near = Math.max(near, Math.min(a, b));
        far = Math.min(far, Math.max(a, b));
    }
    if (Math.abs(dmz) < 1e-9) {
        if (m0z < -D || m0z > D) return false;
    } else {
        const a = (-D - m0z) / dmz, b = (D - m0z) / dmz;
        near = Math.max(near, Math.min(a, b));
        far = Math.min(far, Math.max(a, b));
    }
    if (!(near <= far)) return false;
    const speed = Math.hypot(dmx, dmy);
    const eps = 1e-3;
    for (let s = far, i = 0; s >= near && i < 48; i++) {
        const x = m0x + s * dmx, y = m0y + s * dmy, d = botFaceSd(G, x, y);
        if (d <= eps) {
            const z = m0z + s * dmz;
            if (i === 0 && Math.abs(z) > D - 1e-6) {
                // Entered through a face. The back face mirrors the front's rim: same slope, facing away.
                if (z > 0) {
                    SCRATCH[HIT_X] = x; SCRATCH[HIT_Y] = y; SCRATCH[HIT_Z] = D; SCRATCH[HIT_HAS_N] = 0;
                    return true;
                }
                const e = BOT_FACE_NORMAL_STEP;
                const zx = (botFaceZ(G, x + e, y) - botFaceZ(G, x - e, y)) / (2 * e);
                const zy = (botFaceZ(G, x, y + e) - botFaceZ(G, x, y - e)) / (2 * e);
                const l = Math.hypot(zx, zy, 1);
                SCRATCH[HIT_X] = x; SCRATCH[HIT_Y] = y; SCRATCH[HIT_Z] = -D;
                SCRATCH[HIT_HAS_N] = 1; SCRATCH[HIT_NX] = -zx / l; SCRATCH[HIT_NY] = -zy / l; SCRATCH[HIT_NZ] = -1 / l;
                return true;
            }
            const e = BOT_FACE_NORMAL_STEP;
            const gx = botFaceSd(G, x + e, y) - botFaceSd(G, x - e, y);
            const gy = botFaceSd(G, x, y + e) - botFaceSd(G, x, y - e);
            const l = Math.hypot(gx, gy) || 1;
            SCRATCH[HIT_X] = x; SCRATCH[HIT_Y] = y; SCRATCH[HIT_Z] = Math.max(-D, Math.min(D, z));
            SCRATCH[HIT_HAS_N] = 1; SCRATCH[HIT_NX] = gx / l; SCRATCH[HIT_NY] = gy / l; SCRATCH[HIT_NZ] = 0;
            return true;
        }
        if (speed < 1e-9) return false;
        s -= Math.max(d / speed, eps);
    }
    return false;
}

/** The model point on the slab's front surface seen at screen point (X, Y) (model-view units). */
function sampleHitAt(S: Slab, X: number, Y: number): void {
    const { R, scX, scY, scZ, offX, offY, offZ, G } = S;
    // Most rays land on the flat front face: intersect its plane exactly and keep the hit when the face is flat there.
    {
        const D = BOT_FACE_DEPTH * scZ, u = X / CAM, v = Y / CAM, wz0 = R[8] * D + offZ;
        const a11 = (R[0] + u * R[2]) * scX, a12 = (R[3] + u * R[5]) * scY;
        const a21 = (R[1] + v * R[2]) * scX, a22 = (R[4] + v * R[5]) * scY;
        const b1 = X - (R[6] * D + offX) - u * wz0, b2 = Y - (R[7] * D + offY) - v * wz0;
        const det = a11 * a22 - a12 * a21;
        const x = (b1 * a22 - a12 * b2) / det, y = (a11 * b2 - a21 * b1) / det;
        if (botFaceZ(G, x, y) === BOT_FACE_DEPTH) {
            SCRATCH[HIT_X] = x; SCRATCH[HIT_Y] = y; SCRATCH[HIT_Z] = BOT_FACE_DEPTH;
            return;
        }
    }
    const a = R[0] * scX, b = R[1] * scX, c = R[3] * scY, d = R[4] * scY;
    const det = a * d - b * c;
    const r6scZ = R[6] * scZ, r7scZ = R[7] * scZ, r8scZ = R[8] * scZ;
    const r2scX = R[2] * scX, r5scY = R[5] * scY;
    let z = botFaceDepthOrFlat(G, 0, 0), wz = r8scZ * z + offZ;
    let x = 0, y = 0;
    for (let i = 0; i < 3; i++) {
        const k = (CAM - wz) / CAM;
        const tx = X * k - (r6scZ * z + offX), ty = Y * k - (r7scZ * z + offY);
        x = (d * tx - c * ty) / det;
        y = (-b * tx + a * ty) / det;
        z = botFaceZ(G, x, y);
        wz = r2scX * x + r5scY * y + r8scZ * z + offZ;
    }
    SCRATCH[HIT_X] = x; SCRATCH[HIT_Y] = y; SCRATCH[HIT_Z] = z;
}
const botFaceDepthOrFlat = (G: BotFaceGeometry, x: number, y: number) => Math.max(0, botFaceZ(G, x, y));

function sampleGradient(stops: ColourStops, t: number): void {
    const x = clamp01(t);
    for (let i = 1; i < stops.length; i++) {
        const sb = stops[i];
        if (x <= sb[0]) {
            const sa = stops[i - 1];
            const u = (x - sa[0]) / (sb[0] - sa[0] || 1);
            const a = sa[1], b = sb[1];
            SCRATCH[GRAD_R] = a[0] + (b[0] - a[0]) * u;
            SCRATCH[GRAD_G] = a[1] + (b[1] - a[1]) * u;
            SCRATCH[GRAD_B] = a[2] + (b[2] - a[2]) * u;
            return;
        }
    }
    const last = stops[stops.length - 1][1];
    SCRATCH[GRAD_R] = last[0];
    SCRATCH[GRAD_G] = last[1];
    SCRATCH[GRAD_B] = last[2];
}

function sampleAlbedoAt(stops: ColourStops, G: BotFaceGeometry, x: number, y: number, lo: number, hi: number): void {
    const s = clamp01((y - G.top) / (G.bot - G.top));
    const t = clamp01(lo + (hi - lo) * clamp01(s * 0.9 - x * 0.06 + 0.05));
    for (let i = 1; i < stops.length; i++) {
        const sb = stops[i];
        if (t <= sb[0]) {
            const sa = stops[i - 1];
            const u = (t - sa[0]) / (sb[0] - sa[0] || 1);
            const a = sa[1], b = sb[1];
            SCRATCH[ALB_R] = (a[0] + (b[0] - a[0]) * u) / 255;
            SCRATCH[ALB_G] = (a[1] + (b[1] - a[1]) * u) / 255;
            SCRATCH[ALB_B] = (a[2] + (b[2] - a[2]) * u) / 255;
            return;
        }
    }
    const last = stops[stops.length - 1][1];
    SCRATCH[ALB_R] = last[0] / 255;
    SCRATCH[ALB_G] = last[1] / 255;
    SCRATCH[ALB_B] = last[2] / 255;
}

/** Ceramic (the Dither's material): diffuse + fill + back rim, a soft environment reflection and one highlight. */
function shadeCeramic(ar: number, ag: number, ab: number, nx: number, ny: number, nz: number): void {
    const dif = clamp01((nx * L1X + ny * L1Y + nz * L1Z + 0.35) / 1.35);
    const fil = clamp01(nx * L2X + ny * L2Y + nz * L2Z);
    const rim = clamp01(nx * L3X + ny * L3Y + nz * L3Z) ** 2;
    const fr = 0.04 + 0.96 * (1 - clamp01(nz)) ** 5;
    const nh = clamp01(nx * H1X + ny * H1Y + nz * H1Z);

    // Studio environment reflection for r = (2 * nz * nx, 2 * nz * ny, 2 * nz * nz - 1).
    const rx = 2 * nz * nx, ry = 2 * nz * ny, rz = 2 * nz * nz - 1;
    const st = smoothstep(-0.35, 0.75, -ry);
    const key = 1.25 * Math.exp(-((Math.hypot(rx + 0.5, ry + 0.62) * 2.6) ** 2)) * (rz >= 0 ? 1 : 0);
    const fill = Math.exp(-((Math.hypot(rx - 0.75, ry + 0.1) * 3.2) ** 2));
    const reflR = 0.16 + 0.82 * st + key + 0.45 * fill;
    const reflG = 0.15 + 0.82 * st + key + 0.5 * fill;
    const reflB = 0.17 + 0.78 * st + key + 0.6 * fill;

    const sky = 0.5 - 0.5 * ny;
    const spec = nh ** 60 * 0.32;
    const difFil = 0.78 * dif + 0.16 * fil;
    const rim35 = rim * 0.35;
    const fr38 = fr * 0.38;

    SCRATCH[SHADE_R] = ar * (0.28 * (0.42 + 0.58 * sky) + difFil) + ar * rim35 + reflR * fr38 + spec;
    SCRATCH[SHADE_G] = ag * (0.28 * (0.4 + 0.6 * sky) + difFil) + ag * rim35 + reflG * fr38 + spec;
    SCRATCH[SHADE_B] = ab * (0.28 * (0.44 + 0.56 * sky) + difFil) + ab * rim35 + reflB * fr38 + spec;
}

const aces = (x: number) => Math.pow(clamp01((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14)), 1 / 2.2);

/** Matte (Solid): key/fill/sky/back-rim weights and the ACES curve, no specular. `contrast` steepens the key (lists). */
function shadeMatte(ar: number, ag: number, ab: number, nx: number, ny: number, nz: number, contrast: number): void {
    const key = Math.max(0, (nx * K1X + ny * K1Y + nz * K1Z + 0.12) / 1.12) ** contrast;
    const fl = Math.max(0, nx * K2X + ny * K2Y + nz * K2Z);
    const skyT = 0.5 - 0.5 * ny;
    const nv = Math.max(0, nz);
    const rk = Math.max(0, nx * K3X + ny * K3Y + nz * K3Z);
    const rimT = 0.9 * rk * rk * (1 - nv) ** 1.6;
    const x = 0.05 + 0.1 * skyT + 1.25 * key + 0.16 * fl;
    const alR = ar ** 2.2, alG = ag ** 2.2, alB = ab ** 2.2;
    SCRATCH[SHADE_R] = aces((alR * x + rimT * MATTE_TINT_R * (0.35 + alR) * 0.42) * 1.08);
    SCRATCH[SHADE_G] = aces((alG * x + rimT * MATTE_TINT_G * (0.35 + alG) * 0.42) * 1.08);
    SCRATCH[SHADE_B] = aces((alB * x + rimT * MATTE_TINT_B * (0.35 + alB) * 0.42) * 1.08);
}

function image(size: number, dpr: number, pad = 0): { width: number; height: number; data: Uint8ClampedArray<ArrayBuffer> } {
    const px = Math.max(1, Math.round(size * dpr)) + 2 * Math.round(pad * dpr); return { width: px, height: px, data: new Uint8ClampedArray(px * px * 4) };
}
const lerp = (a: number, b: number, u: number) => a + (b - a) * u;
/**
 * The list pose a moment draws (lab R7 `drawRail7`): the resting list pose and mouth blended `from` → `to`, then the
 * channels laid on: lift (`ty`, a fraction of the face), stretch about the foot, lean in degrees.
 */
function momentPose(G: BotFaceGeometry, m: NonNullable<BotFaceRasterInput['moment']>, mutter?: BotFaceMutter): BotFacePose {
    const a = botFaceListPose(m.from, mutter), b = botFaceListPose(m.to, mutter), u = m.u, c = m.channels; const turn = botFaceMomentTurn(c);
    // A dotted mouth does not morph: the hop's mouth lands on "…" from whichever mouth is nearer (lab R9).
    const near = (u < 0.5 ? a : b).mouth;
    const mouth = { w: lerp(a.mouth.w, b.mouth.w, u), d: lerp(a.mouth.d, b.mouth.d, u), o: lerp(a.mouth.o, b.mouth.o, u), y: lerp(a.mouth.y, b.mouth.y, u),
        ...(near.dots ? { w: near.w, d: near.d, dots: near.dots, lift: near.lift } : {}) };
    const look = m.turn ?? { yaw: 0, pitch: 0, roll: 0 };
    return { ...a, yaw: lerp(a.yaw, b.yaw, u) + turn.yaw + look.yaw, pitch: lerp(a.pitch, b.pitch, u) + turn.pitch + look.pitch, mouth,
        ty: c.ty * 2 * listView(G), sx: c.sx, sy: c.sy, roll: (c.rot * Math.PI) / 180 + look.roll };
}
/** Where the face box starts inside the image (image px), and the whole-pixel shift a moment's `tx` and lean add. */
function frameOrigin(input: BotFaceRasterInput, G: BotFaceGeometry, scale: number, k: number): { pad: number; shift: number } {
    const m = input.moment; if (!m) return { pad: 0, shift: 0 };
    const pivot = Math.sin((m.channels.rot * Math.PI) / 180) * G.bot * k; // lean about the foot, not the centre
    return { pad: Math.round(m.pad * scale), shift: Math.round(m.channels.tx * input.size * scale + pivot) };
}

/** A hero's body at this moment: blended toward its limb pose while working or needing you (lists stay still). */
function heroGeometry(input: BotFaceRasterInput, G: BotFaceGeometry, hinted: boolean): BotFaceGeometry {
    const morph = input.hero && !input.identity.shape ? botFaceMorphAt(input.identity.body, input.mood, input.hero.t, input.hero.rest) : null;
    return morph ? botFaceMorphGeometry(G, input.identity.body, morph, hinted) : G;
}

function ditherPitch(size: number, dpr: number, hero: boolean): number {
    return hero ? Math.max(1, Math.round(Math.max(2, Math.round(size / 34) * dpr * 0.75)))
        : Math.max(2, Math.round((size * dpr) / (size <= 18 ? 9 : size <= 24 ? 10.5 : 12)));
}

function projectFront(S: Slab, inner: number, k: number, x: number, y: number): void {
    const mx = x * S.scX, my = y * S.scY, mz = BOT_FACE_DEPTH * S.scZ;
    const R = S.R;
    const wx = R[0] * mx + R[3] * my + R[6] * mz + S.offX;
    const wy = R[1] * mx + R[4] * my + R[7] * mz + S.offY;
    const wz = R[2] * mx + R[5] * my + R[8] * mz + S.offZ;
    const f = CAM / (CAM - wz);
    SCRATCH[PROJ_X] = inner + wx * f * k;
    SCRATCH[PROJ_Y] = inner + wy * f * k;
}

/** Dither: the fine-cell colour pixel dither, three tones of the body's own colour by the Bayer matrix. */
/** Dither's hero: the fine-cell colour pixel dither, three tones of the body's own colour by the Bayer matrix. */
function dither(input: BotFaceRasterInput): BotFaceRasterImage {
    const { identity, size, dpr, theme, hero } = input;
    if (!hero) return ditherList(input);
    const G = heroGeometry(input, botFaceGeometry(identity.body, resolveBotFaceArt(identity), false), false);
    const S = slab(G, hero.pose, true);
    const img = image(size, dpr); const imgW = img.width, imgH = img.height, imgData = img.data;
    const k = Math.max(1, Math.round(size * dpr)) / (2 * S.view);
    const pitch = ditherPitch(size, dpr, true);
    const mw = botFaceMouthWidth(G, 1.35); const stops = BOT_FACE_COLOURS[identity.colour].stops(theme); const gain = hero.pose.gain;
    const cells = Math.ceil((imgW + pitch) / pitch);
    const inner = Math.max(1, Math.round(size * dpr)) / 2;
    const R = S.R;
    for (let cy = 0; cy < cells; cy++) for (let cx = 0; cx < cells; cx++) {
        const X = ((cx + 0.5) * pitch - inner) / k, Y = ((cy + 0.5) * pitch - inner) / k;
        if (!sampleSurfaceAt(S, X, Y)) continue;
        const px = SCRATCH[HIT_X], py = SCRATCH[HIT_Y], pz = SCRATCH[HIT_Z];
        sampleAlbedoAt(stops, G, px, py, 0.22, 0.72);
        const ar = SCRATCH[ALB_R], ag = SCRATCH[ALB_G], ab = SCRATCH[ALB_B];
        if (SCRATCH[HIT_HAS_N] !== 0) sampleRotN(R, SCRATCH[HIT_NX], SCRATCH[HIT_NY], SCRATCH[HIT_NZ]);
        else sampleRotFrontNormal(R, G, px, py);
        shadeCeramic(ar, ag, ab, SCRATCH[ROT_NX], SCRATCH[ROT_NY], SCRATCH[ROT_NZ]);
        let lum = clamp01((SCRATCH[SHADE_R] * gain) * LUM_R + (SCRATCH[SHADE_G] * gain) * LUM_G + (SCRATCH[SHADE_B] * gain) * LUM_B);
        if (pz > 0 && botFaceStrokesDistance(px, py, S.mouth) < mw) lum *= 0.25; // the carved groove, on the front only
        const by = (BAYER[(cy % 4) * 4 + (cx % 4)] + 0.5) / 16;
        const tone = clamp01(Math.floor(clamp01(lum * 1.15) * 2 + by) / 2);
        let cr: number, cg: number, cb: number;
        if (lum < 0.04) {
            cr = ar * 0.58 * 0.78 * 255; cg = ag * 0.58 * 0.78 * 255; cb = ab * 0.58 * 0.78 * 255;
        } else if (tone < 0.25) {
            cr = ar * 0.58 * 255; cg = ag * 0.58 * 255; cb = ab * 0.58 * 255;
        } else if (tone < 0.75) {
            cr = ar * 0.98 * 255; cg = ag * 0.98 * 255; cb = ab * 0.98 * 255;
        } else {
            cr = (ar + (1 - ar) * 0.4) * 255; cg = (ag + (1 - ag) * 0.4) * 255; cb = (ab + (1 - ab) * 0.4) * 255;
        }
        const x0 = cx * pitch, x1 = Math.min(imgW, (cx + 1) * pitch);
        const y0 = cy * pitch, y1 = Math.min(imgH, (cy + 1) * pitch);
        for (let y = y0; y < y1; y++) {
            let pi = (y * imgW + x0) * 4;
            for (let x = x0; x < x1; x++) {
                imgData[pi] = cr; imgData[pi + 1] = cg; imgData[pi + 2] = cb; imgData[pi + 3] = 255;
                pi += 4;
            }
        }
    }
    return img;
}

/**
 * Dither's list form (R8 direction C at rest: hinted and lit). Each cell is kept by its covered area (3×3 samples, at
 * least half), not its centre; three tones are dithered only in a narrow band between two (a 2×2 checker, no speckle);
 * the mouth owns the whole cells its centre line crosses; and one key light from the top left bevels the silhouette in
 * whole cells: lit top and left edges, shaded right edge, the deepest tone on the ground line, a lit lower lip.
 */
function ditherList(input: BotFaceRasterInput): BotFaceRasterImage {
    const { identity, size, dpr, theme } = input; const body = resolveBotFaceArt(identity);
    const G = botFaceGeometry(identity.body, body, true);
    const pose = input.moment ? momentPose(G, input.moment, input.mutter) : botFaceListPose(input.mood, input.mutter); const S = slab(G, pose, false);
    const img = image(size, dpr, input.moment?.pad); const imgW = img.width, imgH = img.height, imgData = img.data;
    const box = Math.max(1, Math.round(size * dpr)); const k = box / (2 * S.view);
    const pitch = ditherPitch(size, dpr, false);
    const { pad, shift } = frameOrigin(input, G, dpr, k); const ox = pad + shift, oy = pad, inner = box / 2;
    const c0 = -Math.ceil(ox / pitch), c1 = Math.ceil((imgW - ox) / pitch), r0 = -Math.ceil(oy / pitch), r1 = Math.ceil((imgH - oy) / pitch);
    const nC = c1 - c0, nR = r1 - r0;
    ensureDitherCells(nC * nR);
    const stops = BOT_FACE_COLOURS[identity.colour].stops(theme);
    const R = S.R;
    for (let cy = r0; cy < r1; cy++) for (let cx = c0; cx < c1; cx++) {
        let hits = 0, hasBest = false, bestX = 0, bestY = 0, bd = Infinity;
        for (let sy = 0; sy < 3; sy++) for (let sx = 0; sx < 3; sx++) {
            const X = ((cx + (sx + 0.5) / 3) * pitch - inner) / k, Y = ((cy + (sy + 0.5) / 3) * pitch - inner) / k;
            if (!sampleSurfaceAt(S, X, Y)) continue;
            hits++;
            const dd = (sx - 1) ** 2 + (sy - 1) ** 2;
            if (dd < bd) { bd = dd; hasBest = true; bestX = SCRATCH[HIT_X]; bestY = SCRATCH[HIT_Y]; }
        }
        if (!hasBest || hits < 5) continue;
        sampleAlbedoAt(stops, G, bestX, bestY, 0.26, 0.7);
        const ar = SCRATCH[ALB_R], ag = SCRATCH[ALB_G], ab = SCRATCH[ALB_B];
        sampleRotFrontNormal(R, G, bestX, bestY);
        const nz = SCRATCH[ROT_NZ];
        shadeCeramic(ar, ag, ab, SCRATCH[ROT_NX], SCRATCH[ROT_NY], nz);
        const idx = (cy - r0) * nC + (cx - c0);
        ditherPresent[idx] = 1;
        ditherAlbR[idx] = ar;
        ditherAlbG[idx] = ag;
        ditherAlbB[idx] = ab;
        ditherNz[idx] = nz;
        ditherLum[idx] = clamp01(SCRATCH[SHADE_R] * LUM_R + SCRATCH[SHADE_G] * LUM_G + SCRATCH[SHADE_B] * LUM_B);
    }
    const cellIndex = (cx: number, cy: number) => (cx < c0 || cy < r0 || cx >= c1 || cy >= r1 ? -1 : (cy - r0) * nC + (cx - c0));
    const hasCell = (cx: number, cy: number) => {
        const idx = cellIndex(cx, cy);
        return idx >= 0 && ditherPresent[idx] !== 0;
    };
    // The mouth as a glyph: the cells its centre line crosses, projected through the pose (front only).
    if (pose.mouth.dots) {
        // "…" hinted (lab R9): single cells one empty cell apart, centred on the mouth, on its unlifted row; the row
        // moves up a cell when a dot would have no body under it, and a raised dot sits one cell higher.
        const rest = botFaceMouthStrokes(G, { ...pose.mouth, lift: undefined });
        const midIdx = (rest.length - 1) >> 1;
        const mid = rest[midIdx][0];
        projectFront(S, inner, k, mid[0], mid[1]);
        const ccx = Math.floor(SCRATCH[PROJ_X] / pitch), ccy = Math.floor(SCRATCH[PROJ_Y] / pitch);
        let shiftRowUp = false;
        for (let i = 0; i < rest.length; i++) {
            if (!hasCell(ccx + 2 * (i - midIdx), ccy + 1)) {
                shiftRowUp = true;
                break;
            }
        }
        const row = shiftRowUp ? ccy - 1 : ccy;
        const lift = pose.mouth.lift;
        for (let i = 0; i < rest.length; i++) {
            const idx = cellIndex(ccx + 2 * (i - midIdx), row - (lift?.[i] ? 1 : 0));
            if (idx >= 0 && ditherPresent[idx] !== 0 && ditherNz[idx] > 0.15) ditherMouth[idx] = 1;
        }
    } else {
        for (let s = 0; s < S.mouth.length; s++) {
            const line = S.mouth[s];
            for (let i = 1; i < line.length; i++) {
                const lx0 = line[i - 1][0], ly0 = line[i - 1][1], lx1 = line[i][0], ly1 = line[i][1];
                for (let t = 0; t <= 1; t += 0.05) {
                    projectFront(S, inner, k, lerp(lx0, lx1, t), lerp(ly0, ly1, t));
                    const idx = cellIndex(Math.floor(SCRATCH[PROJ_X] / pitch), Math.floor(SCRATCH[PROJ_Y] / pitch));
                    if (idx >= 0 && ditherPresent[idx] !== 0 && ditherNz[idx] > 0.15) ditherMouth[idx] = 1;
                }
            }
        }
    }
    const inkPaper = identity.colour === 'ink' && theme === 'light';
    for (let cy = r0; cy < r1; cy++) for (let cx = c0; cx < c1; cx++) {
        const idx = (cy - r0) * nC + (cx - c0);
        if (ditherPresent[idx] === 0) continue;
        const q = clamp01(ditherLum[idx] * 1.15) * 2, f = q - Math.floor(q);
        let tone = Math.min(2, Math.floor(q) + (f > 0.62 ? 1 : f > 0.38 ? (cx + cy) & 1 : 0));
        const upIdx = cellIndex(cx, cy - 1);
        const hasUp = upIdx >= 0 && ditherPresent[upIdx] !== 0;
        if (!hasCell(cx, cy + 1)) tone = -1;
        else if (!hasCell(cx + 1, cy)) tone = Math.min(tone, 0);
        else if (!hasUp || !hasCell(cx - 1, cy)) tone = 2;
        else tone = Math.max(1, tone);
        const isMouth = ditherMouth[idx] !== 0;
        if (!isMouth && hasUp && ditherMouth[upIdx] !== 0) tone = 2;
        const ar = ditherAlbR[idx], ag = ditherAlbG[idx], ab = ditherAlbB[idx];
        let cr: number, cg: number, cb: number;
        if (isMouth) {
            if (inkPaper) { cr = 255; cg = 255; cb = 255; }
            else { cr = ar * 0.24 * 255; cg = ag * 0.24 * 255; cb = ab * 0.24 * 255; }
        } else if (tone < 0) {
            cr = ar * 0.44 * 255; cg = ag * 0.44 * 255; cb = ab * 0.44 * 255;
        } else if (tone === 0) {
            cr = ar * 0.58 * 255; cg = ag * 0.58 * 255; cb = ab * 0.58 * 255;
        } else if (tone === 1) {
            cr = ar * 0.98 * 255; cg = ag * 0.98 * 255; cb = ab * 0.98 * 255;
        } else {
            cr = (ar + (1 - ar) * 0.4) * 255; cg = (ag + (1 - ag) * 0.4) * 255; cb = (ab + (1 - ab) * 0.4) * 255;
        }
        const x0 = Math.max(0, ox + cx * pitch), x1 = Math.min(imgW, ox + (cx + 1) * pitch);
        const y0 = Math.max(0, oy + cy * pitch), y1 = Math.min(imgH, oy + (cy + 1) * pitch);
        for (let y = y0; y < y1; y++) {
            let pi = (y * imgW + x0) * 4;
            for (let x = x0; x < x1; x++) {
                imgData[pi] = cr; imgData[pi + 1] = cg; imgData[pi + 2] = cb; imgData[pi + 3] = 255;
                pi += 4;
            }
        }
    }
    return img;
}

/** Solid: the matte slab with the flat printed smile; a hero stands on a soft contact shadow. */
function solid(input: BotFaceRasterInput): BotFaceRasterImage {
    const { identity, size, dpr, theme, hero } = input; const body = resolveBotFaceArt(identity);
    const G = heroGeometry(input, botFaceGeometry(identity.body, body, true), true);
    const pose = hero?.pose ?? (input.moment ? momentPose(G, input.moment, input.mutter) : botFaceListPose(input.mood, input.mutter)); const S = slab(G, pose, !!hero);
    // Matte shading is smooth, so a hero shades one sample per point and the painter filters the upscale: per-pixel
    // shading at 2–3× device pixels cost ~4–9× more per frame for no visible gain (lane LB-UI measurement).
    const scale = hero ? Math.min(dpr, 1) : dpr;
    const img: { width: number; height: number; data: Uint8ClampedArray<ArrayBuffer>; smooth?: boolean } = image(size, scale, hero ? 0 : input.moment?.pad);
    if (hero && dpr > 1) img.smooth = true;
    const imgW = img.width, imgH = img.height, imgData = img.data;
    const k = Math.max(1, Math.round(size * scale)) / (2 * S.view); const aa = 1 / k;
    const { pad, shift } = frameOrigin(input, G, scale, k); const cx0 = pad + shift + Math.max(1, Math.round(size * scale)) / 2, cy0 = pad + Math.max(1, Math.round(size * scale)) / 2;
    // A list face is hinted (R8 A/B): a mouth of at least 1.5 css px, half the anti-alias ramp, a steeper key light with
    // a soft highlight, and a contact shade under the foot that stays on the floor while the body lifts.
    const list = !hero;
    // A dot reads as a dot only a little rounder than the stroke (lab R9: 1.6 × the stroke's half-width).
    const mw = (list ? Math.max(botFaceMouthWidth(G, 1.5), 0.75 / (size / (2 * S.view))) : botFaceMouthWidth(G, 1.25)) * (pose.mouth.dots ? 1.6 : 1);
    const stops = BOT_FACE_COLOURS[identity.colour].stops(theme);
    const smileR = theme === 'dark' ? SMILE_DARK_R : SMILE_LIGHT_R;
    const smileG = theme === 'dark' ? SMILE_DARK_G : SMILE_LIGHT_G;
    const smileB = theme === 'dark' ? SMILE_DARK_B : SMILE_LIGHT_B;
    const shadow = hero ? (theme === 'dark' ? 0.5 : 0.22) * (1 + pose.ty * 2.5) : theme === 'dark' ? 0.42 : 0.2;
    const floor = G.bot + (hero ? 0.07 : 0.04), spread = hero ? 0.78 : 0.7, depth = hero ? 0.11 : 0.07;
    const spreadScX = spread * S.scX;
    // Only pixels the posed slab or its shadow can reach are shaded: the slab's projected box, and the shadow's band.
    computeProjectedBox(S, aa);
    const bx0 = SCRATCH[BOX_X0], bx1 = SCRATCH[BOX_X1], by0 = SCRATCH[BOX_Y0], by1 = SCRATCH[BOX_Y1];
    const shX0 = S.offX - 3 * spreadScX, shX1 = S.offX + 3 * spreadScX, shY0 = floor - 3 * depth, shY1 = floor + 3 * depth;
    const R = S.R;
    const frontX = R[6], frontY = R[7], frontZ = R[8];
    const mwHi = mw * 1.05, mwLo = mw * (list ? 0.9 : 0.8);
    computeMouthBox(S.mouth, mwHi);
    const mx0 = SCRATCH[MOUTH_X0], mx1 = SCRATCH[MOUTH_X1], my0 = SCRATCH[MOUTH_Y0], my1 = SCRATCH[MOUTH_Y1];
    const flatSdThreshold = -BOT_FACE_RIM - 2 * BOT_FACE_NORMAL_STEP;
    const matteContrast = list ? 1.6 : 1;
    const gain = pose.gain;
    const isTurn = S.turn;
    const offX = S.offX;
    for (let py = 0; py < imgH; py++) {
        const Y = (py + 0.5 - cy0) / k;
        const rowBody = Y >= by0 && Y <= by1, rowShadow = Y >= shY0 && Y <= shY1;
        if (!rowBody && !rowShadow) continue;
        const rowOffset = py * imgW;
        const shYTerm = rowShadow ? ((Y - floor) / depth) ** 2 : 0;
        for (let px = 0; px < imgW; px++) {
            const X = (px + 0.5 - cx0) / k;
            const inBody = rowBody && X >= bx0 && X <= bx1, inShadow = rowShadow && X >= shX0 && X <= shX1;
            if (!inBody && !inShadow) continue;
            const sh = inShadow ? shadow * Math.exp(-(((X - offX) / spreadScX) ** 2) - shYTerm) : 0;
            let hasP = false;
            if (inBody) {
                if (isTurn) {
                    hasP = sampleTraceSlab(S, X, Y);
                } else {
                    sampleHitAt(S, X, Y);
                    SCRATCH[HIT_HAS_N] = 0;
                    hasP = true;
                }
            }
            const hx = hasP ? SCRATCH[HIT_X] : 0;
            const hy = hasP ? SCRATCH[HIT_Y] : 0;
            const sd = hasP ? botFaceSd(G, hx, hy) : Infinity;
            const ramp = clamp01(0.5 - sd / aa);
            const hasN = hasP && SCRATCH[HIT_HAS_N] !== 0;
            const cov = hasN && SCRATCH[HIT_NZ] === 0 ? 1 : list ? smoothstep(0.15, 0.85, ramp) : ramp; // a wall is opaque
            if (cov <= 0 && sh <= 0.002) continue;
            let r = 0, g = 0, b = 0;
            if (cov > 0 && hasP) {
                // Deep inside the outline the face is flat, so its normal is the slab's front (no field samples needed).
                let nx: number, ny: number, nz: number;
                if (hasN) {
                    sampleRotN(R, SCRATCH[HIT_NX], SCRATCH[HIT_NY], SCRATCH[HIT_NZ]);
                    nx = SCRATCH[ROT_NX]; ny = SCRATCH[ROT_NY]; nz = SCRATCH[ROT_NZ];
                } else if (sd < flatSdThreshold) {
                    nx = frontX; ny = frontY; nz = frontZ;
                } else {
                    sampleRotFrontNormal(R, G, hx, hy);
                    nx = SCRATCH[ROT_NX]; ny = SCRATCH[ROT_NY]; nz = SCRATCH[ROT_NZ];
                }
                sampleAlbedoAt(stops, G, hx, hy, 0.34, 0.62);
                shadeMatte(SCRATCH[ALB_R], SCRATCH[ALB_G], SCRATCH[ALB_B], nx, ny, nz, matteContrast);
                const spec = list ? clamp01(nx * HLX + ny * HLY + nz * HLZ) ** 24 * 0.38 : 0;
                r = (SCRATCH[SHADE_R] + spec) * gain;
                g = (SCRATCH[SHADE_G] + spec) * gain;
                b = (SCRATCH[SHADE_B] + spec) * gain;
                if (SCRATCH[HIT_Z] > 0 && nz > 0.15 && hx >= mx0 && hx <= mx1 && hy >= my0 && hy <= my1) {
                    const m = smoothstep(mwHi, mwLo, botFaceStrokesDistance(hx, hy, S.mouth));
                    r += (smileR - r) * m; g += (smileG - g) * m; b += (smileB - b) * m;
                }
            }
            const sa = sh * (1 - cov); const a = cov + sa; if (a <= 0) continue;
            const pi = (rowOffset + px) * 4;
            imgData[pi] = (clamp01(r) * cov / a) * 255;
            imgData[pi + 1] = (clamp01(g) * cov / a) * 255;
            imgData[pi + 2] = (clamp01(b) * cov / a) * 255;
            imgData[pi + 3] = a * 255;
        }
    }
    return img;
}
/** The model-space box beyond which a point is farther than `reach` from the mouth line (the smile cannot touch it). */
function computeMouthBox(strokes: readonly (readonly (readonly [number, number])[])[], reach: number): void {
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (let s = 0; s < strokes.length; s++) {
        const line = strokes[s];
        for (let i = 0; i < line.length; i++) {
            const x = line[i][0], y = line[i][1];
            if (x < x0) x0 = x;
            if (x > x1) x1 = x;
            if (y < y0) y0 = y;
            if (y > y1) y1 = y;
        }
    }
    SCRATCH[MOUTH_X0] = x0 - reach; SCRATCH[MOUTH_X1] = x1 + reach; SCRATCH[MOUTH_Y0] = y0 - reach; SCRATCH[MOUTH_Y1] = y1 + reach;
}
/** The screen-space box (model-view units) the posed slab can cover: its model box's eight corners, projected. */
function computeProjectedBox(S: Slab, pad: number): void {
    const { R, scX, scY, scZ, offX, offY, offZ, G } = S;
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    const mz0 = S.turn ? -BOT_FACE_DEPTH : 0, mz1 = BOT_FACE_DEPTH;
    for (let ix = 0; ix < 2; ix++) {
        const x = (ix === 0 ? -G.ext : G.ext) * scX;
        for (let iy = 0; iy < 2; iy++) {
            const y = (iy === 0 ? G.top : G.bot) * scY;
            for (let iz = 0; iz < 2; iz++) {
                const z = (iz === 0 ? mz0 : mz1) * scZ;
                const wx = R[0] * x + R[3] * y + R[6] * z + offX;
                const wy = R[1] * x + R[4] * y + R[7] * z + offY;
                const wz = R[2] * x + R[5] * y + R[8] * z + offZ;
                const f = CAM / (CAM - wz);
                const sx = wx * f, sy = wy * f;
                if (sx < x0) x0 = sx;
                if (sx > x1) x1 = sx;
                if (sy < y0) y0 = sy;
                if (sy > y1) y1 = sy;
            }
        }
    }
    const m = 2 * pad;
    SCRATCH[BOX_X0] = x0 - m; SCRATCH[BOX_X1] = x1 + m; SCRATCH[BOX_Y0] = y0 - m; SCRATCH[BOX_Y1] = y1 + m;
}

/* ═══ Pixel: locked sprites on a whole-pixel grid ═══ */
type Grid = string[];
const spriteKey = (k: string, set: Readonly<Record<string, unknown>>) => (set[k] ? k : set[PIXEL_SPRITE_OF[k] ?? ''] ? PIXEL_SPRITE_OF[k] : 'bag');
function maxRowLength(g: Grid): number {
    let max = 0;
    for (let i = 0; i < g.length; i++) {
        if (g[i].length > max) max = g[i].length;
    }
    return max;
}
function overlay(rows: Grid, r: number, s: string) {
    if (!rows[r]) return; const a = rows[r].split('');
    for (let i = 0; i < s.length; i++) { if (s[i] === 'X' || s[i] === 'F') a[i] = s[i]; else if (s[i] === 'o') a[i] = '.'; }
    rows[r] = a.join('');
}
const face12 = (mood: BotFaceMood, mutter?: BotFaceMutter) => (mood === 'working' && mutter != null ? PIXEL_MUTTER12[mutter] : PIXEL_FACE12[mood]);
const face8 = (mood: BotFaceMood, mutter?: BotFaceMutter) => (mood === 'working' && mutter != null ? PIXEL_MUTTER8[mutter] : PIXEL_FACE8[mood]);
function padRows(W: number, ox: number, head: readonly string[], face: readonly string[], body: readonly string[]): Grid {
    const left = '.'.repeat(ox);
    const out: Grid = new Array(head.length + face.length + body.length);
    let idx = 0;
    for (let i = 0; i < head.length; i++) { const r = head[i]; out[idx++] = left + r + '.'.repeat(Math.max(0, W - ox - r.length)); }
    for (let i = 0; i < face.length; i++) { const r = face[i]; out[idx++] = left + r + '.'.repeat(Math.max(0, W - ox - r.length)); }
    for (let i = 0; i < body.length; i++) { const r = body[i]; out[idx++] = left + r + '.'.repeat(Math.max(0, W - ox - r.length)); }
    return out;
}
function grid12(shape: string, mood: BotFaceMood, frame: number, mutter?: BotFaceMutter): Grid {
    const sp = PIXEL_SPRITES12[spriteKey(shape, PIXEL_SPRITES12)]; const W = sp.W, ox = sp.ox ?? 0;
    const n = Math.max(sp.below.length, sp.over?.length ?? 1, sp.above?.length ?? 1); const f = frame % n;
    const body = sp.alt && f % 2 ? sp.alt : sp.body;
    const rows = padRows(W, ox, PIXEL_HEAD12, face12(mood, mutter), body);
    if (sp.over) { const ov = sp.over[f % sp.over.length]; for (const r in ov) overlay(rows, Number(r), ov[r]); }
    return [...(sp.above ? sp.above[f % sp.above.length] : []), ...rows, ...(sp.below[f % sp.below.length] ?? [])];
}
function grid8(shape: string, mood: BotFaceMood, mutter?: BotFaceMutter): Grid {
    const sp = PIXEL_SPRITES8[spriteKey(shape, PIXEL_SPRITES8)]; const W = sp.W, ox = sp.ox ?? 0;
    const rows = padRows(W, ox, PIXEL_HEAD8, face8(mood, mutter), PIXEL_BODY8);
    if (sp.over) for (const r in sp.over) overlay(rows, Number(r), sp.over[r]);
    return [...(sp.above ?? []), ...rows, ...(sp.below ?? [])];
}
export function botFacePixelFrames(shape: string): number {
    const sp = PIXEL_SPRITES12[spriteKey(shape, PIXEL_SPRITES12)];
    return Math.max(sp.below.length, sp.over?.length ?? 1, sp.above?.length ?? 1, sp.alt ? 2 : 1);
}
/** The sprite, its drawn pixel (device px) and its face rows (the mouth) for this face and moment. */
function pixelLayout(input: BotFaceRasterInput, img: { width: number; height: number }): { g: Grid; px: number; face: number; faceRows: number } {
    const { identity, size, dpr, hero } = input; const t = hero?.t ?? 0;
    const mood: BotFaceMood = input.mood === 'done' && (!hero || hero.rest || t > BOT_FACE_DONE_MS) && hero ? 'quiet' : input.mood;
    const micro = size <= 24 && !hero; let g: Grid; let px: number;
    if (identity.shape) {
        const sprite = deriveBotFaceSprite(identity.shape, mood, micro ? 8 : 12, input.mutter);
        g = sprite.grid;
        const cols = maxRowLength(g);
        px = hero ? Math.max(1, Math.floor(Math.min(img.width / cols, img.height / Math.max(g.length, 12)) * 0.8))
            : Math.max(1, Math.floor(size * dpr * (micro ? 0.94 : 0.8) / Math.max(micro ? 8 : 12, cols * 0.86, g.length * 0.8)));
        return { g, px, face: sprite.mouthRow, faceRows: sprite.mouthRows };
    }
    if (micro) {
        g = grid8(identity.body, mood, input.mutter); const cols = maxRowLength(g);
        // R8 A: the micro sprite fills 94% of the rail box (R6: 80%).
        px = Math.max(1, Math.floor((size * dpr * 0.94) / Math.max(8, cols * 0.86, g.length * 0.8)));
        return { g, px, face: (PIXEL_SPRITES8[spriteKey(identity.body, PIXEL_SPRITES8)].above?.length ?? 0) + PIXEL_HEAD8.length, faceRows: 2 };
    }
    {
        const per = input.mood === 'working' ? 240 : 560; const frame = hero && !hero.rest ? Math.floor(t / per) % botFacePixelFrames(identity.body) : 0;
        g = grid12(identity.body, mood, frame, input.mutter); const cols = maxRowLength(g);
        px = hero ? Math.max(1, Math.floor(Math.min(img.width / cols, img.height / Math.max(g.length, 12)) * 0.8))
            : Math.max(1, Math.floor((size * dpr * 0.8) / Math.max(12, cols * 0.86, g.length * 0.8)));
    }
    const sp = PIXEL_SPRITES12[spriteKey(identity.body, PIXEL_SPRITES12)];
    return { g, px, face: (sp.above?.[0]?.length ?? 0) + PIXEL_HEAD12.length, faceRows: 3 };
}
function pixelBetween(row: string, x: number): boolean {
    const len = row.length;
    let hasLeft = false;
    const leftEnd = x < len ? x : len;
    for (let i = 0; i < leftEnd; i++) {
        if (row.charCodeAt(i) !== 46) { hasLeft = true; break; }
    }
    if (!hasLeft) return false;
    for (let i = x + 1; i < len; i++) {
        if (row.charCodeAt(i) !== 46) return true;
    }
    return false;
}
function pixel(input: BotFaceRasterInput): BotFaceRasterImage {
    const { identity, theme, hero } = input; const img = image(input.size, input.dpr); const t = hero?.t ?? 0;
    const imgW = img.width, imgH = img.height, imgData = img.data;
    const { g, px, face, faceRows } = pixelLayout(input, img);
    const cols = maxRowLength(g), rows = g.length; const live = hero && !hero.rest;
    const lit = !hero, look = hero ? 0 : input.look ?? 0;
    const hop = live && input.mood === 'needsYou' && t < 500 ? (t < 140 ? 0 : t < 360 ? 1 : 0) : 0;
    const dh = live && input.mood === 'done' ? (t > 140 && t < 520 ? 2 : t > 520 && t < 700 ? 1 : 0) : 0;
    const ox = Math.floor((imgW - cols * px) / 2), oy = Math.floor((imgH - rows * px) / 2) - (hop + dh) * px;
    const stops = BOT_FACE_COLOURS[identity.colour].stops(theme);
    sampleGradient(stops, 0.5); const baseR = SCRATCH[GRAD_R], baseG = SCRATCH[GRAD_G], baseB = SCRATCH[GRAD_B];
    sampleGradient(stops, 0.18); const hiR = SCRATCH[GRAD_R], hiG = SCRATCH[GRAD_G], hiB = SCRATCH[GRAD_B];
    sampleGradient(stops, 0.86); const loR = SCRATCH[GRAD_R], loG = SCRATCH[GRAD_G], loB = SCRATCH[GRAD_B];
    const flashR = hiR + (255 - hiR) * 0.5, flashG = hiG + (255 - hiG) * 0.5, flashB = hiB + (255 - hiB) * 0.5;
    const deepR = loR * 0.72, deepG = loG * 0.72, deepB = loB * 0.72;
    const specR = hiR + (255 - hiR) * 0.45, specG = hiG + (255 - hiG) * 0.45, specB = hiB + (255 - hiB) * 0.45;
    const at = (x: number, y: number) => (g[y]?.[x] && g[y][x] !== '.' ? g[y][x] : null);
    const fillCell = (gx: number, gy: number, cr: number, cg: number, cb: number, a: number) => {
        const x0 = Math.max(0, ox + gx * px), x1 = Math.min(imgW, ox + (gx + 1) * px);
        const y0 = Math.max(0, oy + gy * px), y1 = Math.min(imgH, oy + (gy + 1) * px);
        for (let y = y0; y < y1; y++) {
            let pi = (y * imgW + x0) * 4;
            for (let x = x0; x < x1; x++) {
                imgData[pi] = cr; imgData[pi + 1] = cg; imgData[pi + 2] = cb; imgData[pi + 3] = a;
                pi += 4;
            }
        }
    };
    // A look moves only the face rows: their holes are filled with the body, then cut again one sprite pixel over.
    const inFace = (y: number) => look !== 0 && y >= face && y < face + faceRows;
    const cols07 = cols * 0.7;
    for (let y = 0; y < rows; y++) {
        const row = g[y];
        const yInFace = inFace(y);
        for (let x = 0; x < cols; x++) {
            const c = at(x, y) ?? (yInFace && pixelBetween(row, x) ? 'X' : null); if (!c) continue;
            // 0 = base, 1 = hi, 2 = lo, 3 = flash, 4 = deep, 5 = spec
            let tone = c === 'F' ? 3 : !at(x, y - 1) && x < cols07 ? 1 : !at(x + 1, y) || !at(x, y + 1) ? 2 : 0;
            // R8 B: one key light, top left: a deep ground row, a highlight on the top-left corner, a lit left edge.
            if (lit) {
                if (!at(x, y + 1) && !yInFace) tone = 4;
                else if (!at(x - 1, y) && !at(x, y - 1)) tone = 5;
                else if (!at(x - 1, y) && tone === 0) tone = 1;
            }
            if (tone === 0) fillCell(x, y, baseR, baseG, baseB, 255);
            else if (tone === 1) fillCell(x, y, hiR, hiG, hiB, 255);
            else if (tone === 2) fillCell(x, y, loR, loG, loB, 255);
            else if (tone === 3) fillCell(x, y, flashR, flashG, flashB, 255);
            else if (tone === 4) fillCell(x, y, deepR, deepG, deepB, 255);
            else fillCell(x, y, specR, specG, specB, 255);
        }
    }
    if (look) {
        for (let y = face; y < face + faceRows; y++) {
            const row = g[y];
            for (let x = 1; x < cols - 1; x++) {
                if (at(x, y) || !pixelBetween(row, x)) continue;
                const tx = x + look;
                if (at(tx, y) || pixelBetween(row, tx)) fillCell(tx, y, 0, 0, 0, 0);
            }
        }
    }
    if (live && input.mood === 'done' && t < BOT_FACE_DONE_MS) {
        const k = Math.floor(t / 180) % 3;
        sampleGradient(stops, 0.15);
        const sr = SCRATCH[GRAD_R], sg = SCRATCH[GRAD_G], sb = SCRATCH[GRAD_B];
        if (k % 2 === 0) fillCell(-2, 1, sr, sg, sb, 255);
        if ((1 + k) % 2 === 0) fillCell(cols + 1, 3, sr, sg, sb, 255);
        if ((2 + k) % 2 === 0) fillCell(-1, 8, sr, sg, sb, 255);
        if ((3 + k) % 2 === 0) fillCell(cols, 10, sr, sg, sb, 255);
        if ((4 + k) % 2 === 0) fillCell(cols + 2, 0, sr, sg, sb, 255);
    }
    return img;
}

/** Greyscale for a face whose Session is not live (the generic avatars' `monochrome`). */
function monochrome(img: BotFaceRasterImage): BotFaceRasterImage {
    const d = img.data;
    for (let i = 0; i < d.length; i += 4) { const l = d[i] * LUM_R + d[i + 1] * LUM_G + d[i + 2] * LUM_B; d[i] = d[i + 1] = d[i + 2] = l; }
    return img;
}

/**
 * The face's own grid step in css px: Dither's cell, Pixel's drawn sprite pixel, one device pixel for Solid. Motion
 * that steps (Pixel's moves, Dither's breath) steps in this, so it never falls off the drawing's grid.
 */
export function botFaceRasterStep(input: BotFaceRasterInput): number {
    const device = input.style === 'dither' ? ditherPitch(input.size, input.dpr, !!input.hero)
        : input.style === 'pixel' ? pixelLayout(input, image(input.size, input.dpr)).px : 1;
    return device / input.dpr;
}

/** One frame of a raster-style face. Pure: the same input always draws the same pixels. */
export function drawBotFaceRaster(input: BotFaceRasterInput): BotFaceRasterImage {
    const img = input.style === 'dither' ? dither(input) : input.style === 'solid' ? solid(input) : pixel(input);
    return new BotFaceRasterResource(input.monochrome ? monochrome(img) : img);
}
