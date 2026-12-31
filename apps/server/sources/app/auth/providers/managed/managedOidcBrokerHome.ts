import { BROKER_WITHDRAW_ENTRY_PATH_V1, BrokerEntrySuccessV1Schema, sameBrokerOwnerV1 } from '@happier-dev/protocol/broker/brokerJobV1';
import { OIDC_BROKER_ACTIONS, projectOidcBrokerSignInBinding, type OidcBrokerCredentialV1 } from '@happier-dev/protocol/identity/oidcBrokerV1';
import { readHomeBrokerSignIn, startHomeBrokerSignIn, submitPrivateBrokerRequest } from '@/app/deployments/privateBroker/submitPrivateBrokerOperation';
import { oauthCallbackUrl } from '@/app/oauth/oauthCallbackUrl';
import type { IdentityProviderInstanceView } from './identityProviderInstanceLifecycle';

/** Bind the admitted Team provider to the generic browser exchange. */
export function resolveManagedOidcBrokerSignIn(instance: IdentityProviderInstanceView, publicServerUrl: string) {
    if (instance.config.kind !== 'oidc') return;
    const { brokerCredential } = instance.config;
    if (!brokerCredential || !sameBrokerOwnerV1(instance.owner, brokerCredential.owner)
        || brokerCredential.returnUrl !== oauthCallbackUrl(publicServerUrl, instance.id)) return;
    const { v, homeId, brokerId, owner, entryDigest, permission, returnUrl } = brokerCredential;
    const binding = projectOidcBrokerSignInBinding(instance.config);
    return {
        returnUrl,
        start: (signal: AbortSignal) => startHomeBrokerSignIn({
            v, homeId, brokerId, owner, entryDigest, permission, binding, kind: 'signIn.start', actionId: OIDC_BROKER_ACTIONS.signIn,
        }, signal),
        read: ({ attemptDigest, returnValue }: Readonly<{ attemptDigest: string; returnValue: string }>, signal: AbortSignal) =>
            readHomeBrokerSignIn({ attemptDigest, returnValue, v, homeId, brokerId, kind: 'signIn.read' }, signal),
    };
}

/** The authenticated Team administrator can end the reference even after the signing key is gone. */
export async function withdrawManagedOidcBrokerCredential(credential: OidcBrokerCredentialV1, signal: AbortSignal) {
    const { v, homeId, brokerId, owner, entryDigest } = credential;
    const answer = await submitPrivateBrokerRequest(
        BROKER_WITHDRAW_ENTRY_PATH_V1, { v, homeId, brokerId, owner, entryDigest },
        BrokerEntrySuccessV1Schema, signal,
    );
    return answer.ok ? answer.entryDigest === entryDigest : answer.errorCode === 'broker_credential_withdrawn';
}
