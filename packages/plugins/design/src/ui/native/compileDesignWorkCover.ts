import type { ArtifactCoverFrame } from '@happier-dev/plugin-ui/advanced';

import { decodeDesignWorkContent } from '../../artifacts/decodeDesignWorkContent.js';
import { compileDesignRenderSvg } from '../../render/compileDesignRenderDocument.js';
import { DESIGN_FRAME_PAPER } from '../../render/renderDesignFrame.js';
import { resolveDesignRenderScene } from '../../render/resolveDesignRenderScene.js';
import { designWorkCover, type DesignWorkCover, type DesignWorkCoverMedia } from './designCatalog.js';

export function compilePhoneDesignCover(
  cover: DesignWorkCover,
  theme: 'light' | 'dark' | null,
  media: DesignWorkCoverMedia | undefined,
): readonly ArtifactCoverFrame[] {
  const { work, frames } = cover;
  if (!work) return [];
  const modeId = theme === null ? undefined : work.themeModes.find(mode => mode.kind === theme)?.id;
  return frames.flatMap(({ id }) => {
    const frame = work.frames[id];
    if (!frame) return [];
    const scene = resolveDesignRenderScene(work, { frameId: id, frameRevision: frame.frameRevision, modeId });
    if (!scene.ok) return [];
    return [{ ...scene.viewport, svg: compileDesignRenderSvg({ ...scene, tokens: scene.tokens ?? {}, ...media }) }];
  });
}

/** Schedule private JPEG capture after the frame presenting the saved Work. */
export function afterDesignCoverPaint(document: Document, signal: AbortSignal, draw: () => void) {
  const view = document.defaultView;
  if (!view || signal.aborted) return;
  let frame = view.requestAnimationFrame(() => { frame = view.requestAnimationFrame(painted); });
  const cancel = () => view.cancelAnimationFrame(frame);
  function painted() {
    signal.removeEventListener('abort', cancel);
    if (!signal.aborted) draw();
  }
  signal.addEventListener('abort', cancel, { once: true });
}

export function designCoverFrameHeight(aspect: number, total: number, mini: boolean): number {
  return Math.min(0.78 / aspect, (mini ? 0.92 : 0.86) / total);
}

const DESIGN_COVER_WIDTH = 546;
const DESIGN_COVER_HEIGHT = 444;

type CoverStrip = Readonly<{ jpeg: string; aspects: readonly number[] }>;

export function designCoverSlices({ aspects }: CoverStrip) {
  const total = aspects.reduce((sum, aspect) => sum + aspect, 0);
  let offset = 0;
  return aspects.map(aspect => {
    const slice = { aspect, offset, total };
    offset += aspect;
    return slice;
  });
}

/** The native compositor opens each frame as an SVG, just as it opens a frame made from a package. */
export function compileDesignCoverPicture(picture: CoverStrip): readonly ArtifactCoverFrame[] {
  return designCoverSlices(picture).map(({ aspect, offset, total }) => {
    const height = Math.ceil(DESIGN_COVER_WIDTH * designCoverFrameHeight(DESIGN_COVER_WIDTH / DESIGN_COVER_HEIGHT, total, false));
    const width = aspect * height;
    return {
      width, height,
      svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${offset} 0 ${aspect} 1" width="${width}" height="${height}"><image href="data:image/jpeg;base64,${picture.jpeg}" width="${total}" height="1" preserveAspectRatio="none"/></svg>`,
    };
  });
}

export async function makeDesignCoverJpeg(
  document: Document,
  cover: DesignWorkCover,
  media: DesignWorkCoverMedia | undefined,
  signal: AbortSignal,
): Promise<{ jpeg: string; aspects: number[] } | null> {
  const frames = compilePhoneDesignCover(cover, null, media);
  if (!frames.length) return null;
  const aspects = frames.map(({ width, height }) => width / height);
  const total = aspects.reduce((sum, aspect) => sum + aspect, 0);
  const height = DESIGN_COVER_WIDTH * designCoverFrameHeight(DESIGN_COVER_WIDTH / DESIGN_COVER_HEIGHT, total, false);
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(height * total);
  canvas.height = Math.ceil(height);
  const drawing = canvas.getContext('2d', { alpha: false });
  if (!drawing) return null;
  drawing.fillStyle = DESIGN_FRAME_PAPER;
  drawing.fillRect(0, 0, canvas.width, canvas.height);
  let offset = 0;
  for (const [index, frame] of frames.entries()) {
    const image = document.createElement('img');
    image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(frame.svg)}`;
    await image.decode();
    signal.throwIfAborted();
    const aspect = aspects[index]!;
    drawing.drawImage(image, (offset / total) * canvas.width, 0, (aspect / total) * canvas.width, canvas.height);
    offset += aspect;
  }
  const prefix = 'data:image/jpeg;base64,';
  const picture = canvas.toDataURL('image/jpeg', 0.8);
  return picture.startsWith(prefix) ? { jpeg: picture.slice(prefix.length), aspects } : null;
}

export function compileSavedDesignCover(
  artifact: Parameters<typeof decodeDesignWorkContent>[0],
  bytes: Uint8Array | undefined,
  theme: 'light' | 'dark',
): readonly ArtifactCoverFrame[] {
  const { work, media } = decodeDesignWorkContent(artifact, bytes, { includeAssets: true });
  return compilePhoneDesignCover(designWorkCover(work), theme, media);
}
