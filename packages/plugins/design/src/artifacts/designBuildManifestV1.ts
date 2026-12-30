import { z } from 'zod/v4';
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
    z.strictObject({ kind: z.literal('simulator'), platform: z.enum(['ios', 'android']), deviceId: designId }),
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
const place = z.number().min(0).max(1);
export const DesignBuildObservationV1Schema = z.strictObject({
    id: designId, number: z.int().positive(), viewId: designId, text: z.string().min(1), reason: z.string().optional(),
    place: z.strictObject({ x: place, y: place, width: place, height: place }).optional(),
    continuity: z.strictObject({ placeId: designId, conditionId: designId }).optional(),
});
const buildFacts = {
    selection: z.discriminatedUnion('kind', [
        z.strictObject({ kind: z.literal('revision'), revision }),
        z.strictObject({ kind: z.literal('mix'), work: DesignWorkV1Schema }),
        z.strictObject({ kind: z.literal('repo'), ref: DesignRepoRefSchema, revision: DesignRepoSaveBasisSchema }),
    ]),
    source: z.strictObject({ commit: z.string().optional(), workFolder: z.string().optional() }).optional(),
    title: z.string().optional(), note: z.string().optional(),
    observations: z.array(DesignBuildObservationV1Schema).optional(),
};
export const DesignBuildManifestV1Schema = z.strictObject({
    v: z.literal(1), design: artifact,
    author: ArtifactSavedByV1Schema,
    ...buildFacts,
    views: z.array(z.strictObject({ ...viewFacts, reference: storedPicture.optional(),
        built: storedPicture.extend(builtPictureFacts).optional() })),
});
export type DesignBuildManifestV1 = z.infer<typeof DesignBuildManifestV1Schema>;

export const DesignBuildSaveInputV1Schema = z.strictObject({
    designArtifactRef: artifact, requestId: z.uuid(), sessionId: designId, ...buildFacts,
    views: z.array(z.strictObject({ ...viewFacts, reference: image.optional(), built: image.optional(), ...builtPictureFacts })),
});

export const DesignBuildAddressV1Schema = z.strictObject({ designArtifactRef: artifact });
export const DesignBuildNumberAddressV1Schema = DesignBuildAddressV1Schema.extend({ number: z.int().positive() });
