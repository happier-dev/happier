import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { GITHUB_MANAGED_PUSH_EVENT_LOCAL_ID_V1 } from '@happier-dev/plugin-sdk/events';
import type { HttpService } from '@happier-dev/plugin-sdk/http';
import {
  createHostedRepositoryWebhookSealContextV1, HostedRepositoryWebhookSetupV1Schema,
  HostedRepositoryWebhookTargetV1Schema, HostedWebhookSecretV1Schema,
  type HostedRepositoryWebhookSetupV1,
} from '@happier-dev/plugin-sdk/webhooks';
import { GITHUB_TOKEN_CREDENTIAL_KEY } from './auth/tokenKinds.js';
import { writeGithubRepositoryWebhook } from './githubManagedRepositoryWebhook.js';
import { GITHUB_REGISTER_PUSH_WEBHOOK_ACTION_ID, GITHUB_REGISTER_PUSH_WEBHOOK_LOCAL_ID } from './hostedWebhookActionIds.js';
import type { GithubApiClientV1 } from './observations/githubApiClient.js';
import { GITHUB_CONNECTED_ACCOUNT_ID, GITHUB_PLUGIN_ID, GITHUB_WEBHOOK_CONTRIBUTION_ID, GITHUB_WEBHOOK_ACTION_ID } from './observations/githubProviderContracts.js';
import { createGithubRequestHeaders } from './observations/githubRequestHeaders.js';

type ProviderInvocation = {
  http: Pick<HttpService, 'request'>;
  signal: AbortSignal;
};
type Credential = { grant: string };

function openGithubWebhookClient({ http, signal }: ProviderInvocation, { grant }: Credential) {
  return async (): Promise<Pick<GithubApiClientV1, 'request'>> => ({
    request: input => http.request({
      ...input, redirect: 'error',
      headers: createGithubRequestHeaders({ authorization: 'Bearer ' + grant, headers: input.headers }),
    }, { signal }),
  });
}

export const hostedBrokerContribution = {
  pluginId: GITHUB_PLUGIN_ID,
  operations: [{
    id: GITHUB_REGISTER_PUSH_WEBHOOK_LOCAL_ID,
    actionId: GITHUB_REGISTER_PUSH_WEBHOOK_ACTION_ID,
    effect: 'write' as const,
    repositoryWebhook: {
      contributionLocalId: GITHUB_WEBHOOK_CONTRIBUTION_ID,
      handlerActionId: GITHUB_WEBHOOK_ACTION_ID,
      eventLocalId: GITHUB_MANAGED_PUSH_EVENT_LOCAL_ID_V1,
      verifierKind: 'github_hmac_sha256_v1' as const,
    },
    prepare(value: unknown) {
      const parsed = HostedRepositoryWebhookSetupV1Schema.safeParse(value);
      if (!parsed.success || parsed.data.homeToken) return;
      const { publicUrl, repositoryId, signingSecret } = parsed.data;
      if (new URL(publicUrl).protocol !== 'https:') return;
      return async (invocation: ProviderInvocation & {
        credentials: readonly Credential[];
        openSealedInput(envelope: HostedRepositoryWebhookSetupV1['signingSecret'], context: Uint8Array,
          schema: typeof HostedWebhookSecretV1Schema): Promise<string | null>;
      }) => {
        const [credential] = invocation.credentials;
        if (!credential || invocation.credentials.length !== 1) throw new PluginError({ code: 'broker_operation_unavailable' });
        const context = createHostedRepositoryWebhookSealContextV1({
          publicUrl, repositoryId, keyId: signingSecret.keyId, actionId: GITHUB_REGISTER_PUSH_WEBHOOK_ACTION_ID,
        });
        const secret = await invocation.openSealedInput(signingSecret, context, HostedWebhookSecretV1Schema);
        if (!secret) throw new PluginError({ code: 'broker_operation_unavailable' });
        const result = await writeGithubRepositoryWebhook({ kind: 'register', repositoryId, publicUrl, signingSecret: secret },
          invocation.signal, openGithubWebhookClient(invocation, credential));
        if (result.kind !== 'registered') {
          throw new PluginError({ code: result.kind === 'unavailable' ? result.code : 'outcome_unknown' });
        }
        return { target: { repositoryId }, providerId: result.hookId };
      };
    },
    registration: {
      async remove({ target, providerId, credential, ...invocation }: ProviderInvocation & {
        target: unknown; providerId: string; credential: Credential;
      }) {
        const { repositoryId } = HostedRepositoryWebhookTargetV1Schema.parse(target);
        const result = await writeGithubRepositoryWebhook({ kind: 'remove', repositoryId, hookId: providerId },
          invocation.signal, openGithubWebhookClient(invocation, credential));
        if (result.kind !== 'removed') {
          throw new PluginError({ code: result.kind === 'unavailable' ? result.code : 'outcome_unknown' });
        }
      },
    },
  }],
  readCredentialLifecycle(service: string, mode: string) {
    if (service !== GITHUB_CONNECTED_ACCOUNT_ID || mode !== 'fine-grained-pat') return;
    return {
      async materialize({ credentialValues }: { credentialValues: Readonly<Record<string, string | null>> }) {
        const token = credentialValues[GITHUB_TOKEN_CREDENTIAL_KEY]?.trim();
        if (!token) throw new PluginError({ code: 'reconnect_required' });
        return token;
      },
      async refresh() { return { status: 'reconnectRequired' as const }; },
    };
  },
};
