import { z } from 'zod/v4';

import { buildObservationContinuityKey, observationsByPlaceAndCondition, viewIdentity } from './designBuildDecisionsV1.js';
import { DesignBuildAddressV1Schema, DesignBuildManifestV1Schema, DesignBuildNumberAddressV1Schema,
    DesignBuildSaveResultV1Schema, type DesignBuildManifestV1 } from './designBuildManifestV1.js';

export { DesignBuildAddressV1Schema, DesignBuildSaveResultV1Schema };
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

type Build = { number: number; manifest: Pick<DesignBuildManifestV1, 'views' | 'observations'> };
type ReadBuild = z.output<typeof DesignBuildNumberAddressV1Schema> & { projection: 'manifest' };
const buildResult = z.object({ number: z.int().positive(), manifest: DesignBuildManifestV1Schema });

function evidence(designArtifactRef: Ref, number: number, view: View): Evidence {
    return {
        number, view,
        ...(view.reference ? { reference: { designArtifactRef, number, picture: { viewId: view.id, kind: 'reference' } } } : {}),
        ...(view.built ? { built: { designArtifactRef, number, picture: { viewId: view.id, kind: 'built' } } } : {}),
    };
}

function comparisonViewKey(view: View): string {
    return JSON.stringify([...viewIdentity(view), view.state]);
}

export function projectDesignBuildPair(ref: Ref, current: Build, previous?: Build): Comparison[] {
    if (!previous) {
        const view = current.manifest.views.find(view => view.reference && view.built);
        return [{ state: 'first', ...(view ? { current: evidence(ref, current.number, view) } : {}) }];
    }
    const previousViews = new Map(previous.manifest.views.map(view => [view.id, view]));
    const currentViews = new Map<string, View | null>();
    for (const view of current.manifest.views) {
        const key = comparisonViewKey(view);
        currentViews.set(key, currentViews.has(key) ? null : view);
    }
    const previousObservations = observationsByPlaceAndCondition(previous.manifest);
    const currentObservations = observationsByPlaceAndCondition(current.manifest);
    return (previous.manifest.observations ?? []).map(observation => {
        const oldView = previousViews.get(observation.viewId);
        if (!oldView) return { state: 'left', observation };
        const newView = currentViews.get(comparisonViewKey(oldView));
        const key = buildObservationContinuityKey(oldView, observation);
        const continued = key === null ? undefined : currentObservations.get(key);
        const comparable = oldView.reference && oldView.built && newView?.reference && newView.built;
        const disappeared = comparable && key !== null && previousObservations.get(key) && !currentObservations.has(key);
        return {
            state: disappeared ? (observation.next === 'repair' ? 'repaired' : 'dropped') : 'left',
            observation,
            previous: evidence(ref, previous.number, oldView),
            ...(newView ? { current: evidence(ref, current.number, newView) } : {}),
            ...(continued?.view.id === newView?.id && continued ? { continuedObservation: continued.observation } : {}),
        };
    });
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
            let response: unknown;
            try {
                response = await reads.readBuild({ designArtifactRef, number, projection: 'manifest' });
            } catch (error) {
                // Both the Action host and the PluginError adapter expose the typed refusal on Error.code.
                if (number !== reference.number && error instanceof Error && 'code' in error
                    && error.code === 'artifact_design_build_deleted') {
                    return undefined;
                }
                throw error;
            }
            const result = buildResult.safeParse(response);
            if (!result.success || result.data.number !== number
                || result.data.manifest.design.artifactId !== designArtifactRef.artifactId
                || result.data.manifest.design.serverId !== designArtifactRef.serverId) return null;
            return result.data;
        };
        const [current, previous] = await Promise.all([read(reference.number), reference.number > 1 ? read(reference.number - 1) : undefined]);
        if (!current || previous === null) return unavailable;
        return { kind: 'ready', build: current.manifest, cards: projectDesignBuildPair(designArtifactRef, current, previous) };
    } catch {
        return unavailable;
    }
}
