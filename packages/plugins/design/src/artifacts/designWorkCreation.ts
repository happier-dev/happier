import { PluginError } from '@happier-dev/plugin-sdk';
import { DESIGN_WORK_ARTIFACT_KIND_V1 } from '@happier-dev/plugin-sdk/resources';

import { designPlacementResetAssetIds } from './designBlocks.js';
import { createDesignMediaLayers, type DesignMediaSourceIntakeItem } from './designMediaImport.js';
import type { DesignParameterMedia } from './designParameters.js';
import { collectDesignSceneAssetIds, restoreDesignWork, type DesignWorkV1 } from './designWorkV1.js';
import type { DesignTokenModeV1 } from './designSystemV1.js';
import { designWorkWithEffectiveTokens } from '../render/resolveDesignRenderScene.js';

export const emptyWork = {
    v: 1, kind: DESIGN_WORK_ARTIFACT_KIND_V1, roots: [], nodes: {}, frames: {}, viewports: [], themeModes: [], assets: [],
} satisfies DesignWorkV1;

/** The guide's first Design work: one phone page with a heading, so an Agent can save it and see how layers are written. */
export const starterWork = {
    ...emptyWork, roots: ['page'], nodes: { page: { kind: 'frame', title: 'Page', children: [] } },
    viewports: [{ id: 'phone', name: 'Phone', width: 390, height: 844 }],
    frames: { page: { frameId: 'page', frameRevision: 1, viewportId: 'phone', stylesheet: '', styles: {}, layerTree: {
        roots: ['heading'], nodes: {
            heading: { kind: 'element', namespace: 'html', tag: 'h1', children: ['heading-text'], attributes: {}, styles: { 'font-size': '32px' } },
            'heading-text': { kind: 'text', text: 'Heading' },
        },
    } } },
} satisfies DesignWorkV1;

export type DesignWorkCreation = Readonly<{
    title: string; projectKey?: string; projectSourceId?: string; work?: DesignWorkV1;
}>;

export function designProjectFiling(projectKey?: string | null, projectSourceId?: string) {
    if (projectKey === null) return null;
    if (projectKey === undefined && projectSourceId === undefined) return undefined;
    return { ...(projectKey === undefined ? {} : { projectKey }), ...(projectSourceId === undefined ? {} : { projectSourceId }) };
}

export function designWorkDocument({ title, projectKey, projectSourceId, work = emptyWork }: DesignWorkCreation) {
    const header = { kind: DESIGN_WORK_ARTIFACT_KIND_V1, title };
    return { header, filing: designProjectFiling(projectKey, projectSourceId), snapshot: JSON.stringify(restoreDesignWork(emptyWork, work, 1)) };
}

export function prepareDesignRepoDraftCopy(input: Readonly<{
    title: string; draft: DesignWorkV1; media?: DesignParameterMedia; repoTokenModes?: readonly DesignTokenModeV1[];
}>) {
    const { title, draft, media, repoTokenModes } = input;
    const requiredAssets = collectDesignSceneAssetIds(draft, media?.fontFaces);
    for (const { layerTree } of Object.values(draft.frames)) {
        for (const id of designPlacementResetAssetIds(layerTree)) requiredAssets.add(id);
    }
    for (const id of requiredAssets) {
        if (!media?.assets.has(id)) throw new PluginError({ code: 'design_invalid_snapshot', message: 'The Design draft is missing its image or font data.' });
    }
    const assets = draft.assets.filter(id => media?.assets.has(id));
    return { title, work: designWorkWithEffectiveTokens({ ...draft, assets }, repoTokenModes), media };
}

export function prepareDesignImageWork(title: string, images: readonly DesignMediaSourceIntakeItem[]) {
    return prepareDesignImportedWork(title, images.map(item => createDesignMediaLayers(item)));
}

export function prepareDesignImportedWork(title: string, prepared: readonly ReturnType<typeof createDesignMediaLayers>[]) {
    const assets = new Map(prepared.flatMap(({ asset }) => asset ? [[asset.assetId, asset] as const] : []));
    const frameId = globalThis.crypto.randomUUID();
    const layerTree = { roots: prepared.flatMap(({ layerTree }) => layerTree.roots),
        nodes: Object.fromEntries(prepared.flatMap(({ layerTree }) => Object.entries(layerTree.nodes))) };
    const work: DesignWorkV1 = { ...emptyWork, roots: [frameId], assets: [...assets.keys()],
        nodes: { [frameId]: { kind: 'frame', title, children: [] } },
        frames: { [frameId]: { frameId, frameRevision: 1, layerTree, styles: {}, stylesheet: '' } } };
    return { work, media: { assets, fontFaces: [] } satisfies DesignParameterMedia };
}
