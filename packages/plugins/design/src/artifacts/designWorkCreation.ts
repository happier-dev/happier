import { DESIGN_WORK_ARTIFACT_KIND_V1 } from '@happier-dev/plugin-sdk/resources';

import { createDesignMediaSourceAsset, type DesignMediaSourceIntakeItem } from './designMediaImport.js';
import type { DesignParameterMedia } from './designParameters.js';
import { restoreDesignWork, type DesignWorkV1 } from './designWorkV1.js';

export const emptyWork = {
    v: 1, kind: DESIGN_WORK_ARTIFACT_KIND_V1, roots: [], nodes: {}, frames: {}, viewports: [], themeModes: [], assets: [],
} satisfies DesignWorkV1;

export type DesignWorkCreation = Readonly<{
    title: string; projectKey?: string; projectSourceId?: string; work?: DesignWorkV1;
}>;

export function designWorkDocument({ title, projectKey, projectSourceId, work = emptyWork }: DesignWorkCreation) {
    const header = { kind: DESIGN_WORK_ARTIFACT_KIND_V1, title, ...(projectKey ? { projectKey } : {}),
        ...(projectSourceId ? { projectSourceId } : {}) };
    return { header, snapshot: JSON.stringify(restoreDesignWork(emptyWork, work, 1)) };
}

export function prepareDesignImageWork(title: string, images: readonly DesignMediaSourceIntakeItem[]) {
    const prepared = images.map(item => createDesignMediaSourceAsset(item));
    const assets = new Map(prepared.map(({ asset }) => [asset.assetId, asset]));
    const frameId = globalThis.crypto.randomUUID();
    const layerTree = { roots: prepared.flatMap(({ layerTree }) => layerTree.roots),
        nodes: Object.fromEntries(prepared.flatMap(({ layerTree }) => Object.entries(layerTree.nodes))) };
    const work: DesignWorkV1 = { ...emptyWork, roots: [frameId], assets: [...assets.keys()],
        nodes: { [frameId]: { kind: 'frame', title, children: [] } },
        frames: { [frameId]: { frameId, frameRevision: 1, layerTree, styles: {}, stylesheet: '' } } };
    return { work, media: { assets, fontFaces: [] } satisfies DesignParameterMedia };
}
