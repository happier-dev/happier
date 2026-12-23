import { bindHostedDeploymentBearer, createFetchPluginHttpRuntime, createProviderRedactionLease, mergeAbortSignals,
    redactPluginHttpResponse, redactPluginInvocationResultData, type HttpService } from '@happier-dev/cli-common/plugins/http';
import { readDeploymentTargetInspectionV1 } from '@happier-dev/deployments';
import { isPluginError } from '@happier-dev/cli-common/plugins/errors';
import { ActionExecuteFailureSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { XWING_DRAFT11_PUBLIC_KEY_BYTES } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import { DEPLOYMENT_BROKER_CREDENTIAL_SET_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { DEPLOYMENT_BROKER_CREDENTIAL_HTTP_PATH_V1, DeploymentBrokerCredentialResultV1Schema,
    DeploymentTargetHostedOptionsInputV1Schema, DeploymentTargetHostedOptionsResultV1Schema,
    type DeploymentTargetLinkResultV1Schema } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import type { DeploymentTargetLinkProviderContentV1 } from '@happier-dev/protocol/plugins/contributions/deploymentTargetRolesV1';
import { createDeploymentBrokerGrantResourceIdV1, DeploymentBrokerGrantPreparedScopeV1Schema, sealDeploymentBrokerGrantMutationV1,
    type DeploymentBrokerGrantMutationV1 } from '@happier-dev/protocol/deployments/deploymentBrokerGrantV1';
import { VERCEL_DEPLOYMENT_HOSTED_HTTP_SCOPE_V1, VERCEL_DEPLOYMENT_TARGET_KEY_V1 } from '@happier-dev/protocol/deployments/vercelDeploymentIdentityV1';
import { decodeCanonicalBase64UrlFixedLength } from '@happier-dev/protocol/machines/peer/mediation/strictBase64Url';
import { projectNativeJsonValueForTransport } from '@happier-dev/protocol/json/strictJsonValue';

import { getRandomBytes } from '@/platform/cryptoRandom';
import { randomUUID } from '@/platform/randomUUID';
import { homeDomainActionFailureFromDomainFailure } from '@/sync/api/home/homeDomainActions';
import { requestHomeDomain } from '@/sync/api/home/homeServerActionTransport';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { WorkflowActionError } from '@/sync/domains/workflows/workflowActionError';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { withInstalledAccountRecoverySigningSeed } from '@/sync/ops/actions/actionAccountAutomationArming';
import { enrollPlainInstalledBrokerSigningSeed, plainInstalledBrokerSignerKey } from '@/sync/ops/actions/plainInstalledBrokerSigner';
import type { AppConfig } from '@/sync/runtime/appConfig';
import { throwIfAborted } from '@/utils/runtime/abortSignals';
import { runtimeFetchManualResponse } from '@/utils/system/runtimeFetch';

import type { HostedDeploymentTargetOptionsInput } from './deploymentActions';

type Pin = NonNullable<AppConfig['happierCloudBrokerPin']>;
type LinkResult = ReturnType<typeof DeploymentTargetLinkResultV1Schema.parse>;
type LinkedAddress = Extract<LinkResult, { ok: true }>;

function refuse(code: string, rawDetails?: unknown): never {
    throw new WorkflowActionError({ rawCode: code, message: code, rawDetails });
}

/** Provider choices, Check and Link share a single installed review and credential. */
export function prepareInstalledVercelGrant(input: Readonly<{
    lifetime: ServerAccountScopeLifetime; projectSourceId: string; pin: Pin;
}>, token: string) {
    const { lifetime, pin, projectSourceId } = input;
    const controller = new AbortController();
    const publicKey = decodeCanonicalBase64UrlFixedLength(pin.wrappingKey.publicKey, XWING_DRAFT11_PUBLIC_KEY_BYTES);
    if (!publicKey) return refuse('broker_signer_unavailable');

    const credential = { resourceId: createDeploymentBrokerGrantResourceIdV1(randomUUID()), resourceRevision: 1 };
    const redaction = createProviderRedactionLease({ values: [token] });
    const requestKey = randomUUID();
    let linked: LinkedAddress | null = null;
    let checked: Readonly<{ provider: DeploymentTargetLinkProviderContentV1; grantScope: ReturnType<typeof DeploymentBrokerGrantPreparedScopeV1Schema.parse> }> | null = null;
    let signed: DeploymentBrokerGrantMutationV1 | null = null;
    const clearToken = () => { token = ''; redaction.close(); };
    const transport = createFetchPluginHttpRuntime(runtimeFetchManualResponse);
    const http: Pick<HttpService, 'request'> = {
        async request(request, options) {
            if (request.method !== 'GET' || !token || !lifetime.isCurrent()) return refuse('broker_signer_unavailable');
            const scoped = bindHostedDeploymentBearer(request, VERCEL_DEPLOYMENT_HOSTED_HTTP_SCOPE_V1, token);
            const redact = redaction.snapshotRedactor();
            const result = await transport.request(scoped, options);
            return redactPluginHttpResponse(result, redact);
        },
    };

    async function readProvider<T>(signal: AbortSignal | undefined, read: (io: {
        http: Pick<HttpService, 'request'>; signal: AbortSignal; now(): number;
    }) => Promise<T>): Promise<T> {
        const scope = mergeAbortSignals([signal, controller.signal]);
        const activeSignal = scope.signal ?? controller.signal;
        const redact = redaction.snapshotRedactor();
        try {
            throwIfAborted(activeSignal);
            return await read({ http, signal: activeSignal, now: Date.now });
        } catch (error) {
            if (isPluginError(error)) {
                const code = redact(error.code);
                return refuse(code, error.details === undefined ? undefined : redactPluginInvocationResultData(error.details, redact));
            }
            throw error;
        } finally {
            scope.dispose();
        }
    }

    function dispose() {
        controller.abort();
        clearToken();
        signed = null;
    }
    const retirement = lifetime.onRetire(dispose);

    return {
        credential,
        dispose() { retirement.dispose(); dispose(); },
        readOptions(options: HostedDeploymentTargetOptionsInput, { signal }: Readonly<{ signal?: AbortSignal }>) {
            return readProvider(signal, async io => {
                const { readVercelHostedTargetOptions } = await import('@happier-dev/plugins-deploy-vercel/hosted');
                const request = DeploymentTargetHostedOptionsInputV1Schema.parse(projectNativeJsonValueForTransport(options));
                return DeploymentTargetHostedOptionsResultV1Schema.parse(await readVercelHostedTargetOptions(request, io));
            });
        },
        check(draft: unknown) {
            if (linked) return Promise.reject(new WorkflowActionError({
                rawCode: 'deployment_conflict', message: 'deployment_conflict',
            }));
            checked = null;
            return readProvider(undefined, async io => {
                const { runVercelHostedDeployment } = await import('@happier-dev/plugins-deploy-vercel/hosted');
                const result = readDeploymentTargetInspectionV1(await runVercelHostedDeployment('inspect', projectNativeJsonValueForTransport(draft), io));
                if ('errorCode' in result) return refuse(result.errorCode, result.details);
                if (result.kind === 'ready') {
                    const { provider } = result;
                    const scope = DeploymentBrokerGrantPreparedScopeV1Schema.safeParse({
                        projectSourceId, targetKey: VERCEL_DEPLOYMENT_TARGET_KEY_V1,
                        providerIdentity: provider.providerIdentity, providerEnvironment: provider.providerEnvironment,
                        repository: provider.repositoryAccess?.repository, gitSource: provider.preparedNative?.gitSource,
                        branch: provider.preparedNative?.gitBranch, operations: ['deploy'],
                    });
                    if (!scope.success) return refuse('deployment_content_unavailable');
                    checked = { provider, grantScope: scope.data };
                }
                return result;
            });
        },
        async link(send: (key: string, signal: AbortSignal) => Promise<LinkResult>,
            provider: DeploymentTargetLinkProviderContentV1, signal?: AbortSignal): Promise<LinkResult> {
            const scope = mergeAbortSignals([signal, controller.signal]);
            const activeSignal = scope.signal ?? controller.signal;
            try {
                throwIfAborted(activeSignal);
                if (checked?.provider !== provider) return refuse('deployment_conflict');
                const { grantScope } = checked;
                const account = await captureLazyActionAccountContext(lifetime.scope.serverId, activeSignal, undefined, lifetime.scope);
                try {
                    const { accountId, serverIdentityId, credentialAuthorityKind } = account;
                    if (serverIdentityId !== pin.homeId || credentialAuthorityKind !== 'account' || !lifetime.isCurrent()) {
                        return refuse('broker_signer_unavailable');
                    }
                    const link = linked ?? await send(requestKey, activeSignal);
                    if (!link.ok) return link;
                    linked = link;
                    if (!signed) {
                        if (!token) return refuse('broker_signer_unavailable');
                        const grant = { ...grantScope, environmentId: link.environmentId, targetLinkId: link.targetLinkId };
                        const seal = (signingSeed: Uint8Array) => sealDeploymentBrokerGrantMutationV1({
                            operation: 'grant.enroll', credential: token, signingSeed, randomBytes: getRandomBytes,
                            key: { keyId: pin.wrappingKey.keyId, publicKey }, grant,
                            binding: { homeId: pin.homeId, brokerId: pin.brokerId, accountId,
                                tenantId: accountId, projectId: projectSourceId, ...credential },
                        });
                        if (await account.resolveAccountMode(activeSignal) === 'plain') {
                            const key = await plainInstalledBrokerSignerKey(pin.homeId, accountId);
                            const seed = await enrollPlainInstalledBrokerSigningSeed(key, activeSignal);
                            try {
                                account.assertCurrent();
                                signed = await seal(seed);
                            } finally {
                                seed.fill(0);
                            }
                        } else {
                            signed = await withInstalledAccountRecoverySigningSeed({
                                homeId: pin.homeId, accountId, credentials: account.credentials,
                                isCurrent: () => lifetime.isCurrent() && !activeSignal.aborted,
                            }, seal);
                        }
                        if (!signed) return refuse('broker_signer_unavailable');
                        clearToken();
                    }
                    account.assertCurrent();
                    throwIfAborted(activeSignal);
                    const answer = await requestHomeDomain({ scope: lifetime.scope, requestAuthority: account,
                        path: DEPLOYMENT_BROKER_CREDENTIAL_HTTP_PATH_V1, method: 'POST', effect: 'write', signal: activeSignal,
                        schema: DeploymentBrokerCredentialResultV1Schema, errorSchema: ActionExecuteFailureSchema.shape.errorCode, input: signed });
                    if (!answer.ok) {
                        const failure = homeDomainActionFailureFromDomainFailure(DEPLOYMENT_BROKER_CREDENTIAL_SET_ACTION_ID_V1, answer.failure);
                        throw new WorkflowActionError({ rawCode: failure.errorCode ?? null, message: failure.error,
                            rawDetails: failure.details, actionFailure: failure });
                    }
                    return link;
                } finally {
                    account.dispose();
                }
            } finally {
                scope.dispose();
            }
        },
    };
}

export type InstalledVercelGrant = ReturnType<typeof prepareInstalledVercelGrant>;
