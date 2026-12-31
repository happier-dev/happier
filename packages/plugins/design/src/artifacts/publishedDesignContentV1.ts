import { REGISTRY_ACTION_OUTPUT_SCHEMAS_V1, REGISTRY_ITEMS_READ_ACTION_ID_V1 } from '@happier-dev/plugin-sdk/actions';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { decodeBase64 } from '@happier-dev/plugin-sdk/protocol';
import { DESIGN_SYSTEM_ARTIFACT_KIND_V1, DESIGN_PREVIEW_ARTIFACT_KIND_V1, DESIGN_WORK_ARTIFACT_KIND_V1, type RegistryItemPointerV1Schema } from '@happier-dev/plugin-sdk/resources';
import { z } from 'zod/v4';

import { designTreeHasBlockProvenance, stripDesignTreeBlockProvenance } from './designMarkup.js';
import { decodeDesignWorkContent } from './decodeDesignWorkContent.js';
import { decodeDesignPackageV1, DESIGN_PACKAGE_MIME_V1, encodeDesignPackageV1 } from './designPackageV1.js';
import type { DesignParameterMedia } from './designParameters.js';
import { DesignSystemV1Schema, type DesignSystemV1 } from './designSystemV1.js';
import { DesignPreviewV1Schema, type DesignWorkV1 } from './designWorkV1.js';
import { freezeDesignPreview } from './freezeDesignPreview.js';
import { openDesignSystemSnapshot } from './projectDesignPrompt.js';
import { compileDesignRenderDocument } from '../render/compileDesignRenderDocument.js';
import { resolveDesignRenderScene } from '../render/resolveDesignRenderScene.js';
import { readDeclaredDesignTokens } from '../sources/extractDesignEvidence.js';
import { frameIdsUnder } from '../ui/editor/designWorkProjection.js';

export { decodeDesignWorkContent };
export { DesignPreviewV1Schema } from './designWorkV1.js';

export const PublishedDesignSystemV1Schema = DesignSystemV1Schema.safeExtend({ provenance: z.tuple([]) })
    .refine(system => !system.specimens.some(specimen => designTreeHasBlockProvenance(specimen.layerTree))
        && !system.blocks?.some(block => designTreeHasBlockProvenance(block.layerTree)), {
        message: 'A published Design System cannot contain source block provenance.',
    });

const readUtf8 = new TextDecoder('utf-8', { fatal: true });
const writeUtf8 = new TextEncoder();

function invalidSnapshot(): never {
    throw new PluginError({ code: 'design_invalid_snapshot', message: 'The published Design snapshot is invalid.' });
}

export function openPinnedStoreDesign(
    result: unknown, kind: 'designTemplate' | 'designSystem', source: z.infer<typeof RegistryItemPointerV1Schema>,
    options: Readonly<{ includeAssets?: boolean }> = {},
) {
    const { item } = REGISTRY_ACTION_OUTPUT_SCHEMAS_V1[REGISTRY_ITEMS_READ_ACTION_ID_V1].parse(result);
    return openPinnedStoreDesignItem(item, kind, source, options);
}

export function openPinnedStoreDesignItem(
    item: ReturnType<(typeof REGISTRY_ACTION_OUTPUT_SCHEMAS_V1)[typeof REGISTRY_ITEMS_READ_ACTION_ID_V1]['parse']>['item'],
    kind: 'designTemplate' | 'designSystem',
    source: z.infer<typeof RegistryItemPointerV1Schema>,
    options: Readonly<{ includeAssets?: boolean }> = {},
) {
    const { payload } = item;
    if (item.summary.sourceId !== source.sourceId || item.summary.itemId !== source.itemId || payload.kind !== kind
        || (payload.kind === 'designSystem' && payload.state !== 'published') || payload.version !== source.version) {
        throw new PluginError({ code: 'design_content_unavailable', message: 'The pinned Store Design is unavailable.' });
    }
    const bytes = decodeBase64(payload.contentBase64);
    return { ...openPublishedDesignContentV1(kind, bytes, options.includeAssets !== false), bytes, title: item.summary.title };
}

/** Admit selected Store bytes using the Design Artifact content owners. */
export function decodePublishedDesignContentV1(kind: 'designTemplate' | 'designSystem', bytes: Uint8Array) {
    return openPublishedDesignContentV1(kind, bytes, false).content;
}

export function openPublishedDesignContentV1(kind: 'designTemplate' | 'designSystem', bytes: Uint8Array, includeAssets: boolean) {
    // Inline bodies come from JSON.stringify. Packages start with a newline-terminated manifest.
    const media = bytes.includes(10) ? decodeDesignPackageV1(bytes, { includeAssets }) : undefined;
    let snapshot: string;
    let value: unknown;
    try {
        snapshot = media?.snapshot ?? readUtf8.decode(bytes);
        value = JSON.parse(snapshot);
    }
    catch { invalidSnapshot(); }
    const schema = kind === 'designTemplate' ? DesignPreviewV1Schema : PublishedDesignSystemV1Schema;
    const parsed = schema.safeParse(value);
    if (!parsed.success) invalidSnapshot();

    const assets = new Set(parsed.data.assets);
    const bundled = media?.mimeByAssetId;
    if (assets.size !== parsed.data.assets.length || assets.size !== (bundled?.size ?? 0)
        || parsed.data.assets.some(id => !bundled?.has(id))) invalidSnapshot();
    return { content: parsed.data, snapshot, media };
}

/**
 * Selected Store bytes as the shared read-only viewers read them, alongside the exact public snapshot text.
 */
export function openPublishedDesignPreviewV1(kind: 'designTemplate' | 'designSystem', bytes: Uint8Array) {
    const { snapshot, media } = openPublishedDesignContentV1(kind, bytes, false);
    const header = { kind: kind === 'designSystem' ? DESIGN_SYSTEM_ARTIFACT_KIND_V1 : DESIGN_PREVIEW_ARTIFACT_KIND_V1 };
    return {
        snapshot,
        preview: media ? { header, body: { mime: DESIGN_PACKAGE_MIME_V1 }, bytes } : { header, body: snapshot, bytes: undefined },
    };
}

/** Project the files of a pinned Git System into the shared read-only viewer's input. */
export function openGitDesignSystemPreviewV1(files: Readonly<{ designMarkdown: string; tokensCss?: string }>) {
    const { modes } = readDeclaredDesignTokens(files);
    const system: DesignSystemV1 = {
        v: 1, kind: DESIGN_SYSTEM_ARTIFACT_KIND_V1, designMarkdown: files.designMarkdown,
        tokenModes: modes, provenance: [], specimens: [], assets: [],
    };
    return { header: { kind: system.kind }, body: JSON.stringify(system) };
}

export function freezePublishedDesignTemplateV1(work: DesignWorkV1, media: DesignParameterMedia | undefined): Uint8Array {
    const frozen = freezeDesignPreview(work, media);
    const bytes = frozen.media ? encodeDesignPackageV1({
        snapshot: frozen.snapshot, assets: [...frozen.media.assets.values()], fontFaces: frozen.media.fontFaces,
    }) : writeUtf8.encode(frozen.snapshot);
    decodePublishedDesignContentV1('designTemplate', bytes);
    return bytes;
}

export function freezePublishedDesignSystemV1(system: DesignSystemV1, media: DesignParameterMedia | undefined): Uint8Array {
    const strip = <T extends { layerTree: DesignSystemV1['specimens'][number]['layerTree'] }>(item: T): T =>
        ({ ...item, layerTree: stripDesignTreeBlockProvenance(item.layerTree) });
    const snapshot = JSON.stringify({
        ...system, provenance: [], specimens: system.specimens.map(strip),
        ...(system.blocks ? { blocks: system.blocks.map(strip) } : {}),
    });
    const assetIds = new Set(system.assets);
    const bytes = assetIds.size > 0 ? encodeDesignPackageV1({
        snapshot,
        assets: [...media?.assets.values() ?? []].filter(asset => assetIds.has(asset.assetId)),
        fontFaces: media?.fontFaces.filter(face => assetIds.has(face.assetId)),
    }) : writeUtf8.encode(snapshot);
    decodePublishedDesignContentV1('designSystem', bytes);
    return bytes;
}

/** Freeze the saved content through the same decoders used by Design. */
export function freezePublishedDesignArtifactV1(
    kind: 'designTemplate' | 'designSystem',
    artifact: Readonly<{ header: Readonly<Record<string, unknown>>; body: unknown }>,
    bytes?: Uint8Array,
): Uint8Array {
    if (kind === 'designTemplate') {
        const { work, media } = decodeDesignWorkContent(artifact, bytes, { admit: 'work-or-preview' });
        return freezePublishedDesignTemplateV1(work, media);
    }
    const { system, media } = openDesignSystemSnapshot(artifact.body, bytes);
    return freezePublishedDesignSystemV1(system, media);
}

/** Compile a frozen `design_preview.v1` Artifact to an inert self-contained HTML document for native hosts. */
export function compilePublishedDesignPreviewHtmlV1(
    artifact: Readonly<{ header: Readonly<Record<string, unknown>>; body: unknown }>,
    bytes?: Uint8Array,
): string | null {
    const { work, media } = decodeDesignWorkContent(artifact, bytes, { admit: 'work-or-preview' });
    return compileDesignWorkPreviewHtmlV1(work, media);
}

export function compileDesignWorkPreviewHtmlV1(work: DesignWorkV1, media?: DesignParameterMedia): string | null {
    const firstFrameId = work.roots.flatMap(id => frameIdsUnder(work, id))[0];
    if (!firstFrameId) return null;
    const frame = work.frames[firstFrameId];
    if (!frame) return null;
    const scene = resolveDesignRenderScene(work, { frameId: frame.frameId, frameRevision: frame.frameRevision });
    if (!scene.ok) return null;
    return compileDesignRenderDocument({
        frame: scene.frame,
        viewport: scene.viewport,
        tokens: scene.tokens ?? {},
        assets: media?.assets,
        fontFaces: media?.fontFaces,
    });
}

function frozenDesignGalleryScenes(bytes: Uint8Array) {
    const { content, media } = openPublishedDesignContentV1('designTemplate', bytes, true);
    if (content.kind !== DESIGN_WORK_ARTIFACT_KIND_V1) invalidSnapshot();
    return content.roots.flatMap(id => frameIdsUnder(content, id)).map(frameId => {
        const frame = content.frames[frameId];
        if (!frame) invalidSnapshot();
        const scene = resolveDesignRenderScene(content, { frameId, frameRevision: frame.frameRevision });
        if (!scene.ok) invalidSnapshot();
        return {
            frame: scene.frame, viewport: scene.viewport, tokens: scene.tokens ?? {},
            assets: media?.assets, fontFaces: media?.fontFaces,
        };
    });
}

/** Rasterize the public snapshot in Work order using the existing Design renderer. */
export async function renderPublishedDesignGalleryV1(document: Document, bytes: Uint8Array, signal: AbortSignal) {
    const { rasterizeMountedDesignFrame } = await import('../render/mountedDesignRender.js');
    const images: Uint8Array[] = [];
    for (const scene of frozenDesignGalleryScenes(bytes)) {
        signal.throwIfAborted();
        const png = await rasterizeMountedDesignFrame(document, scene, { scale: 1, mime: 'image/png', signal });
        images.push(new Uint8Array(await png.arrayBuffer()));
    }
    return images;
}

/** Supply the same raster operations to the isolated document used on native. */
export async function compilePublishedDesignGalleryV1(bytes: Uint8Array) {
    const { compileDesignRasterExpression } = await import('../render/mountedDesignRender.js');
    return frozenDesignGalleryScenes(bytes).map(compileDesignRasterExpression);
}
