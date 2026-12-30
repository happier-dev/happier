import { GITHUB_APP_BROKER_ACTIONS_V1 } from '@happier-dev/protocol/identity/githubApps';
import { z } from 'zod/mini';

import { GITHUB_MAX_DIRECTORY_PAGE_SIZE, GITHUB_DIRECTORY_READ_FAILURE_CODES } from './githubDirectoryAdapter';

const decimalId = z.string().check(z.regex(/^[1-9][0-9]*$/u));
const text = z.string().check(z.minLength(1));
const positiveInt = z.number().check(z.int(), z.positive());
const installation = { githubInstallationId: decimalId };
const member = { ...installation, githubOrganizationLogin: text, githubUserId: decimalId, githubUserLogin: text };

/** GitHub's own refusal of one request, with the wait it asked for. */
export const GitHubScopedReadFailureSchema = z.strictObject({
    ok: z.literal(false),
    code: z.enum(GITHUB_DIRECTORY_READ_FAILURE_CODES),
    upstreamStatus: z.optional(z.number()),
    retryAfterMs: z.optional(z.number()),
});

/** What a Home may ask the private credential service about its App, and exactly what it gets back. */
export const GITHUB_SCOPED_APP_READS = {
    describe: {
        actionId: GITHUB_APP_BROKER_ACTIONS_V1.describe,
        input: z.strictObject({ includeBrokerEntry: z.optional(z.literal(true)) }),
        output: z.strictObject({
            registrationId: text, githubHost: text, githubAppId: decimalId, githubClientId: text, githubAppSlug: text,
            githubOwnerId: decimalId, githubOwnerLogin: text,
            clientSecretConfigured: z.boolean(), webhookSecretConfigured: z.boolean(),
            brokerEntry: z.optional(z.strictObject({ id: z.uuid(), replacement: z.boolean() })),
        }),
    },
    verifyInstallation: {
        actionId: GITHUB_APP_BROKER_ACTIONS_V1.verifyInstallation,
        input: z.strictObject(installation),
        output: z.union([GitHubScopedReadFailureSchema, z.strictObject({ ok: z.literal(true), evidence: z.nullable(z.strictObject({
            githubAppId: decimalId, githubInstallationId: decimalId, githubOrganizationId: decimalId,
            githubOrganizationLogin: text, suspended: z.boolean(), permissions: z.record(text, z.enum(['read', 'write'])),
            events: z.array(text), repositorySelection: z.enum(['all', 'selected']),
        })) })]),
    },
    repositoryInstallation: {
        actionId: GITHUB_APP_BROKER_ACTIONS_V1.repositoryInstallation,
        input: z.strictObject({ repository: text }),
        output: z.discriminatedUnion('status', [
            z.strictObject({ status: z.literal('installed'), githubInstallationId: decimalId,
                account: z.strictObject({ type: z.enum(['Organization', 'User']), id: decimalId, login: text }) }),
            z.strictObject({ status: z.enum(['not_installed', 'unavailable']) }),
        ]),
    },
    administrator: {
        actionId: GITHUB_APP_BROKER_ACTIONS_V1.administrator,
        input: z.strictObject(member),
        output: z.union([z.strictObject({ ok: z.literal(true) }), z.strictObject({ ok: z.literal(false),
            code: z.enum(['github_administrator_mismatch', 'github_administrator_evidence_unavailable']) })]),
    },
    membership: {
        actionId: GITHUB_APP_BROKER_ACTIONS_V1.membership,
        input: z.strictObject(member),
        output: z.strictObject({ status: z.enum(['active', 'not_member', 'identity_mismatch', 'unavailable']) }),
    },
    teamMemberships: {
        actionId: GITHUB_APP_BROKER_ACTIONS_V1.teamMemberships,
        input: z.strictObject({ ...installation, githubOrganizationId: decimalId, githubUserLogin: text, githubTeamIds: z.array(text) }),
        output: z.discriminatedUnion('status', [
            z.strictObject({ status: z.literal('complete'), activeTeamIds: z.array(text) }),
            z.strictObject({ status: z.literal('incomplete') }),
        ]),
    },
    directory: {
        actionId: GITHUB_APP_BROKER_ACTIONS_V1.directory,
        input: z.strictObject({
            ...installation, organizationId: z.optional(positiveInt), organizationLogin: text, page: positiveInt,
            perPage: positiveInt.check(z.maximum(GITHUB_MAX_DIRECTORY_PAGE_SIZE)),
            resource: z.discriminatedUnion('kind', [
                z.strictObject({ kind: z.literal('organization_members') }),
                z.strictObject({ kind: z.literal('organization_teams') }),
                z.strictObject({ kind: z.literal('team_members'), githubTeamId: positiveInt }),
            ]),
        }),
        output: z.union([GitHubScopedReadFailureSchema, z.strictObject({
            ok: z.literal(true), hasMore: z.boolean(),
            items: z.array(z.union([
                z.strictObject({ externalUserId: text, active: z.boolean(), login: z.optional(text),
                    email: z.optional(text), displayName: z.optional(text) }),
                z.strictObject({ externalGroupId: text, displayName: text }),
                z.strictObject({ externalGroupId: text, externalUserId: text }),
            ])),
        })]),
    },
} as const;
export type GitHubScopedAppRead = keyof typeof GITHUB_SCOPED_APP_READS;
export type GitHubScopedAppReadInput<K extends GitHubScopedAppRead> = z.output<(typeof GITHUB_SCOPED_APP_READS)[K]['input']>;
export type GitHubScopedAppReadOutput<K extends GitHubScopedAppRead> = z.output<(typeof GITHUB_SCOPED_APP_READS)[K]['output']>;
