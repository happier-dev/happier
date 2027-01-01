import { createHash } from 'node:crypto';

import { DESIGN_PLUGIN_ID, isDesignRenderAction, type DesignRenderActionId } from '@happier-dev/plugins-design/action-ids';
import type { DesignRenderEffects } from '@happier-dev/plugins-design/render-actions';
import type { JsonValue, PluginInvocationContext, PluginSourceCustodyV1 } from '@happier-dev/plugin-sdk';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import type { ActionExecutorContext } from '@happier-dev/protocol';
import { parseActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { artifactSavedByFromActionContextV1 } from '@happier-dev/protocol/artifacts/artifactBinaryV1';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';

import { createCredentialedAccountArtifactStore, type ArtifactRequestAuthorizationHeaders } from '@/api/artifacts/accountArtifactStore';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { resolveContributedActionRequesterHttpHeaders, resolveExternalActionServerRequestHeaders } from '@/api/externalActionExecutionAuthorization';
import { requireExternalActionHeaders } from '@/api/externalActionHeaderRefusal';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { configuration } from '@/configuration';
import { canUseLocalRuntimeAccount, projectRpcRequesterWorkAttribution } from '@/daemon/lifecycle/requesterWorkAttribution';
import { readRequesterAccountActionTransportContext } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import type { StoredCredentials } from '@/persistence';
import { readBundledDevelopmentPluginIdAtRoot } from '@/plugins/runtime/bundledActivationSource';
import { isServerProfileHomeIdentity, resolveAdmittedServerProfileHomeIdentityId } from '@/server/serverProfiles';
import { readActionPrincipalAccountId, readContributorClientActionRefusal } from '@/session/actions/actionPrincipalAccount';
import { decodeSessionMediaBase64 } from '@/session/media/base64';
import type { SessionImageMediaWriter } from '@/session/media/createSessionImageMediaWriter';

import { createMountedRenderReverseDispatcher } from '../automation/reverseDispatch';

export type DaemonDesignRenderRoute = (action: DesignRenderActionId, input: JsonValue,
    invocation: PluginInvocationContext, admitted?: ActionExecutorContext) => Promise<JsonValue>;

/** Bind only the committed bundled Design declaration, after ordinary contributed Action admission. */
export function bindDaemonDesignRenderAction(route: DaemonDesignRenderRoute, identity: Readonly<{
    pluginId: string; localId: string; sourceCustody: PluginSourceCustodyV1;
}>) {
    const { pluginId, localId, sourceCustody } = identity;
    if (pluginId !== DESIGN_PLUGIN_ID || !isDesignRenderAction(localId)) return undefined;
    const isBundled = sourceCustody.kind === 'bundled_first_party'
        || (sourceCustody.kind === 'development'
            && readBundledDevelopmentPluginIdAtRoot(sourceCustody.registeredRootId) === pluginId);
    if (!isBundled) return undefined;
    return (input: JsonValue, invocation: PluginInvocationContext, admitted?: ActionExecutorContext) =>
        route(localId, input, invocation, admitted);
}

function failure(code: string, message: string): never {
    throw new PluginError({ code, message });
}

export function createDaemonDesignRenderRoute(input: Readonly<{
    credentials: StoredCredentials;
    serverId: string;
    serverHttpBaseUrl: string;
    reverse: ReturnType<typeof createMountedRenderReverseDispatcher>;
    render: (frames: Parameters<DesignRenderEffects['render']>[0], signal: AbortSignal) => ReturnType<DesignRenderEffects['render']>;
    readSessionAccountId: (sessionId: string) => string | null;
    sessionImages: SessionImageMediaWriter;
}>): DaemonDesignRenderRoute {
    const installedAccountId = readAccountIdFromToken(input.credentials.token);
    return async (action, value, invocation, admitted) => {
        const signal = invocation.signal;
        const requesterAccountId = projectRpcRequesterWorkAttribution(admitted, admitted?.serverId ?? input.serverId)?.accountId
            ?? readActionPrincipalAccountId(admitted) ?? invocation.requesterAccount?.accountId;
        if (!requesterAccountId) failure('design_content_unavailable', 'The Design requester is unavailable.');
        const authorization = admitted?.externalActionExecutionAuthorization;
        const effectActionId = formatQualifiedPluginActionId({ pluginId: DESIGN_PLUGIN_ID, localId: action });
        const resolveAccount = async () => {
            if (authorization) {
                const requester = readRequesterAccountActionTransportContext(authorization);
                if (!requester) return null;
                const binding = requester.authorization.binding;
                if (binding.accountId !== requesterAccountId
                    || !await isServerProfileHomeIdentity(input.serverId, binding.serverIdentityId)
                    || !await requester.isCurrent()) return null;
                const headers = resolveContributedActionRequesterHttpHeaders({ authorization, effectActionId, authority: admitted?.authority });
                if (!headers) return null;
                return { credentials: requester.credentials, serverHttpBaseUrl: requester.serverHttpBaseUrl,
                    authorizationHeaders: async () => requireExternalActionHeaders(headers) };
            }
            if (requesterAccountId !== installedAccountId
                || !await canUseLocalRuntimeAccount({ ...admitted, signal }, installedAccountId, input.serverId)) return null;
            const authorizationHeaders: ArtifactRequestAuthorizationHeaders = async request => requireExternalActionHeaders(
                resolveExternalActionServerRequestHeaders({ ...request, context: admitted, effectActionId, daemonToken: input.credentials.token }));
            return { credentials: input.credentials, serverHttpBaseUrl: input.serverHttpBaseUrl, authorizationHeaders };
        };
        let account: ReturnType<typeof resolveAccount> | undefined;
        const withArtifacts = async <T>(use: (store: ReturnType<typeof createCredentialedAccountArtifactStore>,
            authorizationHeaders: ArtifactRequestAuthorizationHeaders) => Promise<T>) => {
            const custody = await (account ??= resolveAccount());
            if (!custody) return null;
            signal.throwIfAborted();
            return runWithServerHttpBaseUrl(custody.serverHttpBaseUrl, () =>
                use(createCredentialedAccountArtifactStore(custody.credentials), custody.authorizationHeaders));
        };
        let renderHome: Promise<string | null | undefined> | undefined;
        const requireRenderHome = async (target: Parameters<DesignRenderEffects['open']>[0]) => {
            const serverId = await (renderHome ??= resolveAdmittedServerProfileHomeIdentityId(input.serverId, target.ref.serverId));
            if (!serverId) failure('design_home_mismatch', 'The Design Artifact belongs to a different Home.');
            return serverId;
        };
        // The renderer loads with the first drawing, not with every daemon start.
        const { openRepoWorkOnDaemon, readWorkBreakpoints, runDesignRenderAction } = await import('@happier-dev/plugins-design/render-actions');
        return runDesignRenderAction(action, value, {
            requesterAccountId, signal,
            ...(invocation.surface === 'ui' && invocation.authority === 'present_user' && !invocation.session
                ? { inlineScreenshot: true } : {}),
            async reverse(request, clientId) {
                // A mount renders in the owner's open App; for a contributor's turn the daemon renders instead.
                if (readContributorClientActionRefusal(admitted)) return { v: 1, status: 'unavailable', reason: 'mount_unavailable' } as const;
                const { target } = request;
                const serverId = await requireRenderHome(target);
                const routed = serverId === target.ref.serverId ? request
                    : { ...request, target: { ...target, ref: { ...target.ref, serverId } } };
                return input.reverse({ request: routed, principalAccountId: requesterAccountId, clientId, signal });
            },
            async open(target) {
                await requireRenderHome(target);
                try {
                    const { bodyVersion, headerVersion: minimumHeaderVersion } = target.revision;
                    return await withArtifacts((store, authorizationHeaders) => store.readRevisionContent(
                        target.ref.artifactId, { bodyVersion, minimumHeaderVersion, signal, authorizationHeaders }));
                } catch (error) {
                    signal.throwIfAborted();
                    if (parseActionExecuteFailure(error)?.failureCause) throw error;
                    const code = error instanceof Error && 'code' in error && typeof error.code === 'string'
                        ? error.code : 'design_content_unavailable';
                    return failure(code === 'artifact_revision_unavailable' ? 'stale_renderer' : code,
                        'The exact Design snapshot is unavailable to this requester.');
                }
            },
            readBreakpoints: async opened => readWorkBreakpoints(invocation, await renderHome ?? admitted?.serverId ?? input.serverId, opened),
            openRepo: (ref, basis) => openRepoWorkOnDaemon(invocation, ref, basis),
            render: frames => input.render(frames, signal),
            async persist(pngBase64, ref, destination) {
                const png = decodeSessionMediaBase64(pngBase64, configuration.filesUploadMaxFileBytes);
                if (!png.success) failure(png.code, 'The rendered PNG could not be saved.');
                const sessionId = invocation.session?.id;
                if (sessionId && destination !== 'artifact') {
                    if (!invocation.invocationId || input.readSessionAccountId(sessionId) !== requesterAccountId) {
                        failure('design_screenshot_output_unavailable', 'This requester has no owned Session for the screenshot.');
                    }
                    const result = await input.sessionImages.write({ sessionId, captureId: invocation.invocationId, png: png.bytes });
                    if (!result.ok) failure(result.disabledReason ?? result.reason, 'The rendered PNG could not be saved.');
                    return { imageRef: result.media };
                }
                const artifact = await withArtifacts((store, authorizationHeaders) => store.create({
                    header: { title: 'Design screenshot', mime: 'image/png' },
                    savedBy: artifactSavedByFromActionContextV1({ ...admitted, runtimeAccountId: requesterAccountId }),
                    binary: { bytes: png.bytes, mime: 'image/png' }, signal, authorizationHeaders,
                }));
                if (!artifact) failure('design_screenshot_output_unavailable', 'The requester cannot save the screenshot as an Artifact.');
                return { artifactRef: { serverId: 'serverId' in ref ? ref.serverId : admitted?.serverId ?? input.serverId,
                    artifactId: artifact.artifactId, revision: artifact.revision },
                    digest: createHash('sha256').update(png.bytes).digest('hex'), byteSize: png.bytes.byteLength, mime: 'image/png' };
            },
        });
    };
}
