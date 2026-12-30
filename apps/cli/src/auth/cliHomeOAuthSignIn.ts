import { isHappierCloudServerUrl } from '@happier-dev/cli-common/happierCloud';
import { CredentialRequestRedirectError, fetchWithCredentialRedirectRefusal } from '@happier-dev/cli-common/homeTarget';
import { HAPPIER_CLOUD_TERMS_VERSION } from '@happier-dev/protocol/auth/hostedTermsAcceptance';
import { deriveAccountMachineKeyFromRecoverySecret } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';

import { executeCliOAuthSignIn } from '@/auth/accountService/cliAccountServiceAuth';
import { assertRecoveryKeySignInAllowed } from '@/auth/assertRecoveryKeySignInAllowed';
import { presentNewRecoveryKey } from '@/auth/presentNewRecoveryKey';
import { signInWithUnansweredKey } from '@/auth/signInWithUnansweredKey';
import type { OpenTerminalProvisioningResponseResult } from '@/auth/terminalProvisioningResponse';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { promptInput } from '@/terminal/prompts/promptInput';
import { fetchWithConfiguredHomeTransport } from '@/utils/proxy/resolveHomeTransportForUrl';

type HomeOAuthSignInResult = Readonly<{
  kind: 'authenticated';
  token: string;
  opened: OpenTerminalProvisioningResponseResult;
  createdWith?: Uint8Array;
}> | Readonly<{ kind: 'restore' | 'refused' | 'declined' | 'keyless-disabled' }>
  | Readonly<{ kind: 'signup-disabled'; reason?: 'username-required' }>;

export async function signInWithAutomaticCliHomeOAuth(input: Readonly<{
  method: Parameters<typeof executeCliOAuthSignIn>[0]['method'];
  runtimeOrigin: string;
  canonicalServerUrl: string;
  serverIdentityId: string;
  serverId: string;
  signal?: AbortSignal;
  current(): boolean;
  isInteractive: boolean;
}>): Promise<HomeOAuthSignInResult> {
  const { runtimeOrigin, canonicalServerUrl, serverIdentityId, signal } = input;
  const hosted = isHappierCloudServerUrl(canonicalServerUrl);
  const request = (path: string, init?: RequestInit): Promise<Response> => {
    signal?.throwIfAborted();
    if (!input.current()) throw new Error('Home selection changed during sign-in');
    return fetchWithCredentialRedirectRefusal(
      `${runtimeOrigin.replace(/\/+$/u, '')}${path}`, init, fetchWithConfiguredHomeTransport,
    );
  };
  const result = await executeCliOAuthSignIn({
    method: input.method,
    target: {
      kind: 'home', canonicalServerUrl, serverIdentityId,
      async confirmProvision(mode) {
        if (!input.isInteractive || !input.current()) return false;
        if (mode === 'keyed') await assertRecoveryKeySignInAllowed(input.serverId);
        const account = mode === 'keyless' ? 'an account without encryption'
          : hosted ? 'a Happier account' : 'an encrypted account';
        const prompt = hosted
          ? `Create ${account} and accept the Happier Terms of Service (https://docs.happier.dev/legal/terms) [y/N]? `
          : `Create ${account} [y/N]? `;
        const accepted = await promptInput(prompt, { signal });
        return /^y(?:es)?$/iu.test(accepted.trim())
          ? hosted ? { termsAcceptance: { version: HAPPIER_CLOUD_TERMS_VERSION } } : {}
          : false;
      },
    },
    request, signal,
  }).catch((error: unknown) => {
    signal?.throwIfAborted();
    if (error instanceof CredentialRequestRedirectError) throw error;
    return { kind: 'unavailable' as const };
  });
  if (result.kind === 'key_required') return { kind: 'restore' };
  if (result.kind === 'declined' || result.kind === 'signup-disabled' || result.kind === 'keyless-disabled') return result;
  if (result.kind !== 'finalized' && result.kind !== 'unanswered') return { kind: 'refused' };
  if (result.kind === 'finalized' && !result.recoveryKey) {
    return result.usedKeyedMode ? { kind: 'restore' } : {
      kind: 'authenticated', token: result.token, opened: { type: 'tokenOnly', authenticated: true },
    };
  }

  const key = result.recoveryKey;
  if (!key) return { kind: 'refused' };
  try {
    let token: string | null;
    let keyShown = false;
    if (result.kind === 'unanswered') {
      const { authenticateExistingAccountWithLegacySecret } = await import('@/cli/commands/auth/nativeEmail');
      ({ signedIn: token, keyShown } = await signInWithUnansweredKey(key, {
        name: 'Home', signal,
        signIn: () => runWithServerHttpBaseUrl(runtimeOrigin, () => {
          if (!input.current()) throw new Error('Home selection changed during sign-in');
          return authenticateExistingAccountWithLegacySecret({
            secret: key, serverApiUrl: runtimeOrigin, canonicalServerUrl, serverIdentityId, signal, credentialKind: 'account',
          });
        }),
      }));
    } else {
      token = result.token;
    }
    if (!token) return { kind: 'refused' };
    if (!keyShown) presentNewRecoveryKey(key);
    return {
      kind: 'authenticated', token, createdWith: new Uint8Array(key),
      opened: {
        type: 'dataKey', key: deriveAccountMachineKeyFromRecoverySecret(key),
        contentRoot: deriveAccountContentRootV2(key), authenticated: true,
      },
    };
  } finally {
    key.fill(0);
  }
}
