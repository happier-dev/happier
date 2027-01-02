import { z } from 'zod';

import { compareBuildObservations } from './designBuildDecisionsV1.js';
import { DesignBuildAddressV1Schema, DesignBuildManifestV1Schema, DesignBuildNumberAddressV1Schema,
    DesignBuildSaveResultV1Schema, type DesignBuildManifestV1 } from './designBuildManifestV1.js';

export { DesignBuildAddressV1Schema, DesignBuildSaveResultV1Schema };
export { DESIGN_BUILD_SAVE_REQUIRES_PERSON, invalidDesignBuildSchema } from './designBuildInputFailure.js';
export { designActionJsonSchema } from '../actions/designActionJsonSchema.js';
export { DesignBuildSaveInputV1Schema, hasDesignBuildPicturePair } from './designBuildManifestV1.js';

type Ref = z.output<typeof DesignBuildAddressV1Schema>['designArtifactRef'];
type View = DesignBuildManifestV1['views'][number];
type Observation = NonNullable<DesignBuildManifestV1['observations']>[number];
type SaveResult = z.output<typeof DesignBuildSaveResultV1Schema>;
export type DesignBuildActionResultReference = { designArtifactRef: Ref } & SaveResult;

type Picture = z.output<typeof DesignBuildNumberAddressV1Schema> & { picture: { viewId: string; kind: 'reference' | 'built' } };
type Evidence = { number: number; view: View; reference?: Picture; built?: Picture };
type Comparison = {
    state: 'first' | 'repaired' | 'dropped' | 'left';
    observation?: Observation;
    continuedObservation?: Observation;
    previous?: Evidence;
    current?: Evidence;
};
type FailedLook = Extract<SaveResult, { failedLook: unknown }>['failedLook'];
export type DesignBuildPairModel =
    | { kind: 'unavailable' }
    /** `build` is the saved build itself; a failed look has none. */
    | { kind: 'ready'; build?: Build['manifest']; cards: readonly (Comparison | { state: 'failed-look'; failedLook: FailedLook })[] };

type Build = { number: number; manifest: Pick<DesignBuildManifestV1, 'views' | 'observations' | 'pictureBy'> };
type ReadBuild = z.output<typeof DesignBuildNumberAddressV1Schema> & { projection: 'manifest' };
const buildResult = z.object({ number: z.int().positive(), manifest: DesignBuildManifestV1Schema });

function evidence(designArtifactRef: Ref, number: number, view: View): Evidence {
    return {
        number, view,
        ...(view.reference ? { reference: { designArtifactRef, number, picture: { viewId: view.id, kind: 'reference' } } } : {}),
        ...(view.built ? { built: { designArtifactRef, number, picture: { viewId: view.id, kind: 'built' } } } : {}),
    };
}

export function projectDesignBuildPair(ref: Ref, current: Build, previous?: Build): Comparison[] {
    if (!previous) {
        const view = current.manifest.views.find(view => view.reference && view.built);
        return [{ state: 'first', ...(view ? { current: evidence(ref, current.number, view) } : {}) }];
    }
    return compareBuildObservations(previous.manifest, current.manifest)
        .map(({ state, observation, previousView, currentView, continuedObservation }) => ({
            state, observation,
            ...(previousView ? { previous: evidence(ref, previous.number, previousView) } : {}),
            ...(currentView ? { current: evidence(ref, current.number, currentView) } : {}),
            ...(continuedObservation ? { continuedObservation } : {}),
        }));
}

/** Load only when the transcript card requests content. A failed look carries its own words. */
export async function loadDesignBuildPairModel(reference: DesignBuildActionResultReference, reads: {
    readBuild(input: ReadBuild): Promise<unknown>;
    canOpenDesign(ref: Ref): Promise<boolean>;
}): Promise<DesignBuildPairModel> {
    const unavailable = { kind: 'unavailable' as const };
    const { designArtifactRef } = reference;
    try {
        if ('failedLook' in reference) {
            return await reads.canOpenDesign(designArtifactRef)
                ? { kind: 'ready', cards: [{ state: 'failed-look', failedLook: reference.failedLook }] }
                : unavailable;
        }
        const read = async (number: number) => {
            const response = await reads.readBuild({ designArtifactRef, number, projection: 'manifest' });
            const result = buildResult.safeParse(response);
            if (!result.success || result.data.number !== number
                || result.data.manifest.design.artifactId !== designArtifactRef.artifactId
                || result.data.manifest.design.serverId !== designArtifactRef.serverId) return undefined;
            return result.data;
        };
        const [current, previous] = await Promise.all([
            read(reference.number),
            reference.number > 1 ? read(reference.number - 1).catch(() => undefined) : undefined,
        ]);
        if (!current) return unavailable;
        return { kind: 'ready', build: current.manifest, cards: projectDesignBuildPair(designArtifactRef, current, previous) };
    } catch {
        return unavailable;
    }
}
