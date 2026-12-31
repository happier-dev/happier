import { sameBrokerOwnerV1 } from '@happier-dev/protocol/broker/brokerJobV1';
import { OIDC_BROKER_ACTIONS, projectOidcBrokerSignInBinding } from '@happier-dev/protocol/identity/oidcBrokerV1';
import { readHomeBrokerSignIn, startHomeBrokerSignIn } from '@/app/deployments/privateBroker/submitPrivateBrokerOperation';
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
