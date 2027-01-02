import { z } from 'zod';

import { DesignBuildFailedLookV1Schema, type DesignBuildFailedLookV1 } from '@happier-dev/plugin-sdk/actions';

import { failedLookAppliesToView } from '../actions/savedDesignBuildHandoff.js';
import { designBuiltViewName } from '../ui/built/designBuiltView.js';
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
/** `savedPair`: this save kept a pair. Without it, the number beside a failed look is an older Build the failure was recorded on. */
export type DesignBuildActionResultReference = { designArtifactRef: Ref; savedPair?: true }
    & (SaveResult | { number: number; readStoredFailedLook: true });

/** The comparison this result may show or open. A failure-only result can open the Design. */
export function designBuildResultPairNumber(reference: DesignBuildActionResultReference): number | undefined {
    return 'failedLook' in reference && !reference.savedPair ? undefined : reference.number;
}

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
    /** `build` is the saved build itself; a failed look has none. `failed` carries a kept warning and names its affected views without a complete pair. */
    | { kind: 'ready'; build?: Build['manifest']; failed?: { names: readonly string[]; title: string; reason: string }; cards: readonly (Comparison | { state: 'failed-look'; failedLook: FailedLook })[] };

type Build = { number: number; manifest: Pick<DesignBuildManifestV1, 'views' | 'observations' | 'pictureBy'> };
type ReadBuild = z.output<typeof DesignBuildNumberAddressV1Schema> & { projection: 'manifest' | 'failedLook' };
const buildResult = z.object({
    number: z.int().positive(),
    manifest: DesignBuildManifestV1Schema,
    failedLook: z.optional(DesignBuildFailedLookV1Schema),
});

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

function failedViews({ views }: Build['manifest'], failedLook: FailedLook & Pick<DesignBuildFailedLookV1, 'targets'>) {
    const severalFrames = new Set(views.map(({ frameId }) => frameId)).size > 1;
    const failed = views.filter(view => !(view.reference && view.built) && failedLookAppliesToView(failedLook, view.id));
    const names = failed.map(view => designBuiltViewName(view, severalFrames));
    return { names, title: failedLook.title, reason: failedLook.reason };
}

/** Load only when the transcript card requests content. A failed look carries its own words. */
export async function loadDesignBuildPairModel(reference: DesignBuildActionResultReference, reads: {
    readBuild(input: ReadBuild): Promise<unknown>;
    canOpenDesign(ref: Ref): Promise<boolean>;
}): Promise<DesignBuildPairModel> {
    const unavailable = { kind: 'unavailable' as const };
    const { designArtifactRef } = reference;
    try {
        const number = designBuildResultPairNumber(reference);
        if ('failedLook' in reference && number === undefined) {
            return await reads.canOpenDesign(designArtifactRef)
                ? { kind: 'ready', cards: [{ state: 'failed-look', failedLook: reference.failedLook }] }
                : unavailable;
        }
        const read = async (number: number, projection: ReadBuild['projection']) => {
            const response = await reads.readBuild({ designArtifactRef, number, projection });
            const result = buildResult.safeParse(response);
            if (!result.success || result.data.number !== number
                || result.data.manifest.design.artifactId !== designArtifactRef.artifactId
                || result.data.manifest.design.serverId !== designArtifactRef.serverId) return undefined;
            return result.data;
        };
        if (number === undefined) return unavailable;
        const fromStoredDecision = 'readStoredFailedLook' in reference;
        const [current, previous] = await Promise.all([
            read(number, fromStoredDecision ? 'failedLook' : 'manifest'),
            number > 1 ? read(number - 1, 'manifest').catch(() => undefined) : undefined,
        ]);
        if (!current) return unavailable;
        const failedLook = fromStoredDecision ? current.failedLook : 'failedLook' in reference ? reference.failedLook : undefined;
        const failed = failedLook && failedViews(current.manifest, failedLook);
        return { kind: 'ready', build: current.manifest, ...(failed ? { failed } : {}), cards: projectDesignBuildPair(designArtifactRef, current, previous) };
    } catch {
        return unavailable;
    }
}
