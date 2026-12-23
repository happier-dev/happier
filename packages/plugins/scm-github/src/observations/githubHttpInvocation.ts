import type { JsonValue, PluginInvocationContext } from '@happier-dev/plugin-sdk';
import type { ConnectedAccountRef } from '@happier-dev/plugin-sdk/connected-accounts';
import { readInputPath, type PluginActionDeclaration } from '@happier-dev/plugin-sdk/actions';
import { GITHUB_CONNECTED_ACCOUNT_PURPOSE } from './githubProviderContracts.js';

/** The finite GitHub HTTP owner consumes the same ports in either host. */
export type GithubHttpInvocationContextV1 = Pick<PluginInvocationContext, 'plugin' | 'signal' | 'invokedAtMs' | 'requestId'> & Readonly<{
  /** The portable artifact's existing activation lifetime, independent of invocation ports. */
  githubRequestLifetime?: object;
  /** The exact credential selected when admitting a portable HTTP Action. */
  githubSelectedAccount?: ConnectedAccountRef;
  services: Readonly<{
    http: PluginInvocationContext['services']['http'];
    connectedAccounts: Pick<PluginInvocationContext['services']['connectedAccounts'],
      'getBinding' | 'materialize' | 'materializeListedAccount'>;
  }>;
}>;

/** The declared credential source determines whether the portable Action needs a Machine login. */
export async function selectGithubHttpCredentialSource(
  declaration: Pick<PluginActionDeclaration, 'connectedAccountPurposeBindings'>,
  input: JsonValue,
  context: GithubHttpInvocationContextV1,
  useDefaultBinding: boolean,
): Promise<Readonly<{ kind: 'account'; githubSelectedAccount?: ConnectedAccountRef }> | Readonly<{ kind: 'native' }>> {
  const purpose = declaration.connectedAccountPurposeBindings?.find(binding => binding.purpose === GITHUB_CONNECTED_ACCOUNT_PURPOSE);
  if (purpose?.nativeServicePath !== undefined && readInputPath(input, purpose.nativeServicePath) !== undefined) return { kind: 'native' };
  if (!useDefaultBinding || (purpose && readInputPath(input, purpose.path) != null)) return { kind: 'account' };
  const binding = await context.services.connectedAccounts.getBinding(GITHUB_CONNECTED_ACCOUNT_PURPOSE, { signal: context.signal });
  return binding ? { kind: 'account', githubSelectedAccount: binding.account } : { kind: 'native' };
}
