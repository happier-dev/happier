import { PluginError } from '@happier-dev/cli-common/plugins/errors';
import {
    CanonicalGitHubHostV1Schema, GITHUB_APP_BROKER_ACTIONS_V1, GITHUB_APP_BROKER_MODE_V1, GITHUB_APP_BROKER_SERVICE_V1,
    GITHUB_APP_MANIFEST_BROKER_MODE_V1,
} from '@happier-dev/protocol/identity/githubApps';
import {
    MachineInstallationBindingPayloadV1Schema,
    MachineInstallationStoredBindingSchema,
} from '@happier-dev/protocol/machines/identity/machineInstallationBindingV1';
import { hostedBrokerContribution as repositoryBroker } from '@happier-dev/plugins-scm-github/hosted-broker';
import { App, Octokit } from 'octokit';
import { z } from 'zod/mini';

import {
    defineBrokerHostedOperation,
    defineBrokerHostedStandingRead,
} from '@/app/deployments/privateBroker/privateBrokerJobs';
import type { HostedBrokerCredentialLifecycle } from '@/app/deployments/privateBroker/privateBrokerEntryRenewal';
import type { HostedBrokerSignIn } from '@/app/deployments/privateBroker/privateBrokerOAuth';
import { createHostedBrokerProviderFetch } from '@/app/plugins/readHostedBrokerContributions';

import {
    createPurposeNarrowedGitHubInstallationOctokit,
    GITHUB_REQUEST_HEADERS,
    githubApiBaseUrl,
    readGitHubAppInstallationEvidence,
    readGitHubHttpStatus,
    readGitHubRepositoryInstallation,
    readGitHubTeamMembershipObservation,
    verifyGitHubOrganizationAdministrator,
    verifyGitHubOrganizationMember,
} from './githubAppInstallationClient';
import { classifyGitHubInstallationEvidenceFailure, readPurposeNarrowedGitHubDirectoryPage } from './githubDirectoryAdapter';
import { issueGitHubRepositoryCredentialToInstallation } from './githubRepositoryCredentialDelivery';
import { validateGitHubAppInstallationEvidenceV1 } from './githubManagedApp';
import { createManagedGitHubUserOAuthProvider, parseManagedGitHubUserProfile } from './githubManagedUserOAuth';
import { GITHUB_MANAGED_APP_BROKER_MODES, GITHUB_MANAGED_APP_BROKER_OAUTH } from './githubScopedAppActionIds';
import { hostedGitHubAppManifest } from './githubScopedAppManifest';
import {
    GITHUB_SCOPED_APP_READS,
    type GitHubScopedAppRead,
    type GitHubScopedAppReadInput,
    type GitHubScopedAppReadOutput,
} from './githubScopedAppReads';

const decimalId = z.string().check(z.regex(/^[1-9][0-9]*$/u));
const nonEmpty = z.string().check(z.minLength(1));
const appCredential = z.strictObject({
    githubHost: CanonicalGitHubHostV1Schema,
    githubAppId: decimalId,
    githubAppSlug: z.optional(nonEmpty),
    githubClientId: z.optional(nonEmpty),
    privateKey: nonEmpty,
    clientSecretConfigured: z.boolean(),
    webhookSecretConfigured: z.boolean(),
});
const appDescription = z.looseObject({
    id: z.number(), slug: nonEmpty, client_id: nonEmpty, owner: z.looseObject({ id: z.number(), login: nonEmpty }),
});
const repositoryCredentialRequest = z.strictObject({
    registrationId: nonEmpty,
    githubInstallationId: decimalId,
    githubOrganizationId: decimalId,
    repositoryId: decimalId,
    purpose: z.enum(['clone', 'channels']),
    recipient: MachineInstallationBindingPayloadV1Schema,
    binding: MachineInstallationStoredBindingSchema,
});

type AppCredential = z.output<typeof appCredential> & { fetch: typeof fetch };
type InstallationClientCredential = Pick<AppCredential, 'githubHost' | 'privateKey' | 'fetch'> & { githubAppId: bigint };

function installationClientCredential({ githubHost, githubAppId, privateKey, fetch }: AppCredential): InstallationClientCredential {
    return { githubHost, githubAppId: BigInt(githubAppId), privateKey, fetch };
}

function defineGitHubAppRead<K extends GitHubScopedAppRead>(
    read: K,
    use: (input: GitHubScopedAppReadInput<K>, app: AppCredential, signal: AbortSignal,
        entry: Readonly<{ registrationId: string; id: string; replacement: boolean }>) => Promise<GitHubScopedAppReadOutput<K>>,
) {
    const { actionId, input: inputSchema } = GITHUB_SCOPED_APP_READS[read];
    return defineBrokerHostedStandingRead<GitHubScopedAppReadInput<K>>({
        id: actionId,
        actionId,
        authenticationModeIds: GITHUB_MANAGED_APP_BROKER_MODES,
        inputSchema: inputSchema as unknown as z.ZodMiniType<GitHubScopedAppReadInput<K>>,
        async run({ credentials, input, http, signal }) {
            const [entry] = credentials;
            if (credentials.length !== 1 || !entry || !('service' in entry.ref)) throw new PluginError({ code: 'github_app_mismatch' });
            const app = appCredential.parse(JSON.parse(entry.grant));
            return use(input, { ...app, fetch: createHostedBrokerProviderFetch(http, signal) }, signal, {
                registrationId: entry.ref.accountId, id: entry.scope.entryId, replacement: entry.scope.replaces !== undefined,
            });
        },
    });
}

/** GitHub names the App that owns this key, so a Home can't be told another one. */
async function describeApp(app: AppCredential, signal: AbortSignal) {
    const { data } = await new App({
        appId: app.githubAppId, privateKey: app.privateKey,
        Octokit: Octokit.defaults({ baseUrl: githubApiBaseUrl(app.githubHost), request: { fetch: app.fetch } }),
    }).octokit.request('GET /app', { headers: GITHUB_REQUEST_HEADERS, request: { signal } }).catch((error: unknown) => {
        throw readGitHubHttpStatus(error) === 401 ? new PluginError({ code: 'github_app_mismatch' }) : error;
    });
    const observed = appDescription.safeParse(data);
    if (!observed.success || String(observed.data.id) !== app.githubAppId
        || (app.githubClientId && observed.data.client_id !== app.githubClientId)) {
        throw new PluginError({ code: 'github_app_mismatch' });
    }
    const { slug, client_id: githubClientId, owner } = observed.data;
    return {
        githubHost: app.githubHost, githubAppId: app.githubAppId, githubClientId, githubAppSlug: slug,
        githubOwnerId: String(owner.id), githubOwnerLogin: owner.login,
        clientSecretConfigured: app.clientSecretConfigured, webhookSecretConfigured: app.webhookSecretConfigured,
    };
}

function githubSignIn(actionId: HostedBrokerSignIn['actionId']): HostedBrokerSignIn {
    const providerFor = (input: Parameters<HostedBrokerSignIn['begin']>[0] | Parameters<HostedBrokerSignIn['complete']>[0]) => {
        const { githubClientId, githubHost } = input.configurationSecrets;
        const { clientSecret } = input.credentialValues;
        if (!githubClientId || !clientSecret || !githubHost || githubHost !== input.destination) {
            throw new PluginError({ code: 'github_app_not_configured' });
        }
        return { githubHost, provider: createManagedGitHubUserOAuthProvider({
            providerId: actionId, githubHost, clientId: githubClientId, clientSecret, redirectUrl: input.callbackUrl,
            fetch: createHostedBrokerProviderFetch(input.http, input.signal),
        }) };
    };
    return {
        actionId, authenticationModeIds: GITHUB_MANAGED_APP_BROKER_MODES,
        async begin(input) {
            const { provider } = providerFor(input);
            return {
                authorizationUrl: await provider.resolveAuthorizeUrl({
                    env: {}, state: input.state, scope: provider.resolveScope({ env: {}, flow: 'auth' }),
                    codeChallenge: input.pkce.challenge, codeChallengeMethod: input.pkce.method,
                }),
                attemptCredentials: {},
            };
        },
        async complete(input) {
            const { provider, githubHost } = providerFor(input);
            const { accessToken } = await provider.exchangeCodeForAccessToken({
                env: {}, code: input.code, pkceCodeVerifier: input.pkceVerifier,
            });
            const profile = parseManagedGitHubUserProfile(await provider.fetchProfile({ env: {}, accessToken }));
            // Whether this person belongs to an organization is its own read, against the installation the Home names.
            return { membership: 'allowed', identity: {
                issuer: githubHost, subject: String(profile.id), login: profile.login,
                ...(profile.name ? { displayName: profile.name } : {}),
            } };
        },
    };
}

async function verifyInstallation(
    input: Pick<z.output<typeof repositoryCredentialRequest>, 'githubInstallationId' | 'githubOrganizationId'>,
    app: AppCredential, signal: AbortSignal,
) {
    const credential = installationClientCredential(app);
    const githubInstallationId = BigInt(input.githubInstallationId);
    let observed;
    try {
        observed = await readGitHubAppInstallationEvidence({ ...credential, githubInstallationId, signal });
    } catch {
        return { ok: false, code: 'github_installation_unavailable' } as const;
    }
    return validateGitHubAppInstallationEvidenceV1({ observed, expected: {
        githubAppId: credential.githubAppId, githubInstallationId, githubOrganizationId: BigInt(input.githubOrganizationId),
    } });
}

async function issueRepositoryCredential(input: z.output<typeof repositoryCredentialRequest>, app: AppCredential, signal: AbortSignal) {
    const evidence = await verifyInstallation(input, app, signal);
    if (!evidence.ok) return evidence;
    if (evidence.value.suspended || !app.githubAppSlug) {
        return { ok: false, code: 'github_credential_unavailable' } as const;
    }
    const installation = {
        ...app, githubInstallationId: BigInt(input.githubInstallationId), repositoryId: BigInt(input.repositoryId), signal,
    };
    try {
        if (input.purpose === 'clone') {
            const metadata = await createPurposeNarrowedGitHubInstallationOctokit({
                ...installation, permissions: { metadata: 'read' },
            });
            if (!metadata) return { ok: false, code: 'github_credential_unavailable' } as const;
            try {
                const { data } = await metadata.octokit.request('GET /installation/repositories', {
                    per_page: 1, page: 1, request: { signal },
                });
                const repository = data.repositories.find(row => row.id === Number(input.repositoryId));
                if (!repository) return { ok: false, code: 'github_repository_unavailable' } as const;
                if (repository.private !== false) return { ok: false, code: 'github_account_access_required' } as const;
            } finally {
                await metadata.close().catch(() => undefined);
            }
        }
        const client = await createPurposeNarrowedGitHubInstallationOctokit({ ...installation, purpose: input.purpose });
        if (!client) return { ok: false, code: 'github_credential_unavailable' } as const;
        try {
            return { ok: true, credential: {
                token: client.token, expiresAtMs: client.expiresAtMs, botLogin: `${app.githubAppSlug}[bot]`,
                githubInstallationId: input.githubInstallationId,
            } } as const;
        } finally {
            await client.close().catch(() => undefined);
        }
    } catch (error) {
        signal.throwIfAborted();
        return {
            ok: false, code: readGitHubHttpStatus(error) === 422 ? 'github_repository_unavailable' : 'github_credential_unavailable',
        } as const;
    }
}

type RepositoryCredentialRefusal = Extract<Awaited<ReturnType<typeof issueRepositoryCredential>>, { ok: false }>['code'];

const repositoryCredentialOperation = defineBrokerHostedOperation({
    id: GITHUB_APP_BROKER_ACTIONS_V1.repositoryCredential,
    actionId: GITHUB_APP_BROKER_ACTIONS_V1.repositoryCredential,
    effect: 'write',
    allowsScopedOwner: true,
    authenticationModeIds: GITHUB_MANAGED_APP_BROKER_MODES,
    inputSchema: repositoryCredentialRequest,
    async run({ credentials, requester, press, input, http, signal }) {
        const [entry] = credentials;
        if (credentials.length !== 1 || !entry || !('service' in entry.ref) || entry.ref.accountId !== input.registrationId
            || (entry.owner.kind !== 'team' && (entry.owner.kind !== 'home' || input.purpose === 'channels'))) {
            throw new PluginError({ code: 'github_app_mismatch' });
        }
        if (!press || input.recipient.homeId !== press.homeId || input.recipient.accountId !== requester.accountId) {
            throw new PluginError({ code: 'target_unavailable' });
        }
        const result = await issueGitHubRepositoryCredentialToInstallation<RepositoryCredentialRefusal>({
            purpose: input.purpose,
            recipient: { binding: input.binding, expected: input.recipient, accountMlDsa65Pk: press.signingPublicKey },
            async issue() {
                const app = appCredential.parse(JSON.parse(entry.grant));
                return issueRepositoryCredential(input, { ...app, fetch: createHostedBrokerProviderFetch(http, signal) }, signal);
            },
        });
        if (!result.ok) throw new PluginError({ code: result.code });
        return result;
    },
});

export const hostedBrokerContribution: import('@/app/plugins/readHostedBrokerContributions').BundledHostedBrokerContribution = {
    pluginId: GITHUB_APP_BROKER_SERVICE_V1.pluginId,
    oauthAuthenticationModeIds: GITHUB_MANAGED_APP_BROKER_OAUTH,
    readOAuth(service, mode) {
        if (service === GITHUB_APP_BROKER_SERVICE_V1.localId && mode === GITHUB_APP_MANIFEST_BROKER_MODE_V1) {
            return hostedGitHubAppManifest;
        }
    },
    operations: [
        ...repositoryBroker.operations,
        repositoryCredentialOperation,
        defineGitHubAppRead('describe', async ({ includeBrokerEntry }, app, signal, { registrationId, ...brokerEntry }) => ({
            registrationId, ...await describeApp(app, signal), ...(includeBrokerEntry ? { brokerEntry } : {}),
        })),
        defineGitHubAppRead('verifyInstallation', async (input, app, signal) => {
            try {
                const evidence = await readGitHubAppInstallationEvidence({
                    ...installationClientCredential(app), githubInstallationId: BigInt(input.githubInstallationId), signal,
                });
                return { ok: true, evidence: evidence && { ...evidence, githubAppId: String(evidence.githubAppId),
                    githubInstallationId: String(evidence.githubInstallationId), githubOrganizationId: String(evidence.githubOrganizationId) } };
            } catch (error) {
                return classifyGitHubInstallationEvidenceFailure(error);
            }
        }),
        defineGitHubAppRead('repositoryInstallation', async ({ repository }, app, signal) => {
            const found = await readGitHubRepositoryInstallation({ ...installationClientCredential(app), repository, signal });
            return found.status !== 'installed' ? found : { ...found, githubInstallationId: String(found.githubInstallationId),
                account: { ...found.account, id: String(found.account.id) } };
        }),
        defineGitHubAppRead('administrator', (input, app, signal) => verifyGitHubOrganizationAdministrator({
            ...installationClientCredential(app), ...input, signal,
            githubInstallationId: BigInt(input.githubInstallationId), githubUserId: BigInt(input.githubUserId),
        })),
        defineGitHubAppRead('membership', (input, app, signal) => verifyGitHubOrganizationMember({
            ...installationClientCredential(app), ...input, signal,
            githubInstallationId: BigInt(input.githubInstallationId), githubUserId: BigInt(input.githubUserId),
        })),
        defineGitHubAppRead('teamMemberships', async (input, app, signal) => {
            const observed = await readGitHubTeamMembershipObservation({
                ...installationClientCredential(app), ...input, signal,
                githubInstallationId: BigInt(input.githubInstallationId), githubOrganizationId: BigInt(input.githubOrganizationId),
            });
            return observed.status === 'complete' ? { ...observed, activeTeamIds: [...observed.activeTeamIds] } : observed;
        }),
        defineGitHubAppRead('directory', async (input, app, signal) => {
            const page = await readPurposeNarrowedGitHubDirectoryPage({
                ...installationClientCredential(app), ...input, githubInstallationId: BigInt(input.githubInstallationId), signal,
            });
            return page.ok ? { ...page, items: [...page.items] } : page;
        }),
    ],
    signIn: [githubSignIn(GITHUB_APP_BROKER_ACTIONS_V1.signInIdentity), githubSignIn(GITHUB_APP_BROKER_ACTIONS_V1.signInSharedInstallation)],
    readCredentialLifecycle(service, mode) {
        if (service !== GITHUB_APP_BROKER_SERVICE_V1.localId
            || (mode !== GITHUB_APP_BROKER_MODE_V1 && mode !== GITHUB_APP_MANIFEST_BROKER_MODE_V1)) {
            return repositoryBroker.readCredentialLifecycle(service, mode);
        }
        const materialize: HostedBrokerCredentialLifecycle['materialize'] = async ({ credentialValues, configurationValues, destination }) => {
            const parsed = appCredential.safeParse({
                githubHost: destination,
                githubAppId: configurationValues.githubAppId,
                ...(configurationValues.githubAppSlug ? { githubAppSlug: configurationValues.githubAppSlug } : {}),
                ...(configurationValues.githubClientId ? { githubClientId: configurationValues.githubClientId } : {}),
                privateKey: credentialValues.privateKey,
                clientSecretConfigured: Boolean(credentialValues.clientSecret),
                webhookSecretConfigured: Boolean(credentialValues.webhookSecret),
            });
            if (!parsed.success) throw new PluginError({ code: 'broker_operation_unavailable' });
            if (configurationValues.githubHost !== parsed.data.githubHost) {
                throw new PluginError({ code: 'github_app_origin_mismatch' });
            }
            return JSON.stringify(parsed.data);
        };
        return {
            materialize,
            async validateReplacement({ settings, ...input }) {
                const app = appCredential.parse(JSON.parse(await materialize(input)));
                if (settings.githubAppId !== app.githubAppId) throw new PluginError({ code: 'github_app_mismatch' });
                const { http, signal } = input;
                await describeApp({ ...app, fetch: createHostedBrokerProviderFetch(http, signal) }, signal);
            },
            async refresh() { return { status: 'reconnectRequired' }; },
        };
    },
};
