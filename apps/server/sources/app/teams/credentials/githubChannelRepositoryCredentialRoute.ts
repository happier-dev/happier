import { randomBytes } from 'node:crypto';

import { sealXWingBoxV1 } from '@happier-dev/protocol/crypto/xWingBoxV1';
import { loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import { CONVERSATION_CORE_PLUGIN_ID_V1, CONVERSATION_MANAGEMENT_ACTION_IDS_V1 } from '@happier-dev/protocol/actions/channelManagementActionIdsV1';
import { parseQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import {
    GITHUB_CHANNEL_REPOSITORY_CREDENTIAL_PATH_V1,
    GitHubChannelRepositoryCredentialRequestV1Schema,
    GitHubChannelRepositoryCredentialResponseV1Schema,
} from '@happier-dev/protocol/identity/githubApps';
import { GITHUB_APP_WEBHOOK_CONTRIBUTION_V1 } from '@happier-dev/protocol/plugins/contributions/webhooks';

import type { Fastify } from '@/app/api/types';
import { createServerFeatureGatePreHandler } from '@/app/features/catalog/serverFeatureGate';
import { issueGitHubChannelRepositoryCredential } from '@/app/integrations/github/githubManagedAppLifecycle';
import { authenticateCurrentPluginMaterializationCallerV1 } from '@/app/plugins/availability/callerMaterialization';
import { PluginInstallationPublisherProofError, verifyPluginInstallationPublisherHeader } from '@/app/plugins/installations/publisherProof';

const channelEffects = new Set<string>([
    CONVERSATION_MANAGEMENT_ACTION_IDS_V1.connectionPrepare, CONVERSATION_MANAGEMENT_ACTION_IDS_V1.connectionCreate,
    CONVERSATION_MANAGEMENT_ACTION_IDS_V1.connectionTransfer, CONVERSATION_MANAGEMENT_ACTION_IDS_V1.connectionUpdate,
    CONVERSATION_MANAGEMENT_ACTION_IDS_V1.connectionRetest, CONVERSATION_MANAGEMENT_ACTION_IDS_V1.connectionPollRetry,
    CONVERSATION_MANAGEMENT_ACTION_IDS_V1.connectionSetupRemediate, CONVERSATION_MANAGEMENT_ACTION_IDS_V1.conversationStart,
    CONVERSATION_MANAGEMENT_ACTION_IDS_V1.bindingResolve, CONVERSATION_MANAGEMENT_ACTION_IDS_V1.bindingCreate,
    CONVERSATION_MANAGEMENT_ACTION_IDS_V1.bindingUpdate, CONVERSATION_MANAGEMENT_ACTION_IDS_V1.deliveryResolve,
    CONVERSATION_MANAGEMENT_ACTION_IDS_V1.ingressRetry,
]);

export function registerGitHubChannelRepositoryCredentialRoute(app: Fastify, env: NodeJS.ProcessEnv): void {
    const path = GITHUB_CHANNEL_REPOSITORY_CREDENTIAL_PATH_V1;
    const response = GitHubChannelRepositoryCredentialResponseV1Schema;
    app.post(path, {
        attachValidation: true,
        config: { allowLegacyHomeToken: false },
        preHandler: [app.authenticate, createServerFeatureGatePreHandler('plugins.githubChannelsApp', env,
            { ok: false, code: 'github_channels_app_disabled' })],
        schema: { body: GitHubChannelRepositoryCredentialRequestV1Schema, response: {
            200: response, 400: response, 403: response, 404: response, 503: response,
        } },
    }, async (request, reply) => {
        reply.header('Cache-Control', 'no-store');
        const parsed = GitHubChannelRepositoryCredentialRequestV1Schema.safeParse(request.body);
        if (!parsed.success) return reply.code(400).send({ ok: false, code: 'invalid_request' });
        const { selection, materialization, requesterOperation } = parsed.data;
        if (request.sessionRuntimePrincipal || materialization.pluginId !== GITHUB_APP_WEBHOOK_CONTRIBUTION_V1.pluginId) {
            return reply.code(403).send({ ok: false, code: 'publisher_unavailable' });
        }

        let recipientPublicKey: Uint8Array | undefined;
        const abort = new AbortController();
        const cancel = () => abort.abort();
        request.raw.once('aborted', cancel);
        reply.raw.once('close', cancel);
        try {
            const publisher = await verifyPluginInstallationPublisherHeader({
                accountId: request.userId, expectedMachineId: materialization.machineId, path, request,
                required: true, requesterOperation,
                allowsRequesterAdmittedAction(actionId) {
                    const action = parseQualifiedPluginActionId(actionId);
                    return action?.pluginId === CONVERSATION_CORE_PLUGIN_ID_V1 && channelEffects.has(action.localId);
                },
                onVerifiedInstallationXWingPublicKey: key => { recipientPublicKey = key; },
            });
            const caller = publisher && await authenticateCurrentPluginMaterializationCallerV1({
                accountId: request.userId, caller: materialization, publisher,
            });
            if (!caller || !publisher || !recipientPublicKey) {
                return reply.code(403).send({ ok: false, code: 'publisher_unavailable' });
            }
            const issued = await issueGitHubChannelRepositoryCredential({
                ...selection, requesterAccountId: publisher.requesterOperation?.accountId ?? caller.accountId,
                machineId: caller.authoritySource.machineId, signal: abort.signal,
            });
            if (!issued.ok) {
                const status = issued.code === 'github_credential_unavailable' ? 503 : 403;
                return reply.code(status).send(issued);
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
                return reply.code(403).send({ ok: false, code: 'publisher_unavailable' });
            }
            return reply.code(503).send({ ok: false, code: 'github_credential_unavailable' });
        } finally {
            request.raw.off('aborted', cancel);
            reply.raw.off('close', cancel);
        }
    });
}
