import { SESSION_SPAWN_NEW_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { evaluateApiTokenGrantV1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { MachineReachDenialDetailsV1Schema } from '@happier-dev/protocol/account/settings/sessionAgentSpawnPolicyV1';
import { SessionCreationKeyV1Schema } from '@happier-dev/protocol/sessions/creation/sessionCreationIdentityV1';
import { MAX_ATTACHMENT_UPLOAD_FILE_BYTES_V1 } from '@happier-dev/protocol/transfers/attachments/attachmentLimitsV1';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod/mini';

import type { Fastify } from '@/app/api/types';
import { resolveApiHotEndpointRateLimit } from '@/app/api/utils/apiRateLimitCatalog';
import { readEncryptionFeatureEnv } from '@/app/features/catalog/readFeatureEnv';
import { createServerFeatureGatePreHandler } from '@/app/features/catalog/serverFeatureGate';
import { readRequestHomeEnv } from '@/app/home/settings/requestHomeEnv';
import { readMachineDriveRefusalInTx, readRequestMachineDriveCaller } from '@/app/machines/machineDriveReach';
import { readSessionAccessAuthenticationFromRequest, type SessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication';
import { admitRequestedSessionEncryptionMode } from '@/app/session/create/prepareLayout1SessionCreate';
import {
    discardStagedHomeSessionInputPicture,
    stageHomeSessionInputPicture,
    type HomeSessionInputPictureScope,
} from '@/app/session/inputPictures/homeSessionInputPictures';
import { PrivateStorageUnavailableError } from '@/storage/blob/files';
import { inReadSnapshot } from '@/storage/inTx';
import { PrivateUploadAccountUnavailableError } from '@/storage/privateFiles/accountPrivateFileCustody';

const nonempty = z.string().check(z.trim(), z.minLength(1));
const sessionTargetQuery = z.strictObject({ sessionId: nonempty });
const targetQuery = z.union([sessionTargetQuery, z.strictObject({ creationKey: SessionCreationKeyV1Schema })]);
const stageTargetQuery = z.union([
    sessionTargetQuery,
    z.strictObject({
        creationKey: SessionCreationKeyV1Schema, beginAttempt: z.optional(z.literal('true')), uploadAttemptId: z.optional(z.uuid()),
    }),
]);
const uploadIdParams = z.strictObject({ uploadId: nonempty });
const success = z.strictObject({ uploadId: z.string() });
const failure = z.strictObject({ error: z.string() });
const forbidden = z.union([failure, z.strictObject({
    error: z.literal('machine_reach_denied'), details: MachineReachDenialDetailsV1Schema,
})]);
const path = '/v1/session-input-pictures';

function pictureScope(query: z.infer<typeof targetQuery>): HomeSessionInputPictureScope {
    return 'sessionId' in query ? { kind: 'session', sessionId: query.sessionId }
        : { kind: 'creation', creationKey: query.creationKey };
}

function hasCreationGrant(authentication: SessionAccessAuthentication): boolean {
    const { apiTokenGrant } = authentication;
    return !apiTokenGrant || evaluateApiTokenGrantV1({
        grant: apiTokenGrant, actionId: SESSION_SPAWN_NEW_ACTION_ID_V1, sessionSpawnInputKind: 'public_api',
        spawnInput: { sessionPlacement: { kind: 'home' } },
    }).ok;
}

export function registerHomeSessionInputPictureRoutes(app: Fastify): void {
    app.register(async plugin => {
        const scoped = plugin.withTypeProvider<ZodTypeProvider>();
        scoped.addContentTypeParser('application/octet-stream', { parseAs: 'buffer' }, (_request, body, done) => done(null, body));
        const config = {
            allowApiToken: true as const, allowScopedApiToken: true as const,
            rateLimit: resolveApiHotEndpointRateLimit(process.env, 'session.messages'),
        };
        const requirePictureUploads = createServerFeatureGatePreHandler('attachments.homeSessionPictures', process.env, {
            error: 'session_input_picture_target_unavailable',
        });
        scoped.post(path, {
            onRequest: [scoped.authenticate, requirePictureUploads], config, bodyLimit: MAX_ATTACHMENT_UPLOAD_FILE_BYTES_V1,
            schema: {
                querystring: stageTargetQuery,
                response: { 200: success, 400: failure, 403: forbidden, 404: failure, 503: failure },
            },
        }, async (request, reply) => {
            if (!Buffer.isBuffer(request.body)) return reply.code(400).send({ error: 'session_input_picture_invalid' });
            const driveCaller = readRequestMachineDriveCaller(request);
            if (driveCaller) {
                const denied = await inReadSnapshot(tx => readMachineDriveRefusalInTx(tx, {
                    callerMachineId: driveCaller.callerMachineId, targetMachineId: null,
                }));
                if (denied) return reply.code(403).send({ error: denied.code, details: denied.details });
            }
            const scope = pictureScope(request.query);
            const authentication = readSessionAccessAuthenticationFromRequest(request);
            const { storagePolicy } = readEncryptionFeatureEnv(await readRequestHomeEnv(request));
            if (scope.kind === 'creation') {
                if (!hasCreationGrant(authentication)) return reply.code(403).send({ error: 'credential_scope_denied' });
                const refusal = admitRequestedSessionEncryptionMode({ storagePolicy, requestedEncryptionMode: 'plain' });
                if (refusal) return reply.code(404).send({
                    error: refusal.reason === 'encryption-mode-not-allowed' ? refusal.code : 'session_input_picture_target_unavailable',
                });
            }
            try {
                const staged = await stageHomeSessionInputPicture({
                    scope, actorAccountId: request.userId, bytes: request.body, authentication, storagePolicy,
                    beginAttempt: 'beginAttempt' in request.query && request.query.beginAttempt === 'true',
                    uploadAttemptId: 'uploadAttemptId' in request.query ? request.query.uploadAttemptId : undefined,
                });
                if (staged.ok) return reply.send({ uploadId: staged.uploadId });
                return reply.code(staged.error === 'session_input_picture_invalid' ? 400 : 404).send({ error: staged.error });
            } catch (error) {
                if (error instanceof PrivateUploadAccountUnavailableError) {
                    return reply.code(404).send({ error: 'session_input_picture_target_unavailable' });
                }
                if (error instanceof PrivateStorageUnavailableError) {
                    return reply.code(503).send({ error: 'private_storage_unavailable' });
                }
                throw error;
            }
        });
        scoped.delete(`${path}/:uploadId`, {
            onRequest: [scoped.authenticate], config,
            schema: { querystring: targetQuery, params: uploadIdParams, response: { 204: z.undefined(), 403: failure } },
        }, async (request, reply) => {
            const scope = pictureScope(request.query);
            const authentication = readSessionAccessAuthenticationFromRequest(request);
            if (scope.kind === 'creation' && !hasCreationGrant(authentication)) {
                return reply.code(403).send({ error: 'credential_scope_denied' });
            }
            await discardStagedHomeSessionInputPicture({
                actorAccountId: request.userId, scope, authentication, uploadId: request.params.uploadId,
            });
            return reply.code(204).send();
        });
    });
}
