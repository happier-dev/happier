/**
 * The native faces of Design's stored records, shared by Home and a Project's Design tab (lab `library-all`,
 * `project-linked`): a Work's cover drawn from its stored frames and tokens, a design system's "Aa" specimen and
 * swatch strip from its stored tokens, and a breakpoint's device glyph. A web or desktop host draws a Work's cover frames
 * live through the Studio's frame renderer; a phone draws their layers as token lines.
 *
 * `useDesignCovers` is the one read of the records behind them: one `artifact.get` per record when its card first comes
 * into view (or is saved again), never re-read while the page stays open. Each card subscribes to its own cover, so a
 * cover that lands redraws its card and no other.
 */
import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react';
import {
  Row,
  Stack,
  Text,
  usePluginTheme,
  useSurfaceContext,
} from '@happier-dev/plugin-ui';
import { CollectionRowVisibility } from '@happier-dev/plugin-ui/advanced';
import { usePluginUiDataClientOrNull } from '@happier-dev/plugin-ui/data';
import type { PluginUiHostApi, PluginUiPlatform } from '@happier-dev/plugin-sdk/ui';

import type { DesignTokenModeV1 } from '../../artifacts/designSystemV1.js';
import { collectDesignFrameAssetIds, type DesignWorkV1 } from '../../artifacts/designWorkV1.js';
import {
  readDesignSystemDocument,
  readDesignWorkDocument,
  type DesignArtifactBinary,
} from '../designArtifactReads.js';
import {
  designMarkdownSections,
  type DesignBreakpointDevice,
} from '../systems/designSystemsModel.js';
import {
  designCount,
  designNativeSpecimen,
  designTokenCount,
  designTokenSwatches,
  designWorkCover,
  type DesignCatalogRow,
  type DesignWorkCover,
  type DesignWorkCoverMedia,
} from './designCatalog.js';
import { designExecute } from './designNativeActions.js';
import { DESIGN_FRAME_PAPER, type DesignFontFace } from '../../render/renderDesignFrame.js';
import { DesignFramePreview } from '../designPanelCard.js';
import { say } from '../designText.js';
import { afterDesignCoverPaint, designCoverFrameHeight, designCoverSlices, makeDesignCoverJpeg } from './compileDesignWorkCover.js';

export type DesignSystemFace = Readonly<{
  modes: readonly DesignTokenModeV1[];
  tokenCount: number;
  /** The DESIGN.md's `##` sections; 0 when the system carries no DESIGN.md. */
  markdownSections: number;
}>;
export type DesignCover =
  | Readonly<{ kind: 'work'; cover: DesignWorkCover }>
  | Readonly<{ kind: 'system'; face: DesignSystemFace }>
  /** The record could not be drawn here; its card stays quiet. */
  | Readonly<{ kind: 'none' }>;

/** The covers read while a page is open, each published to the card that shows it. */
export type DesignCovers = ReturnType<typeof createDesignCovers>;

/** Hosts that render markup draw a Work's frames live; a phone draws their token lines. */
function drawsLive(platform: PluginUiPlatform) {
  return platform === 'web' || platform === 'desktop';
}

/** A saved record draws again; an unchanged one is never read twice. */
export function designCoverKey(row: Pick<DesignCatalogRow, 'kind' | 'id' | 'seq' | 'updatedAt'>) {
  return row.seq === undefined
    ? `${row.kind}:${row.id}:updated:${row.updatedAt}`
    : `${row.kind}:${row.id}:seq:${row.seq}`;
}

export function designSystemFace(
  system: Readonly<{
    tokenModes: readonly DesignTokenModeV1[];
    designMarkdown: string;
  }>,
): DesignSystemFace {
  return {
    modes: system.tokenModes,
    tokenCount: designTokenCount(system.tokenModes),
    markdownSections: system.designMarkdown.trim()
      ? designMarkdownSections(system.designMarkdown).length
      : 0,
  };
}

/** "6 tokens · from DESIGN.md": what a system card says under its name. */
export function designSystemMeta(face: DesignSystemFace) {
  return [
    designCount(face.tokenCount, 'token'),
    face.markdownSections ? say('plugins.design.ui.fromDesignMd', 'from DESIGN.md') : null,
  ]
    .filter(Boolean)
    .join(' · ');
}

/** "Design system · 6 tokens · Instrument Sans": the one line under a system's cover. */
export function designSystemLine(face: DesignSystemFace) {
  return [
    say('plugins.design.ui.designSystem', 'Design system'),
    designCount(face.tokenCount, 'token'),
    designNativeSpecimen(face.modes, 'light').face,
  ].filter(Boolean).join(' · ');
}

function matchesCoverVersion(
  row: Pick<DesignCatalogRow, 'seq' | 'updatedAt'>,
  artifact: Readonly<{ seq: number; updatedAt: number }>,
) {
  return row.seq === undefined ? artifact.updatedAt === row.updatedAt : artifact.seq === row.seq;
}

function coverMedia(
  work: DesignWorkV1,
  frames: DesignWorkCover['frames'],
  media: DesignWorkCoverMedia,
): DesignWorkCover['media'] {
  const imageIds = frames.flatMap(({ id }) => collectDesignFrameAssetIds(work.frames[id]!));
  const ids = new Set([...imageIds, ...media.fontFaces.map(face => face.assetId)]);
  if (ids.size === 0) return undefined;
  const urls = new Map<string, string>();
  for (const id of ids) {
    const asset = media.assets.get(id);
    if (!asset) continue;
    const { bytes, mime } = asset;
    const data = bytes.buffer instanceof ArrayBuffer ? bytes as Uint8Array<ArrayBuffer> : new Uint8Array(bytes);
    urls.set(id, URL.createObjectURL(new Blob([data], { type: mime })));
  }
  const fonts: DesignFontFace[] = media.fontFaces.flatMap(({ assetId, ...face }) => {
    const url = urls.get(assetId);
    return url ? [{ ...face, url }] : [];
  });
  // Only painted media has a browser address. The transfer and decoded package can be collected here.
  return {
    resolveAsset: id => urls.get(id) ?? null,
    fonts,
    release() {
      for (const url of urls.values()) URL.revokeObjectURL(url);
      urls.clear();
    },
  };
}

async function readCover(
  execute: ReturnType<typeof designExecute>,
  row: DesignCatalogRow,
  live: boolean,
  binary: DesignArtifactBinary | undefined,
  signal: AbortSignal,
  scheduleBackfill: ((draw: () => Promise<void>) => void) | undefined,
): Promise<DesignCover | undefined> {
  if (live && row.kind === 'work' && row.bodyVersion !== undefined && binary?.readDesignCover) {
    try {
      const picture = await binary.readDesignCover({ artifactId: row.id, bodyVersion: row.bodyVersion }, { signal });
      if (picture) {
        const image = document.createElement('img');
        image.src = `data:image/jpeg;base64,${picture.jpeg}`;
        await image.decode();
        signal.throwIfAborted();
        return { kind: 'work', cover: { frames: picture.aspects.map((aspect, index) => ({ id: String(index), aspect, blocks: [] })),
          modes: [], frameCount: picture.frameCount, picture } };
      }
    } catch { if (signal.aborted) return undefined; }
  }
  let answered = false;
  const read: typeof execute = async (...call) => {
    const answer = await execute(...call);
    answered = true;
    return answer;
  };
  const carrier: DesignArtifactBinary | undefined = binary && {
    releaseRead: address => binary.releaseRead(address),
    async read(...call) {
      answered = false;
      const bytes = await binary.read(...call);
      answered = true;
      return bytes;
    },
  };
  try {
    if (row.kind === 'work') {
      const { artifact, work, media } = await readDesignWorkDocument(
        read,
        carrier,
        row.id,
        { includeAssets: live },
        { signal },
      );
      if (!matchesCoverVersion(row, artifact)) return undefined;
      const cover = designWorkCover(work);
      const save = binary?.saveDesignCover;
      if (scheduleBackfill && live && save && row.writable && artifact.access && artifact.access !== 'view') {
        scheduleBackfill(async () => {
          const picture = await makeDesignCoverJpeg(document, cover, media, signal);
          if (picture && !signal.aborted) await save({ ...picture, artifactId: row.id, bodyVersion: artifact.revision.bodyVersion,
            frameCount: cover.frameCount }, { signal });
        });
      }
      const paint = media && coverMedia(work, cover.frames, media);
      return { kind: 'work', cover: paint ? { ...cover, media: paint } : cover };
    }
    const system = await readDesignSystemDocument(
      read,
      carrier,
      row.id,
      {},
      { signal },
    );
    if (!matchesCoverVersion(row, system)) return undefined;
    return { kind: 'system', face: designSystemFace(system.system) };
  } catch {
    // A record that was read but cannot be drawn here stays quiet; one that could not be read may be, the next time.
    return answered ? { kind: 'none' } : undefined;
  }
}

/**
 * Ask for the cover's stored document when its card comes into view. The Collection owns that decision (the clipped
 * web viewport, or the page's tracked viewport on a phone). This fills the card's nearest positioned box and draws
 * nothing.
 */
export function DesignCoverInView(props: Readonly<{ row: DesignCatalogRow; covers: DesignCovers }>) {
  return (
    <CollectionRowVisibility>
      <CoverDemand {...props} />
    </CollectionRowVisibility>
  );
}

/** Mounted only while its card is in view. */
function CoverDemand(props: Readonly<{ row: DesignCatalogRow; covers: DesignCovers }>) {
  const { row, covers } = props;
  useEffect(() => { covers.request(row); }, [covers, row]);
  return null;
}

type PhoneWorkCover = Readonly<{
  tiles: DesignWorkCover;
  media: Awaited<ReturnType<typeof readDesignWorkDocument>>['media'];
}>;
type PhoneWorkRow = Pick<DesignCatalogRow, 'id' | 'seq' | 'updatedAt'>;

function createDesignCovers(execute: ReturnType<typeof designExecute>, live: boolean, binary: DesignArtifactBinary | undefined,
  backfill: boolean) {
  const read = new Map<string, DesignCover>();
  const inFlight = new Map<string, AbortController>();
  const phoneWork = new Map<string, {
    controller: AbortController;
    ready: Promise<PhoneWorkCover | null>;
  }>();
  const listeners = new Map<string, Set<() => void>>();

  const publish = (key: string, cover: DesignCover) => {
    if (read.has(key)) return;
    read.set(key, cover);
    for (const changed of listeners.get(key) ?? []) changed();
  };

  return {
    async readPhonePicture(row: PhoneWorkRow & { bodyVersion?: number }, signal: AbortSignal) {
      if (row.bodyVersion === undefined || !binary?.readDesignCover) return null;
      try {
        const picture = await binary.readDesignCover({ artifactId: row.id, bodyVersion: row.bodyVersion }, { signal });
        if (!picture || signal.aborted) return null;
        publish(designCoverKey({ ...row, kind: 'work' }), { kind: 'work', cover: { frames: [], modes: [], frameCount: picture.frameCount } });
        return picture;
      } catch {
        return null;
      }
    },
    preparePhoneWork(row: PhoneWorkRow) {
      const key = designCoverKey({ ...row, kind: 'work' });
      const existing = phoneWork.get(key);
      if (existing) return existing.ready;
      const controller = new AbortController();
      const ready = readDesignWorkDocument(execute, binary, row.id, { includeAssets: true }, { signal: controller.signal })
        .then(({ artifact, work, media }) => {
          if (controller.signal.aborted) return null;
          if (!matchesCoverVersion(row, artifact)) return null;
          const tiles = designWorkCover(work);
          publish(key, { kind: 'work', cover: tiles });
          return { tiles, media };
        })
        .catch(() => null)
        .then(cover => {
          // The tiles stay; packaged images and fonts are held only while a card draws them.
          if (phoneWork.get(key)?.controller === controller) phoneWork.delete(key);
          return cover;
        });
      phoneWork.set(key, { controller, ready });
      return ready;
    },
    get: (coverKey: string) => read.get(coverKey),
    subscribe(coverKey: string, changed: () => void) {
      const own = listeners.get(coverKey) ?? new Set();
      listeners.set(coverKey, own.add(changed));
      return () => {
        own.delete(changed);
        if (!own.size && listeners.get(coverKey) === own) listeners.delete(coverKey);
      };
    },
    request(row: DesignCatalogRow) {
      if (!live && row.hasBinaryBody) return;
      const key = designCoverKey(row);
      if (read.has(key) || inFlight.has(key) || phoneWork.has(key)) return;
      const controller = new AbortController();
      inFlight.set(key, controller);
      let scheduled = false;
      const complete = () => {
        if (inFlight.get(key) === controller) inFlight.delete(key);
      };
      const scheduleBackfill = backfill ? (draw: () => Promise<void>) => {
        scheduled = true;
        afterDesignCoverPaint(document, controller.signal, () => {
          void draw().catch(() => undefined).finally(complete);
        });
      } : undefined;
      void readCover(execute, row, live, live ? binary : undefined, controller.signal, scheduleBackfill).then(cover => {
        if (controller.signal.aborted) {
          if (cover?.kind === 'work') cover.cover.media?.release();
          return;
        }
        if (!scheduled) complete();
        if (cover) publish(key, cover);
      });
    },
    /** Retire reads and covers of records the catalog no longer lists at this version. */
    keep(listed: ReadonlySet<string>) {
      for (const [key, cover] of read) {
        if (listed.has(key)) continue;
        if (cover.kind === 'work') cover.cover.media?.release();
        read.delete(key);
      }
      for (const [key, controller] of inFlight) {
        if (listed.has(key)) continue;
        inFlight.delete(key);
        controller.abort();
      }
      for (const [key, { controller }] of phoneWork) {
        if (listed.has(key)) continue;
        phoneWork.delete(key);
        controller.abort();
      }
    },
  };
}

/** The covers of the listed records, read once each as their cards come into view; superseded in-flight reads abort. */
export function useDesignCovers(hostApi: PluginUiHostApi, rows: readonly DesignCatalogRow[], backfill = false): DesignCovers {
  const live = drawsLive(useSurfaceContext().platform);
  const binary = usePluginUiDataClientOrNull()?.artifactBinary;
  const covers = useMemo(() => createDesignCovers(designExecute(hostApi), live, binary, backfill),
    [hostApi, live, binary, backfill]);
  useEffect(() => { covers.keep(new Set(rows.map(designCoverKey))); }, [covers, rows]);
  useEffect(() => () => covers.keep(new Set()), [covers]);
  return covers;
}

/** One record's cover, once it is read: only the card that calls this redraws when it lands. */
export function useDesignCover(covers: DesignCovers, row: DesignCatalogRow): DesignCover | undefined {
  const coverKey = designCoverKey(row);
  const subscribe = useCallback((changed: () => void) => covers.subscribe(coverKey, changed), [coverKey, covers]);
  const get = () => covers.get(coverKey);
  return useSyncExternalStore(subscribe, get, get);
}

const SWATCH = { cover: 20, mini: 12 } as const;

function Swatches(
  props: Readonly<{
    colours: readonly string[];
    size: number;
    border: string;
    testID: string;
  }>,
) {
  return (
    <Row gap="xsmall" wrap testID={props.testID}>
      {props.colours.map((colour, index) => (
        <Stack
          key={colour}
          testID={`${props.testID}.${index}`}
          style={{
            width: props.size,
            height: props.size,
            borderRadius: props.size / 2,
            backgroundColor: colour,
            borderWidth: 1,
            borderColor: props.border,
          }}
        />
      ))}
    </Row>
  );
}

/**
 * A design system's specimen from its stored tokens (lab "Aa" cover): its surface in the reader's appearance, every
 * colour token as a swatch. `cover` fills a Home card's preview band; `mini` is
 * the picture of the Project tab's row.
 */
export function DesignSystemSpecimen(
  props: Readonly<{
    face: DesignSystemFace;
    layout: 'cover' | 'mini';
    testID: string;
  }>,
) {
  const theme = usePluginTheme();
  const { colorScheme } = useSurfaceContext();
  const specimen = designNativeSpecimen(props.face.modes, colorScheme);
  const swatches = designTokenSwatches(props.face.modes, colorScheme);
  // Happier's own text draws the "Aa"; it reads only on a surface of the reader's appearance, so a system whose surface
  // is the other way round shows its swatches on Happier's surface instead.
  const surface =
    specimen.light === (colorScheme === 'light')
      ? specimen.bg
      : theme.colors.surface;
  if (props.layout === 'mini') {
    return (
      <Stack
        align="center"
        justify="center"
        testID={props.testID}
        style={{
          width: 94,
          height: 62,
          rowGap: 6,
          borderRadius: 10,
          borderWidth: 1,
          borderColor: theme.colors.border,
          backgroundColor: surface,
        }}
      >
        <Text variant="title" value="Aa" />
        <Swatches
          colours={swatches.slice(0, 4)}
          size={SWATCH.mini}
          border={specimen.line}
          testID={`${props.testID}.swatch`}
        />
      </Stack>
    );
  }
  return (
    <Stack
      justify="center"
      gap="large"
      testID={props.testID}
      style={{ flex: 1, padding: 24, paddingTop: 32, backgroundColor: surface }}
    >
      <Text variant="display" value="Aa" />
      <Swatches
        colours={swatches}
        size={SWATCH.cover}
        border={specimen.line}
        testID={`${props.testID}.swatch`}
      />
    </Stack>
  );
}

const BLOCK_HEIGHT = { heading: 5, text: 3, action: 7, media: 16 } as const;

/**
 * One cover frame drawn live by the Studio's frame renderer. It is a picture of the design: `inert` lets a press reach
 * the card under it (the frame's shadow root resets `pointer-events`) and keeps the design's own controls out of focus.
 */
function LiveCoverFrame(
  props: Readonly<{ work: DesignWorkV1; frameId: string; media: DesignWorkCover['media'] }>,
) {
  const { media } = props;
  return (
    <div inert style={{ height: '100%' }}>
      <DesignFramePreview
        work={props.work}
        frameId={props.frameId}
        modeId={null}
        height="100%"
        resolveAsset={media?.resolveAsset}
        fonts={media?.fonts}
      />
    </div>
  );
}

/**
 * A Work's cover: its first frames side by side at their viewports' proportions, one height, centred on the canvas,
 * each painted with the Work's own tokens and its layers drawn as lines, or drawn live on a web or desktop host. `aspect`
 * is the cover box's width ÷ height.
 */
export function DesignWorkCoverView(
  props: Readonly<{
    cover: DesignWorkCover;
    aspect: number;
    size: 'cover' | 'mini';
    testID: string;
  }>,
) {
  const theme = usePluginTheme();
  const { colorScheme, platform } = useSurfaceContext();
  const paint = designNativeSpecimen(props.cover.modes, colorScheme);
  const mini = props.size === 'mini';
  const work = drawsLive(platform) ? props.cover.work : undefined;
  const frames = props.cover.frames;
  // Every frame shares one height, as tall as the box allows (78%) unless the row of frames must narrow to fit (86%).
  const total = frames.reduce((sum, frame) => sum + frame.aspect, 0) || 1;
  const scale = 100 * designCoverFrameHeight(props.aspect, total, mini);
  const unit = mini ? 0.35 : 1;
  const picture = drawsLive(platform) ? props.cover.picture : undefined;
  const slices = picture ? designCoverSlices(picture) : undefined;
  return (
    <Row
      align="center"
      justify="center"
      gap={mini ? 'none' : 'small'}
      testID={props.testID}
      style={{
        flex: 1,
        backgroundColor: theme.colors.control,
        ...(mini ? { columnGap: 2 } : {}),
      }}
    >
      {frames.map((frame, index) => {
        const slice = slices?.[index];
        return (
          <Stack
            key={frame.id}
            testID={`${props.testID}.frame`}
            gap={mini ? 'none' : 'xsmall'}
            style={{
              width: `${scale * frame.aspect}%`,
              aspectRatio: frame.aspect,
              overflow: 'hidden',
              backgroundColor: work || slice ? DESIGN_FRAME_PAPER : paint.bg,
              borderRadius: mini ? 2 : 4,
              borderWidth: 1,
              borderColor: theme.colors.border,
              ...(work || slice ? {} : { padding: mini ? 2 : 8, rowGap: mini ? 1 : 4 }),
            }}
          >
            {slice && picture ? (
              <div style={{ position: 'relative', height: '100%', overflow: 'hidden' }}>
                <img alt="" aria-hidden src={`data:image/jpeg;base64,${picture.jpeg}`} style={{
                  position: 'absolute', maxWidth: 'none', height: '100%', width: `${100 * slice.total / slice.aspect}%`,
                  left: `${-100 * slice.offset / slice.aspect}%`, pointerEvents: 'none',
                }} />
              </div>
            ) : work ? (
              <LiveCoverFrame work={work} frameId={frame.id} media={props.cover.media} />
            ) : frame.blocks.map((block, index) => (
              <Stack
                key={index}
                style={{
                  width: `${Math.round(block.span * 100)}%`,
                  height: Math.max(
                    1,
                    Math.round(BLOCK_HEIGHT[block.kind] * unit),
                  ),
                  borderRadius: block.kind === 'action' ? 999 : 1,
                  backgroundColor:
                    block.kind === 'heading'
                      ? paint.ink
                      : block.kind === 'text'
                        ? paint.ink3
                        : block.kind === 'action'
                          ? paint.acc
                          : paint.line,
                }}
              />
            ))}
          </Stack>
        );
      })}
    </Row>
  );
}

/** A breakpoint's device, drawn at its width class's proportions (Desktop, Tablet, Phone) in the quiet glyph ink. */
export function DesignDeviceGlyph(
  { device, testID }: Readonly<{ device: DesignBreakpointDevice; testID?: string }>,
) {
  const theme = usePluginTheme();
  const box =
    device === 'desktop'
      ? { width: 18, height: 12 }
      : device === 'tablet'
        ? { width: 13, height: 16 }
        : { width: 10, height: 16 };
  return (
    <Stack
      gap="none"
      align="center"
      justify="center"
      style={{ width: 20, height: 20 }}
      testID={testID && `${testID}.${device}`}
    >
      <Stack
        style={{
          ...box,
          borderRadius: device === 'desktop' ? 2 : 3,
          borderWidth: 1.5,
          borderColor: theme.colors.secondaryText,
        }}
      />
      {device === 'desktop' ? (
        <Stack
          style={{
            width: 8,
            height: 1.5,
            marginTop: 1,
            backgroundColor: theme.colors.secondaryText,
          }}
        />
      ) : null}
    </Stack>
  );
}
