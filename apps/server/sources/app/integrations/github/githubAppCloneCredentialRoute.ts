import { randomBytes } from 'node:crypto';

import { sealXWingBoxV1 } from '@happier-dev/protocol/crypto/xWingBoxV1';
import { loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import { isProjectWorkspaceSyncOpenActionV1 } from '@happier-dev/protocol/actions/projectActionIdsV1';
import { isSessionSpawnNewActionIdV1 } from '@happier-dev/protocol/actions/actionIds';
import {
    GITHUB_APP_CLONE_CREDENTIAL_PATH_V1,
    GitHubAppCloneCredentialRequestV1Schema,
    GitHubAppCloneCredentialResponseV1Schema,
} from '@happier-dev/protocol/identity/githubApps';

import type { Fastify } from '@/app/api/types';
import { issueGitHubAppCloneCredential } from './githubManagedAppLifecycle';
import { resolveMachineAdmission } from '@/app/machines/machineAccess';
import { db } from '@/storage/db';
import { auth } from '@/app/auth/auth';
import { teamOperationAuthenticationFromSessionAccess, type SessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication';
import { PluginInstallationPublisherProofError, verifyPluginInstallationPublisherHeader } from '@/app/plugins/installations/publisherProof';

/** A proved controller opens one admitted requester's exact repository clone token. */
export function registerGitHubAppCloneCredentialRoute(app: Fastify): void {
    const path = GITHUB_APP_CLONE_CREDENTIAL_PATH_V1;
    const response = GitHubAppCloneCredentialResponseV1Schema;
    app.post(path, {
        attachValidation: true,
        config: { allowLegacyHomeToken: false },
        preHandler: app.authenticate,
        schema: { body: GitHubAppCloneCredentialRequestV1Schema, response: {
            200: response, 400: response, 403: response, 503: response,
        } },
    }, async (request, reply) => {
        reply.header('Cache-Control', 'no-store');
        const parsed = GitHubAppCloneCredentialRequestV1Schema.safeParse(request.body);
        if (!parsed.success) return reply.code(400).send({ ok: false, code: 'invalid_request' });
        if (request.sessionRuntimePrincipal) return reply.code(403).send({ ok: false, code: 'requester_unavailable' });
        const { selection, controllerMachineId, targetMachineId, requesterOperation } = parsed.data;
        const abort = new AbortController();
        const cancel = () => abort.abort();
        request.raw.once('aborted', cancel);
        reply.raw.once('close', cancel);
        try {
            let recipientPublicKey: Uint8Array | undefined;
            let requesterAuthentication: SessionAccessAuthentication | undefined;
            const publisher = await verifyPluginInstallationPublisherHeader({
                accountId: request.userId, expectedMachineId: controllerMachineId,
                path, request, required: true, requesterOperation,
                allowsRequesterAdmittedAction: actionId => isProjectWorkspaceSyncOpenActionV1(actionId)
                    || isSessionSpawnNewActionIdV1(actionId),
                onVerifiedRequesterAuthentication: authentication => { requesterAuthentication = authentication; },
                onVerifiedInstallationXWingPublicKey: key => { recipientPublicKey = key; },
            });
            const requesterAccountId = publisher?.requesterOperation?.accountId;
            if (!requesterAccountId || !recipientPublicKey) {
                return reply.code(403).send({ ok: false, code: 'requester_unavailable' });
            }
            const admitted = await auth.verifyExternalActionExecutionAuthorization(requesterOperation.authorizationToken);
            if (!admitted?.gitHubAppCloneSelection
                || admitted.gitHubAppCloneSelection.installationId !== selection.installationId
                || admitted.gitHubAppCloneSelection.repositoryId !== selection.repositoryId) {
                return reply.code(403).send({ ok: false, code: 'requester_unavailable' });
            }
            const target = await db.machine.findUnique({ where: { id: targetMachineId }, select: {
                id: true, managedResource: { select: { controllerMachineId: true } },
            } });
            if (!target || targetMachineId !== controllerMachineId
                && target.managedResource?.controllerMachineId !== controllerMachineId) {
                return reply.code(403).send({ ok: false, code: 'target_unavailable' });
            }
            const admission = await resolveMachineAdmission({ actorAccountId: requesterAccountId,
                machineId: targetMachineId, requiredRole: 'use' });
            if (admission.kind !== 'admitted') {
                return reply.code(403).send({ ok: false, code: 'target_unavailable' });
            }
            const issued = await issueGitHubAppCloneCredential({ ...selection, requesterAccountId,
                machineId: targetMachineId, signal: abort.signal,
                authentication: teamOperationAuthenticationFromSessionAccess(requesterAuthentication) });
            if (!issued.ok) {
                return reply.code(issued.code === 'github_credential_unavailable' ? 503 : 403).send(issued);
            }
            const plaintext = Buffer.from(JSON.stringify(issued.credential));
            try {
                const bundle = sealXWingBoxV1({
                    plaintext, recipientPublicKey, randomBytes, kem: await loadXWingDraft11(),
                    purpose: 'team-credential', context: new TextEncoder().encode(path),
                });
                return reply.send({ ok: true, sealedCredential: Buffer.from(bundle).toString('base64') });
            } finally {
                plaintext.fill(0);
            }
        } catch (error) {
            if (abort.signal.aborted) return reply;
            if (error instanceof PluginInstallationPublisherProofError) {
                return reply.code(403).send({ ok: false, code: 'requester_unavailable' });
            }
            throw error;
        } finally {
            request.raw.off('aborted', cancel);
            reply.raw.off('close', cancel);
        }
    });
}
