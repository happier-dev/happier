import { resolveBrokerOAuthCallbackV1 } from '@happier-dev/protocol/broker/brokerOAuthV1';
import { resolveHomeOAuthCallbackUrlV1 } from '@happier-dev/protocol/connect/oauthAuthorizationResponse';
import {
    OIDC_BROKER_ACTIONS, OIDC_BROKER_PLUGIN_ID, OIDC_BROKER_SECRET_MODE, OIDC_BROKER_SERVICE_ID,
    projectOidcBrokerSignInBinding, type OidcBrokerCredentialV1,
} from '@happier-dev/protocol/identity/oidcBrokerV1';
import type { ManagedIdentityProviderOwnerV1, ManagedOidcProviderConfigV1 } from '@happier-dev/protocol/identity/providers';
import { randomUUID } from '@/platform/randomUUID';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { bindUiBrokerAccount, connectedAccountBrokerFailure, inspectUiDeploymentBrokerProfileCustody } from './connectedAccountBroker';
import { enrollScopedBrokerEntry, grantScopedBrokerPermission, readScopedBrokerEntryDigest } from './scopedBrokerEnrollment';

/**
 * Where the client secret of a Team's provider goes: undefined when the Home keeps it, null when this App cannot
 * reach the service that keeps it. The service's callback address follows the issuer.
 */
export function readManagedOidcSecretService(scope: ServerAccountScope, owner: ManagedIdentityProviderOwnerV1, issuer: string):
    Readonly<{ callbackUrl: string | null }> | null | undefined {
    if (owner.kind !== 'team') return undefined;
    const custody = inspectUiDeploymentBrokerProfileCustody(resolveServerProfileScopeIdForIdentifier(scope.serverId));
    if (custody.kind === 'none') return undefined;
    if (custody.kind !== 'bound') return null;
    return { callbackUrl: resolveBrokerOAuthCallbackV1(custody.pin.callbackUrl, issuer.trim())?.href ?? null };
}

export async function prepareManagedOidcBrokerCredential(input: Readonly<{
    scope: ServerAccountScope;
    owner: { kind: 'home' } | { kind: 'team'; teamId: string };
    config?: ManagedOidcProviderConfigV1;
    clientSecret: string;
    previous?: { id: string; credential: OidcBrokerCredentialV1; mode: 'replace' | 'fresh' };
    signal?: AbortSignal;
}>): Promise<{ id: string; brokerCredential: OidcBrokerCredentialV1 } | null> {
    const { owner, scope, config, previous, signal } = input;
    const serverId = resolveServerProfileScopeIdForIdentifier(scope.serverId);
    const profileCustody = inspectUiDeploymentBrokerProfileCustody(serverId);
    if (profileCustody.kind === 'none' && !previous) return null;
    if (owner.kind !== 'team' || !config) return connectedAccountBrokerFailure('broker_operation_unavailable');
    const account = await captureLazyActionAccountContext(serverId, signal, undefined, { ...scope, serverId });
    try {
        const custody = bindUiBrokerAccount(account, signal);
        if (custody.kind !== 'bound') {
            return connectedAccountBrokerFailure(previous ? 'broker_signer_unavailable' : 'broker_operation_unavailable');
        }
        const { broker } = custody;
        const { homeId, brokerId } = broker.pin;
        if (previous && (previous.credential.homeId !== homeId || previous.credential.brokerId !== brokerId
            || previous.credential.owner.teamId !== owner.teamId)) {
            return connectedAccountBrokerFailure('broker_signer_unavailable');
        }
        const id = previous?.id ?? randomUUID();
        const returnUrl = resolveHomeOAuthCallbackUrlV1(broker.pin.homeOrigin, id);
        if (previous && previous.credential.returnUrl !== returnUrl) return connectedAccountBrokerFailure('broker_signer_unavailable');
        const callbackUrl = resolveBrokerOAuthCallbackV1(broker.pin.callbackUrl, config.issuer)?.href;
        if (!callbackUrl) return connectedAccountBrokerFailure('invalid_parameters');

        const authority = await broker.authority();
        const replaces = previous?.mode === 'replace'
            ? await readScopedBrokerEntryDigest(broker, owner, previous.credential.entryDigest)
            : undefined;
        const { signedEntry, entryDigest } = await enrollScopedBrokerEntry(broker, authority, {
            entry: {
                owner, ref: { service: { pluginId: OIDC_BROKER_PLUGIN_ID, localId: OIDC_BROKER_SERVICE_ID }, accountId: id },
                authenticationModeId: OIDC_BROKER_SECRET_MODE, destination: config.issuer,
                settings: { signIn: { [OIDC_BROKER_ACTIONS.signIn]: { binding: projectOidcBrokerSignInBinding(config), returnUrl } } },
                ...(replaces ? { replaces } : {}),
            },
            secret: { credentialValues: { clientSecret: input.clientSecret }, configurationValues: {} },
        });
        if (previous?.mode === 'replace') return { id, brokerCredential: previous.credential };
        const permission = await grantScopedBrokerPermission(broker, authority, signedEntry.entry, entryDigest, [OIDC_BROKER_ACTIONS.signIn]);
        return { id, brokerCredential: { v: 1, homeId, brokerId, owner, entryDigest, permission, callbackUrl, returnUrl } };
    } finally {
        account.dispose();
    }
}
