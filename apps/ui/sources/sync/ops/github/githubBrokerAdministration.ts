import {
    CanonicalGitHubHostV1Schema,
    createGitHubAppBrokerSettingsV1,
    createGitHubAppBrokerSignInSettingsV1,
    GITHUB_APP_BROKER_MODE_V1,
    GITHUB_APP_BROKER_PERMISSION_ACTIONS_V1,
    GITHUB_APP_BROKER_SERVICE_V1,
    GITHUB_APP_MANIFEST_BROKER_MODE_V1,
    type ManagedGitHubAppBrokerReferenceV1,
    type ManagedGitHubAppCreateInputV1,
    type ManagedGitHubAppManifestSetupStartInputV1,
} from '@happier-dev/protocol/identity/githubApps';
import { HOME_BROKER_ENTRIES_PATH_V1, sameBrokerOwnerV1, type BrokerScopedEntryV1 } from '@happier-dev/protocol/broker/brokerJobV1';
import { resolveBrokerOAuthCallbackV1 } from '@happier-dev/protocol/broker/brokerOAuthV1';
import { WEB_APP_GITHUB_APP_START_PATH } from '@happier-dev/protocol/webAppCsp';
import { z } from 'zod/mini';

import { randomUUID } from '@/platform/randomUUID';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import { prepareInstalledScopedBrokerOAuthEntry, type InstalledBrokerJobAuthority } from '@/sync/ops/actions/actionAccountAutomationArming';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { bindUiBrokerAccount, connectedAccountBrokerFailure, inspectUiDeploymentBrokerProfileCustody } from '@/sync/ops/connectedAccounts/connectedAccountBroker';
import {
    enrollScopedBrokerEntry, grantScopedBrokerPermission, readOwnedScopedBrokerReplacementDigest, type BoundBroker,
} from '@/sync/ops/connectedAccounts/scopedBrokerEnrollment';

type LocalGitHubAppSecrets = Extract<ManagedGitHubAppCreateInputV1['secrets'], { privateKey: string }>;
type GitHubAppIdentity = Pick<ManagedGitHubAppCreateInputV1, 'owner' | 'githubHost' | 'githubAppId' | 'githubClientId' | 'githubAppSlug'>;

const positiveId = z.string().check(z.regex(/^[1-9][0-9]*$/u));
const text = z.string().check(z.minLength(1));
/** What GitHub returned for the App it just created, opened on the device that asked. */
const createdApp = z.strictObject({
    githubAppId: positiveId, githubHost: CanonicalGitHubHostV1Schema, githubClientId: text, githubAppSlug: text,
    githubOwnerId: positiveId, githubOwnerLogin: text,
});

/** Null only for a Home that keeps its own keys. A Home that should use the service but can't now receives none. */
async function bindGitHubAppBroker(scope: ServerAccountScope, signal?: AbortSignal) {
    const serverId = resolveServerProfileScopeIdForIdentifier(scope.serverId);
    const account = await captureLazyActionAccountContext(serverId, signal, undefined, { ...scope, serverId });
    const binding = bindUiBrokerAccount(account, signal);
    if (binding.kind === 'bound') return { account, broker: binding.broker };
    account.dispose();
    return binding.kind === 'none' ? null : connectedAccountBrokerFailure('broker_signer_unavailable');
}

/** The callback address a GitHub App needs when its keys go to the private credential service; undefined when the Home keeps its own keys. */
export function readGitHubAppBrokerCallbackUrl(scope: ServerAccountScope, githubHost: string): string | null | undefined {
    const custody = inspectUiDeploymentBrokerProfileCustody(resolveServerProfileScopeIdForIdentifier(scope.serverId));
    if (custody.kind === 'none') return undefined;
    return custody.kind === 'bound' ? resolveBrokerOAuthCallbackV1(custody.pin.callbackUrl, githubHost.trim())?.href ?? null : null;
}

const registrationRef = (registrationId: string) => ({ service: { ...GITHUB_APP_BROKER_SERVICE_V1 }, accountId: registrationId });

async function permitGitHubApp(broker: BoundBroker, authority: InstalledBrokerJobAuthority,
    entry: BrokerScopedEntryV1, entryDigest: string): Promise<ManagedGitHubAppBrokerReferenceV1> {
    const { homeId, brokerId } = broker.pin;
    const permission = await grantScopedBrokerPermission(broker, authority, entry, entryDigest, GITHUB_APP_BROKER_PERMISSION_ACTIONS_V1);
    return { v: 1, homeId, brokerId, owner: entry.owner, entryDigest, ...permission };
}

/**
 * Keep the keys of a GitHub App in the private credential service, and return what the Home may do with it.
 * Null when this Home keeps its own keys.
 */
export async function connectGitHubAppBroker(input: Readonly<{
    scope: ServerAccountScope;
    signal?: AbortSignal;
    read: () => Promise<Readonly<{
        /** The registration being repaired; a new App gets a new one. */
        registrationId?: string;
        /** What the Home already holds for this App. The new keys must use the same Home and owner. */
        previous?: ManagedGitHubAppBrokerReferenceV1;
        app: GitHubAppIdentity;
        secrets: LocalGitHubAppSecrets;
    }>>;
}>): Promise<ManagedGitHubAppBrokerReferenceV1 | null> {
    const bound = await bindGitHubAppBroker(input.scope, input.signal);
    if (!bound) return null;
    const { account, broker } = bound;
    try {
        const { registrationId = randomUUID(), previous, app, secrets } = await input.read();
        const { owner, githubHost, githubAppId, githubClientId, githubAppSlug } = app;
        const { privateKey, clientSecret, webhookSecret } = secrets;
        const { homeId, brokerId, homeOrigin } = broker.pin;
        if (previous && (previous.homeId !== homeId || previous.brokerId !== brokerId || !sameBrokerOwnerV1(previous.owner, owner))) {
            return connectedAccountBrokerFailure('github_app_mismatch');
        }
        const authority = await broker.authority();
        const replaces = previous && await readOwnedScopedBrokerReplacementDigest(broker, authority, owner, previous.entryDigest);
        const { signedEntry, entryDigest } = await enrollScopedBrokerEntry(broker, authority, {
            entry: {
                owner, ref: registrationRef(registrationId), authenticationModeId: GITHUB_APP_BROKER_MODE_V1,
                destination: githubHost, settings: createGitHubAppBrokerSettingsV1(githubAppId, homeOrigin),
                ...(replaces ? { replaces } : {}),
            },
            secret: {
                credentialValues: { privateKey, ...(clientSecret ? { clientSecret } : {}), ...(webhookSecret ? { webhookSecret } : {}) },
                configurationValues: { githubHost, githubAppId, githubClientId, ...(githubAppSlug ? { githubAppSlug } : {}) },
            },
        });
        return replaces && previous ? previous : await permitGitHubApp(broker, authority, signedEntry.entry, entryDigest);
    } finally {
        account.dispose();
    }
}

export type GitHubAppBrokerManifestAttempt = Readonly<{
    /** Open this App page in the person's browser. It posts `manifest` to `submitUrl`; GitHub accepts no plain link. */
    startUrl: string;
    /** Post `manifest` to this GitHub address in the person's browser. */
    submitUrl: string;
    manifest: string;
    /** GitHub returns to this App address; hand the whole address to `complete`. */
    returnUrl: string;
    entryDigest: string;
    complete: (returnedUrl: string) => Promise<ManagedGitHubAppCreateInputV1>;
    close: () => void;
}>;

/** Create the App at GitHub itself. Its keys go straight to the private credential service. */
export async function startGitHubAppBrokerManifest(input: ManagedGitHubAppManifestSetupStartInputV1 & Readonly<{
    scope: ServerAccountScope;
    enableChannels?: boolean;
    signal?: AbortSignal;
}>): Promise<GitHubAppBrokerManifestAttempt | null> {
    const bound = await bindGitHubAppBroker(input.scope, input.signal);
    if (!bound) return null;
    const { account, broker } = bound;
    const { callbackUrl, appCallbackUrl, homeOrigin } = broker.pin;
    const githubHost = 'https://github.com';
    const { owner } = input;
    const registrationId = randomUUID();
    let attempt: Awaited<ReturnType<typeof prepareInstalledScopedBrokerOAuthEntry>> = null;
    const close = () => { attempt?.close(); account.dispose(); };
    try {
        const authority = await broker.authority();
        attempt = await prepareInstalledScopedBrokerOAuthEntry(authority, {
            ...broker.pin, callbackUrl, appCallbackUrl, authorizeOrigin: githubHost, configurationValues: {},
            entry: {
                entryId: randomUUID(), entryVersion: 1, owner, ref: registrationRef(registrationId),
                authenticationModeId: GITHUB_APP_MANIFEST_BROKER_MODE_V1, destination: githubHost,
                settings: {
                    appName: input.appName.trim(), publicServerUrl: homeOrigin, githubOwner: input.githubOwner, registrationId,
                    ...(input.enableChannels ? { enableChannels: true } : {}),
                    signIn: createGitHubAppBrokerSignInSettingsV1(homeOrigin),
                },
            },
        });
        if (!attempt) return connectedAccountBrokerFailure('broker_signer_unavailable');
        const started = attempt;
        const start = started.openStart(await broker.post(HOME_BROKER_ENTRIES_PATH_V1, started.enrollment));
        const manifest = start?.form?.manifest;
        if (!start || !manifest) return connectedAccountBrokerFailure('broker_operation_unavailable');
        const startUrl = new URL(WEB_APP_GITHUB_APP_START_PATH, appCallbackUrl);
        startUrl.hash = new URLSearchParams({ submitUrl: start.url.href, manifest }).toString();
        return {
            startUrl: startUrl.href, submitUrl: start.url.href, manifest, returnUrl: appCallbackUrl, entryDigest: started.entryDigest, close,
            async complete(returnedUrl) {
                try {
                    const activation = await started.prepareActivation(returnedUrl);
                    if (!activation) return connectedAccountBrokerFailure('connected_account_oauth_completion_invalid');
                    const opened = started.openConnected(await broker.post(HOME_BROKER_ENTRIES_PATH_V1, activation));
                    const app = createdApp.safeParse(opened?.details);
                    if (!app.success) return connectedAccountBrokerFailure('broker_operation_unavailable');
                    const reference = await permitGitHubApp(broker, authority, started.signedEntry.entry, started.entryDigest);
                    return { owner, ...app.data, secrets: { broker: reference } };
                } finally {
                    close();
                }
            },
        };
    } catch (error) {
        close();
        throw error;
    }
}
