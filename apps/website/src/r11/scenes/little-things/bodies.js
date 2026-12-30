// The App's own Bot bodies (the list in BotFacePicker, packages/protocol sessionBotV1), drawn by the App's own renderer.
import * as F from '../../engines/face.js';

/** Every body, in the App's order, with one of the App's colours. The first four rows of the list, then the odd ones. */
export const BODIES = [
  ['crab', 'daybreak'], ['squid', 'lagoon'], ['octopus', 'orchid'], ['ufo', 'aurora'], ['specter', 'glacier'], ['ghost', 'glacier'], ['beetle', 'moss'], ['spider', 'indigo'], ['jelly', 'orchid'], ['hopper', 'moss'], ['pup', 'sand'], ['drone', 'lagoon'],
  ['robot', 'indigo'], ['walker', 'daybreak'], ['rocket', 'daybreak'], ['feet', 'lagoon'], ['tail', 'sand'], ['drip', 'glacier'], ['bracelegs', 'aurora'], ['tagclaws', 'orchid'], ['cursortail', 'indigo'], ['termbody', 'moss'], ['antlers', 'sand'], ['semi', 'lagoon'],
  ['brackets', 'aurora'], ['cursor', 'glacier'], ['bean', 'moss'], ['squat', 'orchid'], ['bag', 'daybreak'], ['loaf', 'sand'], ['puddle', 'lagoon'], ['tower', 'indigo'], ['stilts', 'aurora'], ['tall', 'orchid'], ['cat', 'sand'],
];

/** One Bot on a canvas, `size` CSS pixels large, standing on the canvas's lower edge. */
export function paintBody(canvas, n, { size, mood = 'quiet', theme = 'dark' }) {
  const [body, palette] = BODIES[n % BODIES.length], dpr = Math.min(2, devicePixelRatio || 1), identity = F.resolveBotFaceIdentity(body, { body, palette });
  const im = F.drawBotFaceRaster({ identity, style: 'dither', mood, size, dpr, theme, hero: { pose: F.botFaceHeroPose(mood, 0, identity.seed, true), t: 0, rest: true } });
  let foot = im.height; look: for (let y = im.height - 1; y > 0; y--) for (let x = 0; x < im.width; x++) if (im.data[(y * im.width + x) * 4 + 3] > 40) { foot = y + 1; break look; }
  canvas.width = im.width; canvas.height = im.height; canvas.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(im.data), im.width, im.height), 0, im.height - foot);
}
