import { DESIGN_PREVIEW_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { z } from 'zod/v4';

import { DESIGN_ACTION_IDS as ids } from './designActionIds.js';
import {
    createDesignSnapshotArtifact, defineDesignAccountAction, designArtifactRef, designArtifactRevision, readMutation,
} from './designActions.js';

const publishInput = z.strictObject({ ref: designArtifactRef, expectedRevision: designArtifactRevision });

export const designPreviewActions = {
    [ids.previewPublish]: {
        ...defineDesignAccountAction(ids.previewPublish, 'Publish Design preview', publishInput, true, async (input, context) => {
            const { artifact, snapshot, media } = await readMutation(context, input);
            // Anonymous Artifact publishing belongs to the source owner. Copying a Team grant must not confer it.
            if (artifact.access !== 'owner') throw new PluginError({ code: 'forbidden', message: 'Only the Design Work owner can publish a frozen public preview.' });
            const title = typeof artifact.header.title === 'string' ? artifact.header.title : 'Design preview';
            const created = await createDesignSnapshotArtifact(context, { kind: DESIGN_PREVIEW_ARTIFACT_KIND_V1, title }, snapshot, media);
            return { ref: { serverId: input.ref.serverId, artifactId: created.artifactId }, revision: created.revision };
        }, { personOnly: true }),
        confirmVerb: 'Publish',
        confirmation: { title: 'Publish this Design preview?', body: 'Save a frozen copy of this version so you can create a public link.',
            confirmLabel: 'Publish' },
    },
};
