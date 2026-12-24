import type { JsonValue, PluginInvocationContext } from '@happier-dev/plugin-sdk';
import type { ConnectedAccountRef } from '@happier-dev/plugin-sdk/connected-accounts';
import { readInputPath, type PluginActionDeclaration } from '@happier-dev/plugin-sdk/actions';
import { SCM_HOSTING_ACCOUNT_CHOICE_PURPOSE_ID } from '@happier-dev/plugin-sdk/scm/hosting';
import { GITHUB_CONNECTED_ACCOUNT_PURPOSE } from './githubProviderContracts.js';

/** The finite GitHub HTTP owner consumes the same ports in either host. */
export type GithubHttpInvocationContextV1 = Pick<PluginInvocationContext, 'plugin' | 'signal' | 'invokedAtMs' | 'requestId'> & Readonly<{
  /** The portable artifact's existing activation lifetime, independent of invocation ports. */
  githubRequestLifetime?: object;
  /** The exact credential selected when admitting a portable HTTP Action. */
  githubSelectedAccount?: ConnectedAccountRef;
  /** The declared purpose that account was chosen for; the Action's own when absent. */
  githubSelectedPurpose?: string;
  /** The name the person knows that account by. */
  githubSelectedAccountName?: string;
  services: Readonly<{
    http: PluginInvocationContext['services']['http'];
    connectedAccounts: Pick<PluginInvocationContext['services']['connectedAccounts'],
      'resolveSelection' | 'getBinding' | 'materialize' | 'materializeListedAccount'>;
  }>;
}>;

type GithubSelectedAccountV1 = Readonly<{ githubSelectedAccount: ConnectedAccountRef; githubSelectedPurpose: string; githubSelectedAccountName: string }>;

/** Only "nothing chosen" is null: an account that was chosen but can't be used throws, so another login never stands in for it. */
async function readChosenGithubAccount(context: GithubHttpInvocationContextV1, purpose: string): Promise<GithubSelectedAccountV1 | null> {
  const { connectedAccounts } = context.services;
  const options = { signal: context.signal };
  let binding;
  if (connectedAccounts.resolveSelection) {
    const selection = await connectedAccounts.resolveSelection(purpose, options);
    binding = selection.credentialSource === 'connectedAccount' ? selection.binding : null;
  } else binding = await connectedAccounts.getBinding(purpose, options);
  return binding && { githubSelectedAccount: binding.account, githubSelectedPurpose: purpose, githubSelectedAccountName: binding.target.displayName };
}

/**
 * The account for an Action that declares the hosting choice: its own when one is stored for it, otherwise the one
 * chosen for GitHub repositories (Clone, push and starting Sessions use the same). Null leaves the Machine's login.
 */
export async function selectGithubRepositoryAccount(context: GithubHttpInvocationContextV1): Promise<GithubSelectedAccountV1 | null> {
  const hosting = readChosenGithubAccount(context, SCM_HOSTING_ACCOUNT_CHOICE_PURPOSE_ID);
  hosting.catch(() => {});
  return await readChosenGithubAccount(context, GITHUB_CONNECTED_ACCOUNT_PURPOSE) ?? await hosting;
}

/** The declared credential source determines whether the portable Action needs a Machine login. */
export async function selectGithubHttpCredentialSource(
  declaration: Pick<PluginActionDeclaration, 'connectedAccountPurposeBindings'>,
  input: JsonValue,
  context: GithubHttpInvocationContextV1,
  useDefaultBinding: boolean,
): Promise<Readonly<{ kind: 'account' }> & Partial<GithubSelectedAccountV1> | Readonly<{ kind: 'native' }>> {
  const purpose = declaration.connectedAccountPurposeBindings?.find(binding => binding.purpose === GITHUB_CONNECTED_ACCOUNT_PURPOSE);
  if (purpose?.nativeServicePath !== undefined && readInputPath(input, purpose.nativeServicePath) !== undefined) return { kind: 'native' };
  if (!useDefaultBinding || (purpose && readInputPath(input, purpose.path) != null)) return { kind: 'account' };
  const selected = await selectGithubRepositoryAccount(context);
  return selected ? { kind: 'account', ...selected } : { kind: 'native' };
}
