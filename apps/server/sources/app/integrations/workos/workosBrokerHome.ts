import {
    BROKER_JOBS_PATH_V1, BrokerJobSuccessV1Schema, type BrokerJobV1,
} from '@happier-dev/protocol/broker/brokerJobV1';
import { computeActionInputApprovalDigestV1 } from '@happier-dev/protocol/actions/actionInputApprovalDigestV1';
import type { JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import {
    TeamIdentityConnectionExternalReferenceV1Schema, type WorkosBrokerConnectionV1,
} from '@happier-dev/protocol/teams';
import { submitPrivateBrokerRequest } from '@/app/deployments/privateBroker/submitPrivateBrokerOperation';
import { resolveConfiguredPublicServerUrl, resolveEffectiveWebappBaseUrl } from '@/app/serverUrls/effectiveServerUrls';
import { oauthCallbackUrl } from '@/app/oauth/oauthCallbackUrl';

import { readWorkosBrokerHomeConfiguration } from './workosPlatform';

export function resolveWorkosBrokerConnection(
    env: NodeJS.ProcessEnv,
    teamId: string | null,
    externalReference: unknown,
    providerInstanceId?: string,
) {
    const platform = readWorkosBrokerHomeConfiguration(env)?.binding;
    const parsed = TeamIdentityConnectionExternalReferenceV1Schema.safeParse(externalReference);
    if (!platform || !parsed.success || parsed.data.kind !== 'workos_sso') return;
    const { organizationId, brokerOrganization } = parsed.data;
    const owner = teamId === null ? { kind: 'home' as const } : { kind: 'team' as const, teamId };
    const exactLink = brokerOrganization && brokerOrganization.organizationId === organizationId
        && (teamId !== null || brokerOrganization.entryDigest === brokerOrganization.operatorEntryDigest) ? brokerOrganization : undefined;
    if (organizationId !== null && !exactLink) return;
    const organization = exactLink ? { setupOperationId: exactLink.setupOperationId, organizationId: exactLink.organizationId } : null;
    const entryDigest = exactLink?.entryDigest ?? (teamId === null ? platform.entryDigest : undefined);
    const permission = teamId === null
        ? { permissionId: platform.permissionId, permissionDigest: platform.permissionDigest }
        : exactLink?.permission;
    const signInReturnUrl = providerInstanceId ? resolveWorkosBrokerSignInReturnUrl(env, providerInstanceId) : undefined;
    return {
        projection: { platform, owner, organization, entryDigest, operatorEntryDigest: exactLink?.operatorEntryDigest,
            signInReturnUrl, webappBaseUrl: resolveEffectiveWebappBaseUrl(env) } satisfies WorkosBrokerConnectionV1,
        binding: organization && entryDigest && permission ? {
            organization,
            permit: { v: 1 as const, homeId: platform.homeId, brokerId: platform.brokerId, owner, entryDigest, ...permission },
        } : undefined,
    };
}

export function resolveWorkosBrokerSignInReturnUrl(env: NodeJS.ProcessEnv, providerInstanceId: string): string | undefined {
    const publicServerUrl = resolveConfiguredPublicServerUrl(env);
    if (publicServerUrl && new URL(publicServerUrl).protocol === 'https:') return oauthCallbackUrl(publicServerUrl, providerInstanceId);
}

export type WorkosReadBinding = NonNullable<NonNullable<ReturnType<typeof resolveWorkosBrokerConnection>>['binding']>;

export function submitWorkosBrokerStandingRead(
    env: NodeJS.ProcessEnv,
    binding: WorkosReadBinding,
    actionId: BrokerJobV1['press']['request']['actionId'],
    input: Record<string, JsonValue> = {},
    signal: AbortSignal = new AbortController().signal,
) {
    return submitPrivateBrokerRequest(BROKER_JOBS_PATH_V1, {
        scopedRead: { ...binding.permit, actionId },
        input: { ...binding.organization, ...input },
    }, BrokerJobSuccessV1Schema, signal, env);
}

export function submitWorkosBrokerLinkPress(
    env: NodeJS.ProcessEnv,
    binding: WorkosReadBinding,
    accountId: string,
    actionId: BrokerJobV1['press']['request']['actionId'],
    selection: Record<string, JsonValue>,
    job: BrokerJobV1 | undefined,
) {
    if (!job) return;
    const { request } = job.press;
    if (request.requester.accountId !== accountId || request.schedulePermission
        || request.homeId !== binding.permit.homeId || request.brokerId !== binding.permit.brokerId
        || request.entries.length !== 1 || request.entries[0]?.entryDigest !== binding.permit.entryDigest
        || request.actionId !== actionId || request.inputDigest !== computeActionInputApprovalDigestV1(actionId, {
            owner: binding.permit.owner, ...binding.organization, ...selection,
        })) return;
    return submitPrivateBrokerRequest(BROKER_JOBS_PATH_V1, job, BrokerJobSuccessV1Schema, new AbortController().signal, env);
}
