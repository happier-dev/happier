import { randomBytes } from 'node:crypto';
import { decodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { deriveBoxSecretKeyFromSeed, openBoxBundleWithSecretKey } from '@happier-dev/protocol/crypto/boxBundle';
import {
    GITHUB_APP_CLONE_CREDENTIAL_PATH_V1,
    GitHubAppCloneCredentialRequestV1Schema,
    GitHubAppCloneCredentialResponseV1Schema,
    GitHubAppCloneCredentialV1Schema,
    type GitHubAppCloneCredentialRefusalV1,
    type GitHubAppCloneCredentialV1,
    type GitHubAppCloneSelectionV1,
} from '@happier-dev/protocol/identity/githubApps';
import { PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1,
    type PluginInstallationPublisherRequesterOperationV1 } from '@happier-dev/protocol/plugins/installations/manifests';
import { projectExternalActionGitHubAppCloneSelectionV1,
    type ExternalActionExecutionAuthorizationV1 } from '@happier-dev/protocol/actions/externalActionApi';
import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { OpenProjectInputV1 } from '@happier-dev/protocol/projects/openProjectV1';

import axios from '@/api/client/credentialAxios';
import { projectExternalActionIssuerFailure } from '@/api/externalActionIssuerRefusal';
import { resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { readCredentialEpochFromToken } from '@/cloud/decodeJwtPayload';
import { configuration } from '@/configuration';
import { readCurrentMachineInstallation, type CurrentMachineInstallation } from '@/daemon/identity/currentMachineInstallation';
import { readStoredCredentials, type StoredCredentials } from '@/persistence';
import { signPluginInstallationPublisherHeader } from '@/plugins/installations/publisherProof';

/** A finite Home issue and local open; the clear credential never enters the target command or request. */
export async function readGitHubAppCloneCredential(input: Readonly<{
    serverHttpBaseUrl: string;
    custodyToken: string;
    installation: CurrentMachineInstallation;
    selection: GitHubAppCloneSelectionV1;
    targetMachineId: string;
    requesterOperation: PluginInstallationPublisherRequesterOperationV1;
    signal: AbortSignal;
}>): Promise<Readonly<{ ok: true; credential: GitHubAppCloneCredentialV1 }>
    | Readonly<{ ok: false; code: GitHubAppCloneCredentialRefusalV1 }>> {
    input.signal.throwIfAborted();
    const { machineId, identity } = input.installation;
    const body = GitHubAppCloneCredentialRequestV1Schema.safeParse({
        selection: input.selection, controllerMachineId: machineId, targetMachineId: input.targetMachineId,
        requesterOperation: input.requesterOperation,
    });
    if (!body.success) return { ok: false, code: 'invalid_request' };
    let response: unknown;
    try {
        const path = GITHUB_APP_CLONE_CREDENTIAL_PATH_V1;
        const publisher = signPluginInstallationPublisherHeader({ identity, machineId, path, body: body.data });
        const result = await axios.post(`${input.serverHttpBaseUrl}${path}`, body.data, {
            headers: { Authorization: `Bearer ${input.custodyToken}`,
                [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]: publisher },
            maxRedirects: 0, timeout: configuration.sessionControlHttpTimeoutMs, signal: input.signal,
            validateStatus: status => status === 200 || status === 400 || status === 403 || status === 404 || status === 503,
        });
        response = result.data;
    } catch {
        input.signal.throwIfAborted();
        return { ok: false, code: 'github_credential_unavailable' };
    }
    input.signal.throwIfAborted();
    const parsed = GitHubAppCloneCredentialResponseV1Schema.safeParse(response);
    if (!parsed.success) return { ok: false, code: 'github_credential_unavailable' };
    if (!parsed.data.ok) return parsed.data;
    try {
        const seed = decodeBase64(identity.privateKey, 'base64url');
        const secret = deriveBoxSecretKeyFromSeed(seed.subarray(0, 32));
        seed.fill(0);
        const clear = (() => {
            try { return openBoxBundleWithSecretKey({ bundle: decodeBase64(parsed.data.sealedCredential, 'base64'),
                recipientSecretKey: secret }); }
            finally { secret.fill(0); }
        })();
        if (!clear) return { ok: false, code: 'github_credential_unavailable' };
        try {
            const credential = GitHubAppCloneCredentialV1Schema.parse(JSON.parse(new TextDecoder().decode(clear)));
            return credential.expiresAtMs > Date.now() ? { ok: true, credential }
                : { ok: false, code: 'github_credential_unavailable' };
        } finally { clear.fill(0); }
    } catch {
        return { ok: false, code: 'github_credential_unavailable' };
    }
}

/**
 * A Workflow Run opens its repository without a Session start or Project Open to show Home.
 * Home admits this one clone for the Run's own requester instead, and decides their repository access.
 */
export async function admitRunRepositoryOpen(input: Readonly<{
    credentials: StoredCredentials;
    requesterAccountId: string;
    runId: string;
    serverIdentityId: string;
    project: OpenProjectInputV1;
    signal: AbortSignal;
}>): Promise<Readonly<{ ok: true; authorization: ExternalActionExecutionAuthorizationV1 }> | ActionExecuteFailure> {
    const { token } = input.credentials;
    const tokenEpochHint = readCredentialEpochFromToken(token);
    const installation = await readCurrentMachineInstallation();
    if (tokenEpochHint === null || !installation) return { ok: false, errorCode: 'requester_unavailable', error: 'requester_unavailable' };
    const serverHttpBaseUrl = resolveServerHttpBaseUrl();
    const [{ readAccountEncryptionModeFromCurrentness }, { prepareExternalActionRequesterAccountAuthorizationResult }] = await Promise.all([
        import('@/api/client/accountEncryptionMode'), import('@/api/externalActionExecutionAuthorization')]);
    const accountEncryptionMode = await readAccountEncryptionModeFromCurrentness({
        token, credentials: input.credentials, serverBaseUrl: serverHttpBaseUrl, signal: input.signal });
    const { machineId, identity } = installation;
    const issued = await prepareExternalActionRequesterAccountAuthorizationResult({
        actionId: 'projects.open', input: input.project, requestId: input.runId,
        target: { kind: 'machine', machineId }, machineId, accountId: input.requesterAccountId, accountEncryptionMode,
        token, tokenEpochHint, authorityCeiling: 'account_automation',
        // Only Home reads the signed selection; nobody opens this request, so it needs no Account key.
        ...(accountEncryptionMode === 'e2ee' ? { actionCrypto: { writePolicy: 'invocation' as const,
            material: { type: 'dataKey' as const, machineKey: new Uint8Array(randomBytes(32)) } } } : {}),
        serverId: input.serverIdentityId, serverIdentityId: input.serverIdentityId, serverHttpBaseUrl,
        installationId: identity.installationId, privateKey: identity.privateKey, signal: input.signal,
    });
    input.signal.throwIfAborted();
    return 'authorization' in issued ? { ok: true, authorization: issued.authorization }
        : projectExternalActionIssuerFailure(issued, 'requester_unavailable');
}

/** Controller custody and the original Action proof are required for an App clone. */
export async function acquireGitHubAppCloneToken(input: Readonly<{
    selection: GitHubAppCloneSelectionV1;
    admittedAction?: Readonly<{ authorization: ExternalActionExecutionAuthorizationV1; input: unknown }>;
    signal: AbortSignal;
}>): Promise<string> {
    const admitted = input.admittedAction;
    const projected = admitted && projectExternalActionGitHubAppCloneSelectionV1(
        admitted.authorization.binding.actionId, admitted.input);
    const bound = admitted?.authorization.binding.gitHubAppCloneSelection;
    if (!admitted || !projected || !bound || projected.installationId !== input.selection.installationId
        || projected.repositoryId !== input.selection.repositoryId
        || bound.installationId !== projected.installationId || bound.repositoryId !== projected.repositoryId) {
        throw Object.assign(new Error('GitHub App clone requires matching admitted requester proof'),
        { code: 'requester_unavailable' as const });
    }
    const requesterOperation = { authorizationToken: admitted.authorization.token,
        requestId: admitted.authorization.binding.requestId };
    const [installation, custody] = await Promise.all([readCurrentMachineInstallation(), readStoredCredentials()]);
    if (!installation || !custody) throw Object.assign(new Error('Controller credential custody is unavailable'),
        { code: 'github_credential_unavailable' as const });
    const result = await readGitHubAppCloneCredential({ serverHttpBaseUrl: resolveServerHttpBaseUrl(),
        custodyToken: custody.token, installation, selection: input.selection,
        targetMachineId: installation.machineId, requesterOperation, signal: input.signal });
    if (!result.ok) throw Object.assign(new Error(result.code === 'github_account_access_required'
        ? 'Connect a GitHub account that can read this repository.'
        : result.code === 'github_credential_unavailable' ? 'GitHub did not answer. Try again.'
            : 'GitHub App clone credential unavailable'), { code: result.code });
    return result.credential.token;
}
