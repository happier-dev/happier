import type { ArtifactDesignBuildReviewV1Schema, ReviewedArtifactDesignBuildAudienceV1Schema } from '@happier-dev/protocol/artifacts/artifactDesignBuildUploadV1';
import { PluginError } from '@happier-dev/cli-common/plugins/errors';
import type { JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { pluginJsonValuesEqual } from '@happier-dev/protocol/plugins/contributions/jsonSchemaValues';
import { designActionJsonSchema, DesignBuildSaveInputV1Schema, hasDesignBuildPicturePair, invalidDesignBuildSchema } from '@happier-dev/plugins-design/build-result';
import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';

import type { DesignBuildSaveImage } from '@/api/artifacts/accountArtifactStore';

export type DesignBuildAudiencePreparation = Readonly<{
    audience?: ReturnType<typeof ReviewedArtifactDesignBuildAudienceV1Schema.parse>;
    review?: ReturnType<typeof ArtifactDesignBuildReviewV1Schema.parse>;
    savedBuildNumber?: never;
    readAdmittedBuildImage(image: DesignBuildSaveImage): Uint8Array;
}> | Readonly<{
    savedBuildNumber: number;
    audience?: never;
    review?: never;
    readAdmittedBuildImage?: never;
}>;

export function readDesignBuildMediaPreparation(
    input: JsonValue,
    invocation: Pick<PluginInvocationContext, 'session' | 'services' | 'signal'>,
) {
    const parsed = DesignBuildSaveInputV1Schema.safeParse(input);
    if (!parsed.success) return invalidDesignBuildSchema(parsed.error, designActionJsonSchema(DesignBuildSaveInputV1Schema));
    const { requestId, sessionId, views, designArtifactRef: { serverId, artifactId } } = parsed.data;
    if (!hasDesignBuildPicturePair(views)) return undefined;
    const unavailable = () => new PluginError({ code: 'plugin_session_media_unavailable', effectAttempted: false });
    const readImage = invocation.services.sessions.current?.media.readImageBytes;
    if (!readImage || invocation.session?.id !== sessionId) throw unavailable();

    return {
        sessionId, requestId, design: { serverId, artifactId },
        async prepareImages() {
            const sizeNames = new Set<string>();
            const admitted: Array<Readonly<{ image: DesignBuildSaveImage; bytes: Uint8Array }>> = [];
            // The bundled declaration already normalized the operands. Session inventory owns
            // file admission and checks the exact reference against the requester's Session.
            for (const view of views) {
                if (view.label !== undefined) sizeNames.add(view.label);
                for (const image of [view.reference, view.built]) {
                    if (image === undefined) continue;
                    const bytes = await readImage(image, { signal: invocation.signal });
                    admitted.push({ image, bytes });
                }
            }

            let nextImage = 0;
            return {
                pictureCount: admitted.length, sizeNames: [...sizeNames],
                readAdmittedBuildImage(image: DesignBuildSaveImage) {
                    invocation.signal.throwIfAborted();
                    const entry = admitted[nextImage];
                    if (!entry || !pluginJsonValuesEqual(entry.image, image)) throw unavailable();
                    nextImage += 1;
                    return entry.bytes;
                },
            };
        },
    };
}
