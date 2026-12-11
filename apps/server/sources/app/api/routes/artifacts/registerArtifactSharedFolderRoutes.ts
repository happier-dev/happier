import { z } from 'zod';
import {
    ArtifactSharedFolderCreateInputV1Schema, ArtifactSharedFolderFailureV1Schema,
    ArtifactSharedFolderGrantRemoveInputV1Schema, ArtifactSharedFolderGrantSetInputV1Schema,
    ArtifactSharedFolderGrantsMutationResponseV1Schema, ArtifactSharedFolderGrantsV1Schema,
    ArtifactSharedFolderListQueryV1Schema, ArtifactSharedFolderListResponseV1Schema,
    ArtifactSharedFolderParentInputV1Schema, ArtifactSharedFolderPlaceArtifactInputV1Schema,
    ArtifactSharedFolderPlaceArtifactResponseV1Schema, ArtifactSharedFolderPlacementPreviewV1Schema,
    ArtifactSharedFolderPlacementPreviewQueryV1Schema,
    ArtifactSharedFolderPlacementV1Schema, ArtifactSharedFolderReparentResponseV1Schema,
    ArtifactSharedFolderV1Schema, type ArtifactSharedFolderFailureV1,
} from '@happier-dev/protocol/artifacts/artifactSharedFolderV1';
import type { Fastify } from '@/app/api/types';
import { sendJsonWithHttpEntityTag } from '@/app/api/utils/httpEntityTag';
import {
    createArtifactSharedFolderInTx, listArtifactSharedFoldersInTx, moveArtifactSharedFolderInTx,
    moveArtifactToSharedFolderInTx, mutateArtifactSharedFolderGrantInTx, previewArtifactSharedFolderPlacementInTx,
    readArtifactSharedFolderGrantsInTx, readArtifactSharedFolderPlacementInTx,
} from '@/app/artifacts/artifactSharedFolderService';
import { readSessionAccessAuthenticationFromRequest } from '@/app/session/access/sessionAccessAuthentication';
import { inReadSnapshot, inTx } from '@/storage/inTx';

const folderFailureStatus = {
    artifact_folder_not_found: 404,
    artifact_folder_access_forbidden: 403,
    artifact_folder_cycle: 409,
    artifact_folder_owner_grant_invalid: 400,
    artifact_folder_subject_not_found: 404,
    artifact_folder_subject_ineligible: 403,
} as const satisfies Record<ArtifactSharedFolderFailureV1['error'], number>;

const failure = {
    400: ArtifactSharedFolderFailureV1Schema,
    403: ArtifactSharedFolderFailureV1Schema,
    404: ArtifactSharedFolderFailureV1Schema,
    409: ArtifactSharedFolderFailureV1Schema,
};
const params = z.strictObject({ id: z.string().check(z.minLength(1)) });
const mutation = { isolationLevel: 'Serializable', transactionClass: 'artifact-shared-folder' } as const;

export function registerArtifactSharedFolderRoutes(app: Fastify): void {
    const preHandler = app.authenticate;
    app.get('/v1/artifact-folders', {
        preHandler, schema: { querystring: ArtifactSharedFolderListQueryV1Schema, response: { 200: ArtifactSharedFolderListResponseV1Schema, 304: z.undefined() } },
    }, async (request, reply) => sendJsonWithHttpEntityTag(request, reply, await inReadSnapshot(tx =>
        listArtifactSharedFoldersInTx(tx, { actorAccountId: request.userId, ...request.query }))));

    app.post('/v1/artifact-folders', {
        preHandler, schema: { body: ArtifactSharedFolderCreateInputV1Schema, response: { 200: ArtifactSharedFolderV1Schema, ...failure } },
    }, async (request, reply) => {
        const result = await inTx(tx => createArtifactSharedFolderInTx(tx, { ...request.body, actorAccountId: request.userId }), mutation);
        return result.ok ? reply.send(result.value) : reply.code(folderFailureStatus[result.error]).send({ error: result.error });
    });

    app.put('/v1/artifact-folders/:id/parent', {
        preHandler, schema: { params, body: ArtifactSharedFolderParentInputV1Schema, response: { 200: ArtifactSharedFolderReparentResponseV1Schema, ...failure } },
    }, async (request, reply) => {
        const result = await inTx(tx => moveArtifactSharedFolderInTx(tx, { ...request.body, folderId: request.params.id,
            actorAccountId: request.userId, authentication: readSessionAccessAuthenticationFromRequest(request) }), mutation);
        return result.ok ? reply.send(result.value) : reply.code(folderFailureStatus[result.error]).send({ error: result.error });
    });

    app.get('/v1/artifact-folders/:id/access/grants', {
        preHandler, schema: { params, response: { 200: ArtifactSharedFolderGrantsV1Schema, 304: z.undefined(), ...failure } },
    }, async (request, reply) => {
        const result = await inReadSnapshot(tx => readArtifactSharedFolderGrantsInTx(tx, { actorAccountId: request.userId, folderId: request.params.id }));
        return result.ok ? sendJsonWithHttpEntityTag(request, reply, result.value) : reply.code(folderFailureStatus[result.error]).send({ error: result.error });
    });

    app.put('/v1/artifact-folders/:id/access/grants', {
        preHandler, schema: { params, body: ArtifactSharedFolderGrantSetInputV1Schema, response: { 200: ArtifactSharedFolderGrantsMutationResponseV1Schema, ...failure } },
    }, async (request, reply) => {
        const result = await inTx(tx => mutateArtifactSharedFolderGrantInTx(tx, { ...request.body, folderId: request.params.id,
            actorAccountId: request.userId, authentication: readSessionAccessAuthenticationFromRequest(request) }), mutation);
        return result.ok ? reply.send(result.value) : reply.code(folderFailureStatus[result.error]).send({ error: result.error });
    });

    app.delete('/v1/artifact-folders/:id/access/grants', {
        preHandler, schema: { params, body: ArtifactSharedFolderGrantRemoveInputV1Schema, response: { 200: ArtifactSharedFolderGrantsMutationResponseV1Schema, ...failure } },
    }, async (request, reply) => {
        const result = await inTx(tx => mutateArtifactSharedFolderGrantInTx(tx, { ...request.body, folderId: request.params.id,
            actorAccountId: request.userId, authentication: readSessionAccessAuthenticationFromRequest(request) }), mutation);
        return result.ok ? reply.send(result.value) : reply.code(folderFailureStatus[result.error]).send({ error: result.error });
    });

    app.get('/v1/artifacts/:id/folder', {
        preHandler, schema: { params, response: { 200: ArtifactSharedFolderPlacementV1Schema, 304: z.undefined(), 404: ArtifactSharedFolderFailureV1Schema } },
    }, async (request, reply) => {
        const result = await inReadSnapshot(tx => readArtifactSharedFolderPlacementInTx(tx,
            { actorAccountId: request.userId, artifactId: request.params.id }));
        return result ? sendJsonWithHttpEntityTag(request, reply, result) : reply.code(404).send({ error: 'artifact_folder_not_found' });
    });

    app.post('/v1/artifacts/:id/folder/preview', {
        preHandler, schema: { params, querystring: ArtifactSharedFolderPlacementPreviewQueryV1Schema, body: ArtifactSharedFolderPlaceArtifactInputV1Schema, response: { 200: ArtifactSharedFolderPlacementPreviewV1Schema, ...failure } },
    }, async (request, reply) => {
        const result = await inReadSnapshot(tx => previewArtifactSharedFolderPlacementInTx(tx, { ...request.body, artifactId: request.params.id,
            actorAccountId: request.userId, authentication: readSessionAccessAuthenticationFromRequest(request),
            includeAccessDowngrade: request.query.includeAccessDowngrade === '1' }));
        return result.ok ? reply.send(result.value) : reply.code(folderFailureStatus[result.error]).send({ error: result.error });
    });

    app.put('/v1/artifacts/:id/folder', {
        preHandler, schema: { params, body: ArtifactSharedFolderPlaceArtifactInputV1Schema, response: { 200: ArtifactSharedFolderPlaceArtifactResponseV1Schema, ...failure } },
    }, async (request, reply) => {
        const result = await inTx(tx => moveArtifactToSharedFolderInTx(tx, { ...request.body, artifactId: request.params.id,
            actorAccountId: request.userId, authentication: readSessionAccessAuthenticationFromRequest(request) }), mutation);
        return result.ok ? reply.send(result.value) : reply.code(folderFailureStatus[result.error]).send({ error: result.error });
    });
}
