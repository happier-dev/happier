import { decodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { deriveBoxSecretKeyFromSeed, openBoxBundleWithSecretKey } from '@happier-dev/protocol/crypto/boxBundle';
import { CONVERSATION_CORE_PLUGIN_ID_V1 } from '@happier-dev/channels-protocol/v1';
import {
    GITHUB_CHANNEL_ACTION_IDS,
    GITHUB_CHANNEL_REPOSITORY_CREDENTIAL_PATH_V1,
    GITHUB_WEBHOOK_ACTION_ID,
    GITHUB_WEBHOOK_COMMENT_PERMISSION_ACTION_ID,
    GitHubChannelRepositoryCredentialRequestV1Schema,
    GitHubChannelRepositoryCredentialResponseV1Schema,
    GitHubChannelRepositoryCredentialV1Schema,
    type GitHubChannelRepositoryCredentialRefusalV1,
    type GitHubChannelRepositoryCredentialSelectionV1,
    type GitHubChannelRepositoryCredentialV1,
    type OpenGitHubChannelRepositoryCredential,
} from '@happier-dev/protocol/identity/githubApps';
import { GITHUB_APP_WEBHOOK_CONTRIBUTION_V1 } from '@happier-dev/protocol/plugins/contributions/webhooks';
import {
    PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1,
    type PluginInstallationPublisherRequesterOperationV1,
} from '@happier-dev/protocol/plugins/installations/manifests';
import type { PluginMachineMaterializationRefV1 } from '@happier-dev/protocol/plugins/availability/materializationRefV1';

import axios from '@/api/client/credentialAxios';
import { resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { configuration } from '@/configuration';
import { readCurrentMachineInstallation, type CurrentMachineInstallation } from '@/daemon/identity/currentMachineInstallation';
import { readStoredCredentials } from '@/persistence';
import { signPluginInstallationPublisherHeader } from '@/plugins/installations/publisherProof';
import type { PluginInvocationServicesSeed } from '@/plugins/runtime/invocation/services/types';

const githubPluginId = GITHUB_APP_WEBHOOK_CONTRIBUTION_V1.pluginId;
const channelActionIds = new Set<string>(Object.values(GITHUB_CHANNEL_ACTION_IDS));

/** Supplies the broker only to the exact GitHub Action admitted by the Channels host. */
export function bindGitHubChannelRepositoryCredential(seed: PluginInvocationServicesSeed): OpenGitHubChannelRepositoryCredential | undefined {
    const caller = seed.caller;
    if (seed.plugin.id !== githubPluginId || seed.surface !== 'plugin' || caller?.kind !== 'plugin') return undefined;
    const channelOperation = caller.pluginId === CONVERSATION_CORE_PLUGIN_ID_V1 && channelActionIds.has(seed.contribution.id);
    const webhookPermission = caller.pluginId === githubPluginId && caller.contribution.id === GITHUB_WEBHOOK_ACTION_ID
        && seed.contribution.id === GITHUB_WEBHOOK_COMMENT_PERMISSION_ACTION_ID;
    if (!channelOperation && !webhookPermission) return undefined;
    const serverHttpBaseUrl = resolveServerHttpBaseUrl();
    const authorization = seed.approvalContext?.externalActionExecutionAuthorization
        ?? seed.externalActionContext?.externalActionExecutionAuthorization;
    return async (selection, signal) => {
        signal.throwIfAborted();
        const materialization = seed.resolveCurrentPluginMaterializationRef?.();
        if (!materialization || !seed.isOccurrenceCurrent()) return { ok: false, code: 'publisher_unavailable' };
        const [installation, custody] = await Promise.all([readCurrentMachineInstallation(), readStoredCredentials()]);
        signal.throwIfAborted();
        if (!installation || !custody || !seed.isOccurrenceCurrent() || materialization.machineId !== installation.machineId) {
            return { ok: false, code: 'publisher_unavailable' };
        }
        const requester = seed.requesterAccount;
        const admission = requester?.machineAdmission;
        if (!authorization && (admission?.actorAccountId !== admission?.custodianAccountId
            || (requester && requester.credentials.token !== custody.token))) {
            return { ok: false, code: 'publisher_unavailable' };
        }
        return readGitHubChannelRepositoryCredential({
            serverHttpBaseUrl, custodyToken: custody.token, installation, selection, materialization, signal,
            ...(authorization ? { requesterOperation: {
                requestId: authorization.binding.requestId, authorizationToken: authorization.token,
            } } : {}),
        });
    };
}

/** The daemon signs and opens the same finite Home hop with its installation identity. */
export async function readGitHubChannelRepositoryCredential(input: Readonly<{
    serverHttpBaseUrl: string;
    custodyToken: string;
    installation: CurrentMachineInstallation;
    selection: GitHubChannelRepositoryCredentialSelectionV1;
    materialization: PluginMachineMaterializationRefV1;
    requesterOperation?: PluginInstallationPublisherRequesterOperationV1;
    signal: AbortSignal;
}>): Promise<Readonly<{ ok: true; credential: GitHubChannelRepositoryCredentialV1 }>
    | Readonly<{ ok: false; code: GitHubChannelRepositoryCredentialRefusalV1 }>> {
    input.signal.throwIfAborted();
    const { machineId, identity } = input.installation;
    if (input.materialization.machineId !== machineId) return { ok: false, code: 'publisher_unavailable' };
    const body = GitHubChannelRepositoryCredentialRequestV1Schema.safeParse({
        selection: input.selection, materialization: input.materialization,
        ...(input.requesterOperation ? { requesterOperation: input.requesterOperation } : {}),
    });
    if (!body.success) return { ok: false, code: 'invalid_request' };
    const path = GITHUB_CHANNEL_REPOSITORY_CREDENTIAL_PATH_V1;
    let response: unknown;
    try {
        const publisher = signPluginInstallationPublisherHeader({ identity, machineId, path, body: body.data });
        const result = await axios.post(`${input.serverHttpBaseUrl}${path}`, body.data, {
            headers: { Authorization: `Bearer ${input.custodyToken}`, [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]: publisher },
            maxRedirects: 0,
            timeout: configuration.sessionControlHttpTimeoutMs,
            signal: input.signal,
            validateStatus: status => status === 200 || status === 400 || status === 403 || status === 404 || status === 503,
        });
        response = result.data;
    } catch {
        input.signal.throwIfAborted();
        return { ok: false, code: 'github_credential_unavailable' };
    }
    input.signal.throwIfAborted();
    const parsed = GitHubChannelRepositoryCredentialResponseV1Schema.safeParse(response);
    if (!parsed.success) return { ok: false, code: 'github_credential_unavailable' };
    if (!parsed.data.ok) return parsed.data;
    const { sealedCredential } = parsed.data;
    try {
        const seed = decodeBase64(identity.privateKey, 'base64url');
        const secret = deriveBoxSecretKeyFromSeed(seed.subarray(0, 32));
        seed.fill(0);
        const clear = (() => {
            try {
                return openBoxBundleWithSecretKey({
                    bundle: decodeBase64(sealedCredential, 'base64'),
                    recipientSecretKey: secret,
                });
            } finally { secret.fill(0); }
        })();
        if (!clear) return { ok: false, code: 'publisher_unavailable' };
        try {
            const credential = GitHubChannelRepositoryCredentialV1Schema.parse(JSON.parse(new TextDecoder().decode(clear)));
            if (credential.expiresAtMs <= Date.now()) return { ok: false, code: 'github_credential_unavailable' };
            return { ok: true, credential };
        } finally { clear.fill(0); }
    } catch {
        return { ok: false, code: 'github_credential_unavailable' };
    }
}
