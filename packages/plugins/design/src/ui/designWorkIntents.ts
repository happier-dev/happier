import { computeCanonicalDomainSeparatedDigest, isRecord, type JsonValue } from '@happier-dev/plugin-sdk';
import { SESSION_INPUT_HANDOFF_ACTION_ID_V1 } from '@happier-dev/plugin-sdk/actions';
import type { SessionInputHandoffInputV1 } from '@happier-dev/plugin-sdk/sessions';
import { parseWorkflowLiteralEngineSelectionV1 } from '@happier-dev/plugin-sdk/automations';
import { pluginJsonValuesEqual } from '@happier-dev/plugin-sdk/protocol';
import type { SelectActionInputResult } from '@happier-dev/plugin-sdk/ui';
import { ArtifactRevisionV1Schema } from '@happier-dev/plugin-sdk/resources';

import { DESIGN_FRAME_PRESETS, isDesignFramePreset } from '../artifacts/designFramePresets.js';
import type { DesignLintResultV1 } from '../artifacts/designLint.js';
import type { DesignFrameV1, DesignWorkV1 } from '../artifacts/designWorkV1.js';
import type { DesignParameterMedia } from '../artifacts/designParameters.js';
import { withMountedDesignFrame } from '../render/mountedDesignRender.js';
import type { DesignRenderInput } from '../render/renderDesignFrame.js';
import { designViewportSize } from './editor/designWorkProjection.js';
import { DESIGN_ACTION_IDS, designActionName } from '../actions/designActionIds.js';
import { DESIGN_MIX_ATTACHMENT_ID } from '../actions/designAttachmentIds.js';
import type { DesignRepoSaveBasis } from '../actions/designRepoContracts.js';
import type { DesignExplorationMode } from '../workflows/designPanelResults.js';
import type { DesignSocialDraft } from './designStudioRoutes.js';
import { say } from './designText.js';
import type { DesignMarkupStroke } from './editor/designEditorParts.js';

export const DESIGN_WORK_CONTEXT_KIND = 'design-work';

/**
 * Add Dark mode: one `dark` mode whose tokens start from the light (or first) mode's values, so every colour token has
 * a Dark value to edit. `null` when the Work already has a Dark mode.
 */
export function designThemeModesWithDark(
  work: Pick<DesignWorkV1, 'themeModes'>,
): DesignWorkV1['themeModes'] | null {
  const modes = work.themeModes;
  if (modes.some((mode) => mode.kind === 'dark')) return null;
  const base = modes.find((mode) => mode.kind === 'light') ?? modes[0];
  let id = 'dark';
  for (let suffix = 2; modes.some((mode) => mode.id === id); suffix++)
    id = `dark-${suffix}`;
  return [
    ...modes,
    { id, name: 'Dark', kind: 'dark', tokens: { ...base?.tokens } },
  ];
}

/** A Work size row for the Work menu's Formats: the social presets, then the Work's own sizes. */
export type DesignFormatRow = Readonly<{
  id: string; name: string; width: number; height: number;
  /** Where a preset goes ("Feed post"); a size of the Work's own has none. */
  use?: string;
  on: boolean;
  /** On, and a frame is drawn in it (or it is the last size): it stays. */
  kept: boolean;
  /** One of the Work's own sizes rather than a preset: it can be renamed, resized and deleted. */
  custom: boolean;
}>;

/** One `viewports/update` change, decided against the Work as the write queue holds it. */
export type DesignViewportsChange = (work: Pick<DesignWorkV1, 'viewports' | 'frames'>) => DesignWorkV1['viewports'] | null;

/** A size the person typed: a name and whole-pixel width and height. `null` when any part is missing. */
export type DesignViewportSize = Readonly<{ name: string; width: number; height: number }>;
function validSize({ name, width, height }: DesignViewportSize) {
  const trimmed = name.trim();
  return trimmed && Number.isSafeInteger(width) && width > 0 && Number.isSafeInteger(height) && height > 0
    ? { name: trimmed, width, height } : null;
}

/** Add a custom size (`viewports/update`); `null` for an incomplete size. */
export function designAddedViewport(size: DesignViewportSize): DesignViewportsChange {
  return (work) => {
    const valid = validSize(size);
    if (!valid) return null;
    // A size that came with one frame becomes a size for all.
    const own = work.viewports.find((viewport) => viewport.frameOnly && viewport.width === valid.width && viewport.height === valid.height);
    if (own) return work.viewports.map((viewport) => viewport === own ? { ...designViewportSize(own), ...(isDesignFramePreset(own.id) ? {} : valid) } : viewport);
    let id = `vp-${valid.width}x${valid.height}`;
    for (let n = 2; work.viewports.some((viewport) => viewport.id === id); n++) id = `vp-${valid.width}x${valid.height}-${n}`;
    return [...work.viewports, { id, ...valid }];
  };
}

/** Rename or resize one of the Work's own sizes; frames drawn in it follow the new size. `null` when nothing changes. */
export function designEditedViewport(id: string, size: DesignViewportSize): DesignViewportsChange {
  return (work) => {
    const valid = validSize(size);
    const current = work.viewports.find((viewport) => viewport.id === id);
    if (!valid || !current || isDesignFramePreset(id)) return null;
    if (current.name === valid.name && current.width === valid.width && current.height === valid.height) return null;
    return work.viewports.map((viewport) => viewport.id === id ? { ...viewport, ...valid } : viewport);
  };
}

/** Turn a size on or off: the change behind each Formats row. */
export function designToggledViewport(id: string): DesignViewportsChange {
  return (work) => designToggledViewports(work, id);
}

/** A preset's name in the App language; a Work stores the preset's own `name`. */
export function designPresetName({ id, name }: Readonly<{ id: string; name: string }>): string {
  switch (id) {
    case 'social-landscape-post': return say('plugins.design.ui.presetLandscapePost', 'X and LinkedIn');
    case 'social-instagram-portrait': return say('plugins.design.ui.presetInstagramPortrait', 'Instagram portrait');
    case 'social-story-reel': return say('plugins.design.ui.presetStoryReel', 'Story and Reel');
    case 'social-carousel-square': return say('plugins.design.ui.presetCarouselSquare', 'Square carousel');
    case 'social-youtube-thumb': return say('plugins.design.ui.presetYoutubeThumb', 'YouTube thumbnail');
    default: return name;
  }
}

type DesignSizes = Pick<DesignWorkV1, 'viewports'> & { frames: Readonly<Record<string, Readonly<{ viewportId?: string }>>> };

/** Whether every frame comes in this size, and whether it stays: the last such size, or one only its own frame uses. */
function viewportUse(work: DesignSizes, id: string) {
  const current = work.viewports.find(viewport => viewport.id === id);
  if (!current) return { used: false, on: false, kept: false };
  const frames = Object.values(work.frames);
  const used = frames.some(frame => frame.viewportId === id);
  const alone = used && (current.frameOnly || !frames.some(frame => frame.viewportId === undefined));
  return { used, on: !current.frameOnly || (used && !frames.some(frame => frame.viewportId === undefined)),
    kept: alone || (!current.frameOnly && work.viewports.filter(viewport => !viewport.frameOnly).length === 1) };
}

export function designFormatRows(work: Pick<DesignWorkV1, 'viewports' | 'frames'>): readonly DesignFormatRow[] {
  const presets = new Set<string>(DESIGN_FRAME_PRESETS.map(preset => preset.id));
  const row = (viewport: DesignWorkV1['viewports'][number]) => {
    const { on, kept } = viewportUse(work, viewport.id);
    const custom = !presets.has(viewport.id);
    // A preset one frame uses can be given to every frame; a size of the Work's own is only renamed, resized or deleted.
    return { id: viewport.id, name: viewport.name, width: viewport.width, height: viewport.height, on, kept: kept && (on || custom), custom };
  };
  return [
    ...DESIGN_FRAME_PRESETS.map(preset => ({ ...row(preset), use: preset.use })),
    ...work.viewports.filter(viewport => !presets.has(viewport.id)).map(row),
  ];
}

/**
 * Turn one size on or off (`viewports/update`): a preset is added as a Work viewport; a size a frame is drawn in stays
 * for that frame only, and the last size every frame follows stays. `null` when nothing changes.
 */
export function designToggledViewports(
  work: DesignSizes,
  id: string,
  intent: 'toggle' | 'enable' = 'toggle',
): DesignWorkV1['viewports'] | null {
  const current = work.viewports.find(viewport => viewport.id === id);
  if (current) {
    const { used, on, kept } = viewportUse(work, id);
    if (!on && isDesignFramePreset(id)) return work.viewports.map(viewport => viewport === current ? designViewportSize(viewport) : viewport);
    if (kept || intent === 'enable') return null;
    return used
      ? work.viewports.map(viewport => viewport === current ? { ...viewport, frameOnly: true as const } : viewport)
      : work.viewports.filter(viewport => viewport !== current);
  }
  const preset = DESIGN_FRAME_PRESETS.find(candidate => candidate.id === id);
  if (!preset) return null;
  const { id: presetId, name, width, height } = preset;
  return [...work.viewports, { id: presetId, name, width, height }];
}

/** The design a new Session draft is about, shown there as one removable chip; ids stay out of the person's text. */
export function designUiContext(input: Readonly<{
  title: string; reference: JsonValue; revision?: number | DesignRepoSaveBasis; detail: JsonValue;
}>) {
  const name = input.title.trim() || say('plugin.design.name', 'Design');
  const revision = input.revision === undefined ? undefined : typeof input.revision === 'number'
    ? say('plugins.design.ui.revision3', 'version {bodyVersion}', { bodyVersion: input.revision })
    : say('plugins.design.ui.checkout', 'checkout {manifestHash}', { manifestHash: input.revision.manifestHash });
  return {
    navigation: { area: 'design', screen: 'work', presentation: 'screen' as const, ...(revision ? { title: `${name} · ${revision}` } : {}) },
    entity: { kind: DESIGN_WORK_CONTEXT_KIND, label: name, reference: input.reference },
    detail: input.detail,
    commands: [],
  };
}

/** The layers a message is about, as the attachment the Agent reads with it. */
export function designSelectionAttachment<Value extends Readonly<Record<string, JsonValue>>>(value: Value, attachmentLocalId = DESIGN_MIX_ATTACHMENT_ID) {
  return { attachmentLocalId, value: {
    value,
    key: computeCanonicalDomainSeparatedDigest('design.selection.attachment.v1', [JSON.stringify(value)]),
    presentation: { label: say('plugins.design.text.designSelection', 'Design selection'), icon: 'preview' as const },
  } };
}

type NewSessionSeed = Pick<Extract<NonNullable<SessionInputHandoffInputV1['defaults']>['destination'], { kind: 'new' }>['seed'], 'currentUiContext'>;

/** Redesign and Draw use the same source-owned destination and delivery defaults. */
export function designHandoffDefaults(redesignSessionId?: string, seed: NewSessionSeed = {}) {
  const destination: { kind: 'existing'; session: string } | { kind: 'new'; seed: NewSessionSeed } = redesignSessionId
    ? { kind: 'existing', session: redesignSessionId }
    : { kind: 'new', seed };
  return { destination, delivery: 'compose' } satisfies NonNullable<SessionInputHandoffInputV1['defaults']>;
}

export type DesignMarkupImage = Readonly<{
  pngBase64: string;
  title: string;
  revision: number | DesignRepoSaveBasis;
  frames: readonly Readonly<{ frameId: string; title: string; frameRevision: number }>[];
}>;

/** Draw → Send: the person's note and the marked regions (design pixels) as one Session handoff for this Work. */
export function designMarkupHandoff(
  input: Readonly<{
    title: string;
    artifactId?: string;
    reference: JsonValue;
    note: string;
    strokes: readonly DesignMarkupStroke[];
    image: DesignMarkupImage;
    redesignSessionId?: string;
  }>,
): Readonly<{
  actionId: typeof SESSION_INPUT_HANDOFF_ACTION_ID_V1;
  input: JsonValue;
}> {
  const regions = input.strokes.flatMap(({ points }) => {
    if (!points.length) return [];
    const xs = points.map(([x]) => x);
    const ys = points.map(([, y]) => y);
    const left = Math.round(Math.min(...xs));
    const top = Math.round(Math.min(...ys));
    return [
      `${left},${top} ${Math.round(Math.max(...xs)) - left}×${Math.round(Math.max(...ys)) - top}`,
    ];
  });
  // A picture and an attachment can't share one handoff, so a running Session still reads the ids in the text.
  const existing = input.redesignSessionId !== undefined && input.redesignSessionId !== '';
  const work = !existing ? `"${input.title}"`
    : `"${input.title}"${input.artifactId ? ` (Design Work ${input.artifactId})` : ''}, revision ${typeof input.image.revision === 'number' ? input.image.revision : JSON.stringify(input.image.revision)}`;
  const text = [
    `Feedback on ${work}: ${input.note.trim() || 'see the marked areas.'}`,
    `Frames: ${input.image.frames.map(frame => existing ? `${frame.title} (${frame.frameId}, revision ${frame.frameRevision})` : frame.title).join('; ')}.`,
    ...(regions.length
      ? [
          `Marked areas (x,y width×height in design pixels): ${regions.join('; ')}.`,
        ]
      : []),
    ...(existing && input.artifactId
      ? [`If this asks for a change, propose it on this design with ${designActionName(DESIGN_ACTION_IDS.proposalsCreate)}; if it asks a question, answer it. Leave the project's code as it is.`]
      : []),
  ].join('\n');
  return {
    actionId: SESSION_INPUT_HANDOFF_ACTION_ID_V1,
    input: {
      v: 1,
      sessionChoice: { kind: 'configured' },
      delivery: 'configured',
      defaults: designHandoffDefaults(input.redesignSessionId, { currentUiContext: designUiContext({
        title: input.title, reference: input.reference, revision: input.image.revision,
        detail: { revision: input.image.revision, frames: input.image.frames.map(({ frameId, frameRevision }) => ({ frameId, frameRevision })) },
      }) }),
      input: { text, mediaSource: { kind: 'suppliedImage', pngBase64: input.image.pngBase64,
        name: `${input.title} — ${input.image.frames.map(frame => frame.title).join(', ')} — revision ${typeof input.image.revision === 'number' ? input.image.revision : input.image.revision.manifestHash}.png` } },
      idempotencyKey: `design-markup:${globalThis.crypto.randomUUID()}`,
    },
  };
}

/** Happier Social's Posts page, which opens a new post from `compose.media` (Social's `socialComposeLaunchInput`). */
export const SOCIAL_POSTS_SURFACE = {
  pluginId: 'happier.social',
  localId: 'posts',
} as const;

const SHA256 = /^[a-f0-9]{64}$/u;

export type DesignCaptureAltScene = Pick<DesignRenderInput, 'frame' | 'tokens'> & Readonly<{
  viewport: Readonly<{ width: number; height: number }>;
  assets?: DesignParameterMedia['assets'];
}>;

/** Draft the capture's description from the rendered scene's headline and supporting text. */
export function designCaptureAltText(frame: DesignFrameV1, {
  viewport, tokens, signal, resolveAsset,
}: Omit<DesignCaptureAltScene, 'frame' | 'assets'> & Readonly<{
  signal: AbortSignal;
  resolveAsset?: (assetId: string) => string | null;
}>): Promise<string> {
  const input = { frame, width: viewport.width, height: viewport.height, ...(tokens ? { tokens } : {}) };
  return withMountedDesignFrame(document, input, signal, visibleDesignCopy, resolveAsset ? { resolveAsset } : undefined);
}

function visibleDesignCopy(frame: HTMLElement): string {
  const pending: Array<{ node: Node; section?: string[] }> = [{ node: frame }];
  const fallback: string[] = [];
  const headlines: string[][] = [];
  const paragraphs: string[][] = [];
  while (pending.length) {
    const { node, section } = pending.pop()!;
    if (node.nodeType === Node.TEXT_NODE) {
      const copy = node.textContent ?? '';
      if (copy.trim()) fallback.push(copy.trim());
      section?.push(copy);
      continue;
    }
    if (!(node instanceof Element)) continue;
    const computed = getComputedStyle(node);
    const tag = node.localName;
    if (computed.display === 'none' || computed.visibility === 'hidden' || computed.visibility === 'collapse'
        || computed.opacity === '0' || computed.contentVisibility === 'hidden' || tag === 'defs'
        || node.hasAttribute('hidden') || node.getAttribute('aria-hidden') === 'true') continue;
    const collection = /^h[1-6]$/u.test(tag) ? headlines : tag === 'p' ? paragraphs : undefined;
    const text = collection ? [] : section;
    if (collection && text) collection.push(text);
    const imageAlt = tag === 'img' ? node.getAttribute('alt')?.trim() : undefined;
    if (imageAlt) fallback.push(imageAlt);
    for (let index = node.childNodes.length - 1; index >= 0; index--) pending.push({ node: node.childNodes[index]!, section: text });
  }
  const visibleCopy = (sections: string[][]) => sections.map(parts => parts.join('').replace(/\s+/gu, ' ').trim()).filter(Boolean);
  const [headline, nextHeadline] = visibleCopy(headlines);
  const [lead, detail] = headline ? [headline, visibleCopy(paragraphs)[0] ?? nextHeadline] : fallback;
  if (!lead || !detail) return lead ?? '';
  return `${lead}${/[.!?]$/u.test(lead) ? ' ' : '. '}${detail}`;
}

export function readDesignCaptureReceipt(result: unknown) {
  if (!isRecord(result) || !isRecord(result.artifactRef)) return null;
  const { artifactId, revision } = result.artifactRef;
  const { digest, mime, byteSize } = result;
  if (typeof artifactId !== 'string' || typeof digest !== 'string' || !SHA256.test(digest)
      || mime !== 'image/png' || typeof byteSize !== 'number' || !Number.isSafeInteger(byteSize) || byteSize <= 0) return null;
  const exact = ArtifactRevisionV1Schema.safeParse(revision);
  return exact.success ? { artifactId, artifactRevision: exact.data, sha256: digest, mimeType: mime, size: byteSize } : null;
}

/**
 * Send to Social: each `screenshot` capture saved as an Artifact, with the digest and MIME type the capture reported
 * (`designRenderActions.ts`), its alt text, and its preflight report as the Posts page's launch input. Social attaches them through
 * `media/prepare` without reading the images again. `null` when a capture is not an exact saved Artifact with its
 * digest, so nothing is handed over that Social would have to download and hash. `socialDraft` is the post
 * Social's Design visual carried in (`readDesignSocialDraft`); the images return to it. A post begun here gets its
 * draft id here, so opening this launch again finds the same draft.
 */
export function designSocialLaunch(
  captures: readonly Readonly<{ result: unknown; altText?: string; designReport?: DesignLintResultV1 }>[],
  socialDraft?: DesignSocialDraft,
): JsonValue | null {
  const media: JsonValue[] = [];
  for (const { result, altText, designReport } of captures) {
    const receipt = readDesignCaptureReceipt(result);
    if (!receipt) return null;
    const alt = altText?.trim();
    media.push({
      ...receipt,
      ...(alt ? { altText: alt } : {}),
      ...(designReport === undefined ? {} : { designReport }),
    });
  }
  if (!media.length) return null;
  const { text, draftId = globalThis.crypto.randomUUID() } = socialDraft ?? {};
  return { compose: { draftId, ...(text?.trim() ? { text } : {}), media } };
}

/** Start a Design panel (`panel/start`): the brief, this Work's frame at its current revision, and the chosen models. */
export function designPanelStartInput(
  input: Readonly<{
    sessionId?: string;
    brief: string;
    mode?: DesignExplorationMode;
    ref: Readonly<{ serverId: string; artifactId: string }>;
    revision: Readonly<{ headerVersion: number; bodyVersion: number }>;
    frame: Readonly<{ frameId: string; frameRevision: number }>;
    engines: readonly JsonValue[];
    judge?: JsonValue;
  }>,
): Record<string, JsonValue> {
  const { serverId, artifactId } = input.ref;
  const { headerVersion, bodyVersion } = input.revision;
  return {
    runId: globalThis.crypto.randomUUID(),
    ...(input.sessionId === undefined ? {} : { sessionId: input.sessionId }),
    brief: input.brief.trim(),
    ...(input.mode ? { mode: input.mode } : {}),
    target: {
      ref: { serverId, artifactId },
      revision: { headerVersion, bodyVersion },
      frames: [{ frameId: input.frame.frameId, frameRevision: input.frame.frameRevision }],
    },
    engines: [...input.engines],
    ...(input.judge ? { judgeEngine: input.judge } : {}),
  };
}

export type DesignPanelProject = Extract<SelectActionInputResult, { kind: 'workflowPlacement' }>['project'];

/** A model the panel can run, from the Session's enabled backends (`execution.backends.enabled`). */
export type DesignPanelEngine = Readonly<{
  value: string; label: string; description?: string; disabled?: boolean;
  /** The exact Agent, model and connection this row starts; without it, `value` is the Agent on its own default. */
  selection?: JsonValue;
  /** What this Session runs on. */
  session?: true;
}>;

/** What a chosen row hands to `panel/start`: its exact model when it names one. */
export function designPanelEngineInput(rows: readonly DesignPanelEngine[], value: string): JsonValue {
  return rows.find((row) => row.value === value)?.selection ?? value;
}

const sameEngine = (left: unknown, right: unknown) => {
  // One model over one connection is the same engine whichever selection version wrote it, and whenever it was picked.
  const [a, b] = [left, right].map((engine) => {
    const parsed = parseWorkflowLiteralEngineSelectionV1(engine);
    if (!parsed.success) return undefined;
    const { data } = parsed;
    if (!('agentTarget' in data) || !data.modelSelection) return data;
    const { ref } = data.modelSelection;
    if (!('source' in ref) || (ref.source !== 'account_provider_connection' && ref.source !== 'native')) return { ...data, modelSelection: ref };
    const { source: _source, ...model } = ref;
    return { ...data, modelSelection: model };
  });
  return a !== undefined && b !== undefined && pluginJsonValuesEqual(a, b);
};

/**
 * Lists an engine the Session or a Run already uses. The enabled backends name Agents only, so one that also chose its
 * model and connection gets its own row before that Agent's default; an Agent that isn't enabled here adds nothing.
 */
export function withDesignPanelEngine(rows: readonly DesignPanelEngine[], engine: unknown, session?: true): readonly DesignPanelEngine[] {
  const listed = designPanelEngineFor(rows, engine);
  if (listed) return session ? rows.map((row) => row === listed ? { ...row, session } : row) : rows;
  const parsed = parseWorkflowLiteralEngineSelectionV1(engine);
  if (!parsed.success) return rows;
  const { data } = parsed;
  if (!('agentTarget' in data) || !data.modelSelection) return rows;
  const at = rows.findIndex((row) => sameEngine(row.value, { agentTarget: data.agentTarget }));
  const agent = rows[at];
  if (!agent) return rows;
  const row: DesignPanelEngine = {
    value: JSON.stringify(data), label: `${agent.label} · ${data.modelSelection.ref.modelId}`, selection: data,
    ...(agent.disabled ? { disabled: true, ...(agent.description ? { description: agent.description } : {}) } : {}),
    ...(session ? { session } : {}),
  };
  return [...rows.slice(0, at), row, ...rows.slice(at)];
}

export function designPanelEngines(result: unknown): readonly DesignPanelEngine[] {
  if (!isRecord(result) || !Array.isArray(result.options)) return [];
  return result.options.flatMap((option) => {
    if (!isRecord(option) || typeof option.value !== 'string' || typeof option.label !== 'string') return [];
    return [{
      value: option.value, label: option.label,
      ...(typeof option.description === 'string' ? { description: option.description } : {}),
      ...(option.disabled === true ? { disabled: true } : {}),
    }];
  });
}

/**
 * The listed model a Panel run accepted. A run keeps each engine as the Workflow owner parsed it, so a row matches when the
 * same parser reads its option key to the same selection; a model no longer listed has no row.
 */
export function designPanelEngineFor(rows: readonly DesignPanelEngine[], accepted: unknown): DesignPanelEngine | undefined {
  return rows.find((row) => sameEngine(row.selection ?? row.value, accepted));
}

/** An Agent the panel can start right now; one that isn't ready carries the host's reason as its description. */
export function isDesignPanelEngineReady(row: DesignPanelEngine): boolean {
  return !row.disabled && !row.description;
}

/**
 * A model list as a person reads it: what they can choose first, then what they can't, together when the host gives the
 * same reason, so the list says that reason once. One with a reason of its own comes before those that share one.
 */
export function designPanelEngineChoices(rows: readonly DesignPanelEngine[]): Readonly<{
  usable: readonly DesignPanelEngine[];
  alone: readonly DesignPanelEngine[];
  shared: readonly Readonly<{ reason: string; rows: readonly DesignPanelEngine[] }>[];
}> {
  const off = rows.filter((row) => row.disabled);
  const reasons = [...new Set(off.map((row) => row.description))].flatMap((reason) => {
    const same = off.filter((row) => row.description === reason);
    return reason && same.length > 1 ? [{ reason, rows: same }] : [];
  });
  return {
    usable: rows.filter((row) => !row.disabled),
    alone: off.filter((row) => !reasons.some(({ reason }) => reason === row.description)),
    shared: reasons,
  };
}

/** Read the Agents that can draw for the Panel’s Session or selected Machine; tools that only review can't. */
export function designPanelEnginesRequest(
  placement: Readonly<{ sessionId: string }> | Readonly<{ machineId: string }>,
): Readonly<{ actionId: 'action.options.resolve'; input: JsonValue }> {
  return { actionId: 'action.options.resolve', input: { optionsSourceId: 'execution.backends.enabled', sessionCreateOnly: true, backgroundRunWorkspaceWrites: 'deny', ...placement } };
}

/** The frames a panel can start from, by the title the canvas shows. */
export function designPanelFrames(work: Pick<DesignWorkV1, 'frames' | 'nodes'>): readonly Readonly<{ frameId: string; title: string }>[] {
  return Object.keys(work.frames).map((frameId) => ({ frameId, title: work.nodes[frameId]?.title || frameId }));
}
