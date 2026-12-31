import { z } from 'zod/v4';
import { DesignBuildFailedLookV1Schema } from '@happier-dev/plugin-sdk/actions';
import { ArtifactBlobReferenceV1Schema, ArtifactRevisionV1Schema, ArtifactSavedByV1Schema } from '@happier-dev/plugin-sdk/resources';
import { ComputerProviderIdV1Schema, ComputerTargetV1Schema, SessionImageFileReferenceV1Schema,
    SessionImageMediaReferenceV1Schema } from '@happier-dev/plugin-sdk/sessions';
import { designId } from './designMarkup.js';
import { DesignWorkV1Schema } from './designWorkV1.js';
import { DesignRepoRefSchema, DesignRepoSaveBasisSchema } from '../actions/designRepoContracts.js';

const revision = z.object(ArtifactRevisionV1Schema.shape).strict();
const artifact = z.strictObject({ kind: z.literal('artifact').optional(), serverId: designId, artifactId: designId });
const dimensions = { width: z.int().positive(), height: z.int().positive() };
const position = { x: z.number(), y: z.number() };
const capture = z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('browser'), url: z.string().optional(), viewId: z.optional(designId) }),
    z.strictObject({ kind: z.literal('desktop'), provider: ComputerProviderIdV1Schema,
        target: ComputerTargetV1Schema,
        captureId: designId, targetLabel: z.string().optional() }),
    z.strictObject({ kind: z.literal('simulator'), platform: z.enum(['ios', 'android']), deviceId: designId, targetLabel: z.string().optional() }),
]);
const builtPictureFacts = {
    capture: capture.optional(),
    wholePage: z.boolean().optional(),
    seen: z.strictObject({ ...position, ...dimensions }).optional(),
    measuredViewport: z.strictObject(dimensions).optional(),
};
const image = z.strictObject({ ...SessionImageMediaReferenceV1Schema.shape, file: SessionImageFileReferenceV1Schema });
const storedPicture = z.strictObject({ ...ArtifactBlobReferenceV1Schema.shape, ...dimensions });
const viewFacts = {
    id: designId, frameId: designId, viewportId: designId, modeId: designId,
    frameTitle: z.string().optional(), label: z.string().optional(), state: z.string().optional(),
    missing: z.strictObject({ reference: z.string().optional(), built: z.string().optional() }).optional(),
};
const pictureFraction = z.number().min(0).max(1);
const picturePoint = z.strictObject({ x: pictureFraction, y: pictureFraction });
const place = picturePoint.extend({ width: pictureFraction, height: pictureFraction });
const look = z.strictObject({ ...position, width: z.number().positive() });
export const DesignBuildObservationV1Schema = z.strictObject({
    id: designId, number: z.int().positive(), viewId: designId, text: z.string().min(1), reason: z.string().optional(),
    place: place.optional(), at: picturePoint.optional(),
    look: look.optional(), designLook: look.optional(),
    also: z.array(z.strictObject({ viewId: designId, place })).optional(),
    next: z.literal('repair').optional(),
    continuity: z.strictObject({ placeId: designId, conditionId: designId }).optional()
        .describe("Give each new observation a placeId and conditionId. For a recurring observation, copy continuity unchanged from built/read. Keep reporting differences the person marked fine without changing them."),
});
export const DesignRepoBuildSelectionV1Schema = z.strictObject({
    kind: z.literal('repo'), ref: DesignRepoRefSchema, revision: DesignRepoSaveBasisSchema,
});
export type DesignRepoBuildSelectionV1 = z.output<typeof DesignRepoBuildSelectionV1Schema>;

const buildFacts = {
    selection: z.discriminatedUnion('kind', [
        z.strictObject({ kind: z.literal('revision'), revision }),
        z.strictObject({ kind: z.literal('mix'), work: DesignWorkV1Schema }),
        DesignRepoBuildSelectionV1Schema,
    ]),
    source: z.strictObject({ commit: z.string().optional(), workFolder: z.string().optional() }).optional(),
    title: z.string().optional(), note: z.string().optional(), pictureBy: z.literal('person').optional(),
    observations: z.array(DesignBuildObservationV1Schema).optional(),
};
export const DesignBuildManifestV1Schema = z.strictObject({
    v: z.literal(1), design: artifact,
    author: ArtifactSavedByV1Schema, sessionId: z.optional(designId),
    ...buildFacts,
    views: z.array(z.strictObject({ ...viewFacts, reference: storedPicture.optional(),
        built: storedPicture.extend(builtPictureFacts).optional() })),
});
export type DesignBuildManifestV1 = z.infer<typeof DesignBuildManifestV1Schema>;

const failedLookFacts = z.object(DesignBuildFailedLookV1Schema.shape).omit({ kind: true, sessionId: true, at: true }).strict();

export const DesignBuildSaveResultV1Schema = z.union([
    z.strictObject({ number: z.int().positive() }),
    z.strictObject({ number: z.int().positive().optional(), failedLook: failedLookFacts }),
]);

const capturedSave = z.strictObject({
    designArtifactRef: artifact, requestId: z.uuid(), sessionId: designId, ...buildFacts,
    failedLook: failedLookFacts.optional(),
    views: z.array(z.strictObject({ ...viewFacts, reference: image.optional(), built: image.optional(), ...builtPictureFacts })),
});

const pickedPicture = z.strictObject({
    ...dimensions,
    mime: z.literal('image/png'),
    data: z.string(),
});
export const DesignBuildPickedSaveInputV1Schema = z.strictObject({
    designArtifactRef: artifact,
    requestId: z.uuid(),
    pickedPicture,
    reference: z.discriminatedUnion('kind', [
        z.strictObject({ kind: z.literal('saved'), number: z.int().positive(), viewId: designId }),
        z.strictObject({
            kind: z.literal('rendered'), selection: DesignBuildManifestV1Schema.shape.selection, viewId: designId,
            views: z.array(z.strictObject({ ...viewFacts, reference: pickedPicture })),
        }),
    ]),
});
// The public Action advertises one object to agents. At execution one complete save path is required.
const saveFields = z.strictObject({
    ...capturedSave.partial().shape,
    ...DesignBuildPickedSaveInputV1Schema.partial().shape,
    designArtifactRef: artifact,
    requestId: z.uuid(),
});
export const DesignBuildSaveInputV1Schema = saveFields.pipe(z.preprocess(
    (input: z.output<typeof saveFields>) => input,
    z.union([capturedSave, DesignBuildPickedSaveInputV1Schema]),
));

export function hasDesignBuildPicturePair(views: z.output<typeof capturedSave>['views']): boolean {
    return views.some(view => view.reference && view.built);
}

export const DesignBuildAddressV1Schema = z.strictObject({ designArtifactRef: artifact });
export const DesignBuildNumberAddressV1Schema = DesignBuildAddressV1Schema.extend({ number: z.int().positive() });
