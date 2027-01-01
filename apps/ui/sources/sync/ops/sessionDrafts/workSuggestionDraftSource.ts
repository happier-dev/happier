import { ArtifactRevisionV1Schema } from '@happier-dev/protocol/artifacts/artifactRevisionV1';
import { strictObject, string, minLength, type infer as Infer } from 'zod/mini';

/** The exact private notice the person chose. Only the device-local draft carries it. */
export const WorkSuggestionDraftSourceSchema = strictObject({
    scope: strictObject({ serverId: string().check(minLength(1)), accountId: string().check(minLength(1)) }),
    artifactId: string().check(minLength(1)),
    revision: ArtifactRevisionV1Schema,
});
export type WorkSuggestionDraftSource = Infer<typeof WorkSuggestionDraftSourceSchema>;
