/**
 * The native faces of Design's stored records, shared by Home and a Project's Design tab (lab `library-all`,
 * `project-linked`): a Work's cover drawn from its stored frames and tokens, a design system's "Aa" specimen and
 * swatch strip from its stored tokens, and a breakpoint's device glyph. A web or desktop host draws a Work's cover frames
 * live through the Studio's frame renderer; a phone draws their layers as token lines.
 *
 * `useDesignCovers` is the one read of the records behind them: one `artifact.get` per record when its card first comes
 * into view (or is saved again), settled into one state change per batch, never re-read while the page stays open.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Row,
  Stack,
  Text,
  usePluginTheme,
  useSurfaceContext,
} from '@happier-dev/plugin-ui';
import { CollectionRowVisibility } from '@happier-dev/plugin-ui/advanced';
import type { PluginUiHostApi, PluginUiPlatform } from '@happier-dev/plugin-sdk/ui';

import type { DesignTokenModeV1 } from '../../artifacts/designSystemV1.js';
import type { DesignWorkV1 } from '../../artifacts/designWorkV1.js';
import {
  readDesignSystemDocument,
  readDesignWorkDocument,
} from '../designArtifactReads.js';
import {
  breakpointLabel,
  designMarkdownSections,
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
import { DESIGN_FRAME_PAPER } from '../../render/renderDesignFrame.js';
import { DesignFramePreview, designImageResolver } from '../designPanelCard.js';

export type DesignSystemFace = Readonly<{
  modes: readonly DesignTokenModeV1[];
  tokenCount: number;
  /** The DESIGN.md's `##` sections; 0 when the system carries no DESIGN.md. */
  markdownSections: number;
}>;
export type DesignCover =
  | Readonly<{ kind: 'work'; cover: DesignWorkCover }>
  | Readonly<{ kind: 'system'; face: DesignSystemFace }>
  /** The record could not be drawn here (a packaged Work's bytes travel only to the Studio): its card stays quiet. */
  | Readonly<{ kind: 'none' }>;

const NO_COVERS: ReadonlyMap<string, DesignCover> = new Map();
const NO_DEMAND: ReadonlySet<string> = new Set();

/** Hosts that render markup draw a Work's frames live; a phone draws their token lines. */
function drawsLive(platform: PluginUiPlatform) {
  return platform === 'web' || platform === 'desktop';
}

/** A saved record draws again; an unchanged one is never read twice. */
export function designCoverKey(row: DesignCatalogRow) {
  return `${row.kind}:${row.id}:${row.updatedAt}`;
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
    face.markdownSections ? 'from DESIGN.md' : null,
  ]
    .filter(Boolean)
    .join(' · ');
}

async function readCover(
  execute: ReturnType<typeof designExecute>,
  row: DesignCatalogRow,
  live: boolean,
  signal: AbortSignal,
): Promise<DesignCover> {
  try {
    if (row.kind === 'work') {
      // A live cover draws the frames' pictures and faces from the package this read already carries.
      const { work, media } = await readDesignWorkDocument(
        execute,
        undefined,
        row.id,
        { includeAssets: live },
        { signal },
      );
      return { kind: 'work', cover: designWorkCover(work, live ? media : undefined) };
    }
    const { system } = await readDesignSystemDocument(
      execute,
      undefined,
      row.id,
      {},
      { signal },
    );
    return { kind: 'system', face: designSystemFace(system) };
  } catch {
    return { kind: 'none' };
  }
}

/**
 * A record whose cover is not read yet asks for it here, once its card comes into view: the read carries the Work's whole
 * package, so a long page reads only the cards a person reaches. Whether the card is in view is the Collection's own
 * row-visibility decision (the clipped web viewport, or the page's tracked viewport on a phone); this fills its card's
 * nearest positioned box and draws nothing.
 */
export function DesignCoverInView(props: Readonly<{ coverKey: string; onInView(coverKey: string): void }>) {
  return (
    <CollectionRowVisibility>
      <CoverDemand coverKey={props.coverKey} onInView={props.onInView} />
    </CollectionRowVisibility>
  );
}

/** Mounted only while its card is in view. */
function CoverDemand(props: Readonly<{ coverKey: string; onInView(coverKey: string): void }>) {
  const { coverKey, onInView } = props;
  useEffect(() => { onInView(coverKey); }, [coverKey, onInView]);
  return null;
}

/** The covers of the listed records, read once each as their cards come into view; superseded in-flight reads abort. */
export function useDesignCovers(
  hostApi: PluginUiHostApi,
  rows: readonly DesignCatalogRow[],
): Readonly<{ covers: ReadonlyMap<string, DesignCover>; onInView(coverKey: string): void }> {
  const [covers, setCovers] = useState(NO_COVERS);
  // Only demand not yet dispatched: the request and in-flight bookkeeping below remember what was read.
  const [demand, setDemand] = useState<ReadonlySet<string>>(NO_DEMAND);
  const onInView = useCallback((coverKey: string) => {
    setDemand((current) => (current.has(coverKey) ? current : new Set(current).add(coverKey)));
  }, []);
  const live = drawsLive(useSurfaceContext().platform);
  const requested = useRef(new Set<string>());
  const inFlight = useRef(new Map<string, AbortController>());
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      for (const controller of inFlight.current.values()) controller.abort();
      inFlight.current.clear();
      requested.current.clear();
    };
  }, []);
  const listed = useMemo(() => new Map(rows.map((row) => [designCoverKey(row), row] as const)), [rows]);
  useEffect(() => {
    // A record that leaves the list (a search, a scope) stops its read; it is read again only once it comes into view again.
    for (const [key, controller] of inFlight.current) {
      if (!listed.has(key)) {
        controller.abort();
        inFlight.current.delete(key);
        requested.current.delete(key);
      }
    }
    if (!demand.size) return;
    const taken = demand;
    setDemand((current) => {
      const next = new Set(current);
      for (const key of taken) next.delete(key);
      return next.size ? next : NO_DEMAND;
    });
    const wanted = [...taken].filter((key) => listed.has(key) && !requested.current.has(key));
    if (!wanted.length) return;
    const batch = wanted.map((key) => {
      const row = listed.get(key)!;
      const controller = new AbortController();
      requested.current.add(key);
      inFlight.current.set(key, controller);
      return { row, key, controller };
    });
    const execute = designExecute(hostApi);
    void Promise.all(
      batch.map(async ({ row, key, controller }) => {
        const cover = await readCover(execute, row, live, controller.signal);
        if (inFlight.current.get(key) === controller) inFlight.current.delete(key);
        return controller.signal.aborted ? null : ([key, cover] as const);
      }),
    ).then((read) => {
      if (!mounted.current) return;
      const settled = read.filter((entry): entry is readonly [string, DesignCover] => entry !== null);
      if (!settled.length) return;
      setCovers((current) => {
        const next = new Map(current);
        for (const [key, cover] of settled) next.set(key, cover);
        return next;
      });
    });
  }, [demand, hostApi, listed, live]);
  return { covers, onInView };
}

const SWATCH = { cover: 20, band: 18 } as const;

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

/** The system's primary action at specimen size: its accent, with its on-accent ink as the label's line. */
function SpecimenAction(props: Readonly<{ fill: string; ink: string }>) {
  return (
    <Stack
      align="center"
      justify="center"
      style={{
        width: 72,
        height: 24,
        borderRadius: 999,
        backgroundColor: props.fill,
      }}
    >
      <Stack
        style={{
          width: 36,
          height: 4,
          borderRadius: 2,
          backgroundColor: props.ink,
        }}
      />
    </Stack>
  );
}

/**
 * A design system's specimen from its stored tokens (lab "Aa" cover): its surface in the reader's appearance, every
 * colour token as a swatch, its type face and its primary action. `cover` fills a Home card's preview band; `band` is
 * the Project tab's one-line specimen.
 */
export function DesignSystemSpecimen(
  props: Readonly<{
    face: DesignSystemFace;
    layout: 'cover' | 'band';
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
  const face = specimen.face ? (
    <Text
      variant="meta"
      tone="secondary"
      numberOfLines={1}
      value={specimen.face}
      testID={`${props.testID}.face`}
    />
  ) : null;
  if (props.layout === 'band') {
    return (
      <Row
        gap="medium"
        align="center"
        wrap
        testID={props.testID}
        style={{
          padding: 12,
          borderRadius: 10,
          borderWidth: 1,
          borderColor: theme.colors.border,
          backgroundColor: surface,
        }}
      >
        <Text variant="title" value="Aa" />
        {face ? (
          <Stack style={{ minWidth: 80, flexShrink: 1 }}>{face}</Stack>
        ) : null}
        <Stack grow>
          <Swatches
            colours={swatches}
            size={SWATCH.band}
            border={specimen.line}
            testID={`${props.testID}.swatch`}
          />
        </Stack>
        <SpecimenAction fill={specimen.acc} ink={specimen.accInk} />
      </Row>
    );
  }
  return (
    <Stack
      justify="space-between"
      testID={props.testID}
      style={{ flex: 1, padding: 16, backgroundColor: surface }}
    >
      <Swatches
        colours={swatches}
        size={SWATCH.cover}
        border={specimen.line}
        testID={`${props.testID}.swatch`}
      />
      <Row align="flex-end" justify="space-between" gap="small">
        <Stack gap="small" style={{ flexShrink: 1 }}>
          <SpecimenAction fill={specimen.acc} ink={specimen.accInk} />
          {face}
        </Stack>
        <Text variant="display" value="Aa" />
      </Row>
    </Stack>
  );
}

const BLOCK_HEIGHT = { heading: 5, text: 3, action: 7, media: 16 } as const;

/**
 * One cover frame drawn live by the Studio's frame renderer. It is a picture of the design: `inert` lets a press reach
 * the card under it (the frame's shadow root resets `pointer-events`) and keeps the design's own controls out of focus.
 */
function LiveCoverFrame(
  props: Readonly<{ work: DesignWorkV1; frameId: string; media: DesignWorkCoverMedia | undefined }>,
) {
  const { media } = props;
  const resolveAsset = useMemo(() => designImageResolver(() => media?.assets), [media]);
  return (
    <div inert style={{ height: '100%' }}>
      <DesignFramePreview
        work={props.work}
        frameId={props.frameId}
        modeId={null}
        height="100%"
        resolveAsset={resolveAsset}
        {...(media ? { fonts: media.fontFaces } : {})}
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
  const scale = Math.min((0.78 * 100) / props.aspect, (mini ? 92 : 86) / total);
  const unit = mini ? 0.35 : 1;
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
      {frames.map((frame) => (
        <Stack
          key={frame.id}
          testID={`${props.testID}.frame`}
          gap={mini ? 'none' : 'xsmall'}
          style={{
            width: `${scale * frame.aspect}%`,
            aspectRatio: frame.aspect,
            overflow: 'hidden',
            backgroundColor: work ? DESIGN_FRAME_PAPER : paint.bg,
            borderRadius: mini ? 2 : 4,
            borderWidth: 1,
            borderColor: theme.colors.border,
            ...(work ? {} : { padding: mini ? 2 : 8, rowGap: mini ? 1 : 4 }),
          }}
        >
          {work ? (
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
      ))}
    </Row>
  );
}

/** A breakpoint's device, drawn at its width class's proportions (Desktop, Tablet, Phone) in the quiet glyph ink. */
export function DesignDeviceGlyph(
  props: Readonly<{ width: number; testID?: string }>,
) {
  const theme = usePluginTheme();
  const device = breakpointLabel(props.width);
  const box =
    device === 'Desktop'
      ? { width: 18, height: 12 }
      : device === 'Tablet'
        ? { width: 13, height: 16 }
        : { width: 10, height: 16 };
  return (
    <Stack
      align="center"
      justify="center"
      style={{ width: 20, height: 20 }}
      {...(props.testID
        ? { testID: `${props.testID}.${device.toLowerCase()}` }
        : {})}
    >
      <Stack
        style={{
          ...box,
          borderRadius: device === 'Desktop' ? 2 : 3,
          borderWidth: 1.5,
          borderColor: theme.colors.secondaryText,
        }}
      />
      {device === 'Desktop' ? (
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
