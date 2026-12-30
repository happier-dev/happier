import type { ManagedGitHubAppBrokerReferenceV1 } from '@happier-dev/protocol/identity/githubApps';
import {
    createGitHubAppBrokerSignInSettingsV1, GITHUB_APP_BROKER_ACTIONS_V1,
} from '@happier-dev/protocol/identity/githubApps';
import { BROKER_JOBS_PATH_V1, BrokerJobSuccessV1Schema } from '@happier-dev/protocol/broker/brokerJobV1';

import type { PrivateBrokerStandingRead } from '@/app/deployments/privateBroker/privateBrokerStandingRead';
import {
    readHomeBrokerSignIn, startHomeBrokerSignIn, submitPrivateBrokerRequestWithStatus,
} from '@/app/deployments/privateBroker/submitPrivateBrokerOperation';
import type { OutboundIdentityNetworkPolicy } from '@/app/net/outboundIdentityNetworkPolicy';
import type { OAuthFlowProvider } from '@/app/oauth/providers/types';

import * as installationClient from './githubAppInstallationClient';
import * as directoryClient from './githubDirectoryAdapter';
import { classifyGitHubDirectoryRequestFailure, GitHubDirectoryRequestError } from './githubDirectoryAdapter';
import type { GitHubAppInstallationEvidenceV1, GitHubAppRegistrationSecretsV1 } from './githubManagedApp';
import {
    GITHUB_SCOPED_APP_READS, type GitHubScopedAppRead, type GitHubScopedAppReadInput, type GitHubScopedAppReadOutput,
} from './githubScopedAppReads';

/** This Home holds the App's key, or it holds the signed permission to ask the private credential service. */
export type GitHubAppAccess =
    | Readonly<{ privateKey: string; broker?: never }>
    | Readonly<{ broker: ManagedGitHubAppBrokerReferenceV1; privateKey?: never }>;

export function readGitHubAppAccess(secrets: GitHubAppRegistrationSecretsV1): GitHubAppAccess | null {
    if (secrets.broker) return { broker: secrets.broker.reference };
    return secrets.privateKey ? { privateKey: secrets.privateKey } : null;
}

/** What signs a person in through this App: its client secret here, or the sign-in the credential service runs. */
export function readGitHubAppUserSignIn(secrets: GitHubAppRegistrationSecretsV1, input: Readonly<{
    purpose: 'managed-identity' | 'shared-installation'; githubHost: string; returnUrl: string;
}>) {
    if (secrets.broker) return { brokerSignIn: createGitHubAppBrokerSignIn(secrets.broker.reference, input) };
    return secrets.clientSecret ? { clientSecret: secrets.clientSecret } : null;
}

type HomeRequest<T> = Omit<T, 'privateKey' | 'networkPolicy' | 'fetch'>
    & Readonly<{ networkPolicy: OutboundIdentityNetworkPolicy }> & GitHubAppAccess;

export async function readGitHubScopedApp<K extends GitHubScopedAppRead>(
    broker: ManagedGitHubAppBrokerReferenceV1, read: K, input: GitHubScopedAppReadInput<K>, signal?: AbortSignal,
): Promise<GitHubScopedAppReadOutput<K>> {
    const { actionId, output } = GITHUB_SCOPED_APP_READS[read];
    const { status, body } = await submitPrivateBrokerRequestWithStatus(BROKER_JOBS_PATH_V1,
        { scopedRead: { ...broker, actionId }, input } satisfies PrivateBrokerStandingRead,
        BrokerJobSuccessV1Schema, signal ?? new AbortController().signal);
    if (!body.ok) {
        const unreachable = status === 503 || body.errorCode === 'broker_operation_outcome_uncertain';
        throw new GitHubDirectoryRequestError({ ok: false, code: unreachable ? 'upstream_unavailable' : 'installation_unavailable' },
            body.errorCode);
    }
    const parsed = output.safeParse(body.result);
    if (!parsed.success) throw new GitHubDirectoryRequestError({ ok: false, code: 'malformed_response' });
    return parsed.data as GitHubScopedAppReadOutput<K>;
}

export async function readGitHubAppInstallationEvidence(
    params: HomeRequest<Parameters<typeof installationClient.readGitHubAppInstallationEvidence>[0]>,
): Promise<GitHubAppInstallationEvidenceV1 | null> {
    if (!params.broker) return installationClient.readGitHubAppInstallationEvidence(params);
    const read = await readGitHubScopedApp(params.broker, 'verifyInstallation',
        { githubInstallationId: String(params.githubInstallationId) }, params.signal);
    if (!read.ok) throw new GitHubDirectoryRequestError(read);
    return read.evidence && {
        ...read.evidence, githubAppId: BigInt(read.evidence.githubAppId),
        githubInstallationId: BigInt(read.evidence.githubInstallationId),
        githubOrganizationId: BigInt(read.evidence.githubOrganizationId),
    };
}

export async function readGitHubRepositoryInstallation(
    params: HomeRequest<Parameters<typeof installationClient.readGitHubRepositoryInstallation>[0]>,
): Promise<installationClient.GitHubRepositoryInstallationResult> {
    if (!params.broker) return installationClient.readGitHubRepositoryInstallation(params);
    const found = await readGitHubScopedApp(params.broker, 'repositoryInstallation', { repository: params.repository }, params.signal)
        .catch(() => ({ status: 'unavailable' as const }));
    return found.status !== 'installed' ? found : { ...found, githubInstallationId: BigInt(found.githubInstallationId),
        account: { ...found.account, id: BigInt(found.account.id) } };
}

type MemberRequest = HomeRequest<Parameters<typeof installationClient.verifyGitHubOrganizationMember>[0]>;
const memberInput = (params: MemberRequest) => ({
    githubInstallationId: String(params.githubInstallationId), githubOrganizationLogin: params.githubOrganizationLogin,
    githubUserId: String(params.githubUserId), githubUserLogin: params.githubUserLogin,
});

export async function verifyGitHubOrganizationMember(
    params: MemberRequest,
): Promise<installationClient.GitHubOrganizationMembershipResult> {
    if (!params.broker) return installationClient.verifyGitHubOrganizationMember(params);
    return readGitHubScopedApp(params.broker, 'membership', memberInput(params), params.signal)
        .catch(() => ({ status: 'unavailable' }));
}

export async function verifyGitHubOrganizationAdministrator(
    params: HomeRequest<Parameters<typeof installationClient.verifyGitHubOrganizationAdministrator>[0]>,
): Promise<installationClient.GitHubOrganizationAdministratorEvidenceResult> {
    if (!params.broker) return installationClient.verifyGitHubOrganizationAdministrator(params);
    return readGitHubScopedApp(params.broker, 'administrator', memberInput(params), params.signal)
        .catch(() => ({ ok: false, code: 'github_administrator_evidence_unavailable' }));
}

export async function readGitHubTeamMembershipObservation(
    params: HomeRequest<Parameters<typeof installationClient.readGitHubTeamMembershipObservation>[0]>,
): Promise<installationClient.GitHubTeamMembershipObservation> {
    if (!params.broker) return installationClient.readGitHubTeamMembershipObservation(params);
    return readGitHubScopedApp(params.broker, 'teamMemberships', {
        githubInstallationId: String(params.githubInstallationId), githubOrganizationId: String(params.githubOrganizationId),
        githubUserLogin: params.githubUserLogin, githubTeamIds: [...params.githubTeamIds],
    }, params.signal).catch(() => ({ status: 'incomplete' }));
}

export async function readPurposeNarrowedGitHubDirectoryPage(
    params: HomeRequest<Readonly<{
        githubHost: string; githubAppId: bigint; githubInstallationId: bigint; organizationLogin: string; organizationId?: number;
        resource: directoryClient.GitHubDirectoryResource; page: number; perPage: number; signal?: AbortSignal;
    }>>,
) {
    if (!params.broker) return directoryClient.readPurposeNarrowedGitHubDirectoryPage(params);
    const { githubInstallationId, organizationLogin, organizationId, resource, page, perPage } = params;
    try {
        return await readGitHubScopedApp(params.broker, 'directory', {
            githubInstallationId: String(githubInstallationId), organizationLogin,
            ...(organizationId === undefined ? {} : { organizationId }), resource, page, perPage,
        }, params.signal);
    } catch (error) {
        return classifyGitHubDirectoryRequestFailure(error, new AbortController().signal, params.signal);
    }
}

function createGitHubAppBrokerSignIn(broker: ManagedGitHubAppBrokerReferenceV1, { purpose, githubHost, returnUrl }: Readonly<{
    purpose: 'managed-identity' | 'shared-installation'; githubHost: string; returnUrl: string;
}>): NonNullable<OAuthFlowProvider['brokerSignIn']> {
    const actionId = purpose === 'managed-identity'
        ? GITHUB_APP_BROKER_ACTIONS_V1.signInIdentity : GITHUB_APP_BROKER_ACTIONS_V1.signInSharedInstallation;
    const { binding } = createGitHubAppBrokerSignInSettingsV1(returnUrl)[actionId]!;
    const { permissionId, permissionDigest, ...address } = broker;
    return {
        returnUrl,
        start: signal => startHomeBrokerSignIn({
            ...address, kind: 'signIn.start', actionId, permission: { permissionId, permissionDigest }, binding,
        }, signal),
        async read(attempt, signal) {
            const { homeId, brokerId } = broker;
            const { body } = await readHomeBrokerSignIn({ kind: 'signIn.read', v: 1, homeId, brokerId, ...attempt }, signal);
            if (!body.ok) return body;
            const { identity, membership } = body;
            if (identity.issuer !== githubHost) {
                return { ok: false, errorCode: 'github_app_mismatch', error: 'github_app_mismatch' };
            }
            return { ok: true, membership, profile: {
                id: Number(identity.subject), login: identity.login, name: identity.displayName ?? null,
                ...(githubHost === 'https://github.com'
                    ? { avatar_url: `https://avatars.githubusercontent.com/u/${identity.subject}?v=4` } : {}),
            } };
        },
    };
}
