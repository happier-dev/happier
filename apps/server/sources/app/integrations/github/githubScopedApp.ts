import { PluginError } from '@happier-dev/cli-common/plugins/errors';
import { CanonicalGitHubHostV1Schema } from '@happier-dev/protocol/identity/githubApps';
import {
    MachineInstallationBindingPayloadV1Schema,
    MachineInstallationStoredBindingSchema,
} from '@happier-dev/protocol/machines/identity/machineInstallationBindingV1';
import { z } from 'zod/mini';

import {
    defineBrokerHostedOperation,
    type HostedBrokerContribution,
} from '@/app/deployments/privateBroker/privateBrokerJobs';
import { createHostedBrokerProviderFetch } from '@/app/plugins/readHostedBrokerContributions';

import {
    createPurposeNarrowedGitHubInstallationOctokit,
    readGitHubAppInstallationEvidence,
    readGitHubHttpStatus,
    verifyGitHubOrganizationMember,
} from './githubAppInstallationClient';
import {
    GITHUB_MAX_DIRECTORY_PAGE_SIZE,
    readPurposeNarrowedGitHubDirectoryPage,
} from './githubDirectoryAdapter';
import { issueGitHubRepositoryCredentialToInstallation } from './githubRepositoryCredentialDelivery';
import { hostedGitHubAppManifest } from './githubScopedAppManifest';
import { validateGitHubAppInstallationEvidenceV1 } from './githubManagedApp';
import {
    GITHUB_MANAGED_APP_BROKER_MODE,
    GITHUB_MANAGED_APP_MANIFEST_BROKER_MODE,
    GITHUB_MANAGED_APP_BROKER_OAUTH,
    GITHUB_MANAGED_APP_BROKER_OPERATIONS,
    GITHUB_MANAGED_APP_BROKER_SERVICE,
    githubManagedAppBrokerActionId,
} from './githubScopedAppActionIds';

const decimalId = z.string().check(z.regex(/^[1-9][0-9]*$/u));
const nonEmpty = z.string().check(z.minLength(1));
const positiveInt = z.number().check(z.int(), z.positive());
const appCredential = z.strictObject({
    githubHost: CanonicalGitHubHostV1Schema,
    githubAppId: decimalId,
    githubAppSlug: z.optional(nonEmpty),
    privateKey: nonEmpty,
});
const installationFields = {
    registrationId: nonEmpty,
    githubInstallationId: decimalId,
    githubOrganizationId: decimalId,
};
const installationSchema = z.strictObject(installationFields);
const directoryRequest = z.strictObject({
    ...installationFields,
    githubOrganizationLogin: nonEmpty,
    page: positiveInt,
    perPage: z.number().check(z.int(), z.positive(), z.maximum(GITHUB_MAX_DIRECTORY_PAGE_SIZE)),
    resource: z.discriminatedUnion('kind', [
        z.strictObject({ kind: z.literal('organization_members') }),
        z.strictObject({ kind: z.literal('organization_teams') }),
        z.strictObject({ kind: z.literal('team_members'), githubTeamId: positiveInt }),
    ]),
});
const membershipRequest = z.strictObject({
    ...installationFields,
    githubOrganizationLogin: nonEmpty,
    githubUserId: decimalId,
    githubUserLogin: nonEmpty,
});

const repositoryCredentialRequest = z.strictObject({
    ...installationFields,
    repositoryId: decimalId,
    purpose: z.enum(['clone', 'channels']),
    recipient: MachineInstallationBindingPayloadV1Schema,
    binding: MachineInstallationStoredBindingSchema,
});

const appModes = {
    [GITHUB_MANAGED_APP_BROKER_SERVICE.localId]: [GITHUB_MANAGED_APP_BROKER_MODE, GITHUB_MANAGED_APP_MANIFEST_BROKER_MODE],
};
type AppCredential = z.output<typeof appCredential> & { fetch: typeof fetch };

function defineGitHubAppRead<Input extends z.output<typeof installationSchema>>(
    id: { [K in keyof typeof GITHUB_MANAGED_APP_BROKER_OPERATIONS]: typeof GITHUB_MANAGED_APP_BROKER_OPERATIONS[K] extends 'read' ? K : never }[keyof typeof GITHUB_MANAGED_APP_BROKER_OPERATIONS],
    inputSchema: { safeParse: (input: unknown) => { success: true; data: Input } | { success: false } },
    use: (input: Input, app: z.output<typeof appCredential> & { fetch: typeof fetch }, signal: AbortSignal) => Promise<unknown>,
) {
    return defineBrokerHostedOperation({
        id,
        actionId: githubManagedAppBrokerActionId(id),
        effect: GITHUB_MANAGED_APP_BROKER_OPERATIONS[id],
        allowsScopedOwner: true,
        authenticationModeIds: appModes,
        inputSchema,
        async run({ credentials, input, http, signal }) {
            const [entry] = credentials;
            if (credentials.length !== 1 || !entry || !('service' in entry.ref) || entry.ref.accountId !== input.registrationId) {
                return { ok: false, code: 'github_app_mismatch' };
            }
            const app = appCredential.parse(JSON.parse(entry.grant));
            return use(input, { ...app, fetch: createHostedBrokerProviderFetch(http, signal) }, signal);
        },
    });
}

async function verifyInstallation(
    input: z.output<typeof installationSchema>,
    app: z.output<typeof appCredential> & { fetch: typeof fetch },
    signal: AbortSignal,
) {
    const expected = {
        githubAppId: BigInt(app.githubAppId),
        githubInstallationId: BigInt(input.githubInstallationId),
        githubOrganizationId: BigInt(input.githubOrganizationId),
    };
    let observed;
    try {
        observed = await readGitHubAppInstallationEvidence({ ...app, ...expected, signal });
    } catch {
        return { ok: false, code: 'github_installation_unavailable' } as const;
    }
    const match = validateGitHubAppInstallationEvidenceV1({ expected, observed });
    if (!match.ok) return match;
    return {
        ok: true,
        installation: {
            ...match.value,
            githubAppId: app.githubAppId,
            githubInstallationId: input.githubInstallationId,
            githubOrganizationId: input.githubOrganizationId,
        },
    } as const;
}

async function issueRepositoryCredential(input: z.output<typeof repositoryCredentialRequest>, app: AppCredential, signal: AbortSignal) {
    const evidence = await verifyInstallation(input, app, signal);
    if (!evidence.ok) return evidence;
    if (evidence.installation.suspended || !app.githubAppSlug) {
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

const repositoryCredentialOperation = defineBrokerHostedOperation({
    id: 'managed-app/repository-credential',
    actionId: githubManagedAppBrokerActionId('managed-app/repository-credential'),
    effect: GITHUB_MANAGED_APP_BROKER_OPERATIONS['managed-app/repository-credential'],
    allowsScopedOwner: true,
    authenticationModeIds: appModes,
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
        const result = await issueGitHubRepositoryCredentialToInstallation({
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

export const hostedBrokerContribution: HostedBrokerContribution = {
    pluginId: GITHUB_MANAGED_APP_BROKER_SERVICE.pluginId,
    oauthAuthenticationModeIds: GITHUB_MANAGED_APP_BROKER_OAUTH,
    readOAuth(service, mode) {
        if (service === GITHUB_MANAGED_APP_BROKER_SERVICE.localId && mode === GITHUB_MANAGED_APP_MANIFEST_BROKER_MODE) {
            return hostedGitHubAppManifest;
        }
    },
    operations: [
        repositoryCredentialOperation,
        defineGitHubAppRead('managed-app/verify-installation', installationSchema, verifyInstallation),
        defineGitHubAppRead('managed-app/directory', directoryRequest, async (input, app, signal) => {
            const evidence = await verifyInstallation(input, app, signal);
            if (!evidence.ok || evidence.installation.suspended
                || evidence.installation.githubOrganizationLogin !== input.githubOrganizationLogin) {
                return { ok: false, code: 'installation_unavailable' };
            }
            return readPurposeNarrowedGitHubDirectoryPage({
                ...app, ...input, organizationId: Number(input.githubOrganizationId),
                organizationLogin: evidence.installation.githubOrganizationLogin,
                githubInstallationId: BigInt(input.githubInstallationId), signal,
            });
        }),
        defineGitHubAppRead('managed-app/membership', membershipRequest, async (input, app, signal) => {
            const evidence = await verifyInstallation(input, app, signal);
            if (!evidence.ok || evidence.installation.suspended
                || evidence.installation.githubOrganizationLogin !== input.githubOrganizationLogin) {
                return { status: 'unavailable' };
            }
            return verifyGitHubOrganizationMember({
                ...app, ...input, githubAppId: BigInt(app.githubAppId),
                githubInstallationId: BigInt(input.githubInstallationId), githubUserId: BigInt(input.githubUserId), signal,
            });
        }),
    ],
    readCredentialLifecycle(service, mode) {
        if (service !== GITHUB_MANAGED_APP_BROKER_SERVICE.localId
            || (mode !== GITHUB_MANAGED_APP_BROKER_MODE && mode !== GITHUB_MANAGED_APP_MANIFEST_BROKER_MODE)) return;
        return {
            async materialize({ credentialValues, configurationValues, destination }) {
                const parsed = appCredential.safeParse({
                    githubHost: destination,
                    githubAppId: configurationValues.githubAppId,
                    githubAppSlug: configurationValues.githubAppSlug,
                    privateKey: credentialValues.privateKey,
                });
                if (!parsed.success) throw new PluginError({ code: 'broker_operation_unavailable' });
                if (configurationValues.githubHost !== parsed.data.githubHost) {
                    throw new PluginError({ code: 'github_app_origin_mismatch' });
                }
                return JSON.stringify(parsed.data);
            },
            async refresh() { return { status: 'reconnectRequired' }; },
        };
    },
};
