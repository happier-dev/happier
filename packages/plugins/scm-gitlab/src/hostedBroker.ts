import { PluginError } from '@happier-dev/plugin-sdk/errors';
import type { HttpRequest, HttpService } from '@happier-dev/plugin-sdk/http';
import {
  createHostedRepositoryWebhookSealContextV1,
  HostedRepositoryWebhookSetupV1Schema,
  HostedRepositoryWebhookTargetV1Schema,
  HostedWebhookSecretV1Schema,
  type HostedRepositoryWebhookSetupV1,
} from '@happier-dev/plugin-sdk/webhooks';
import {
  GITLAB_ORIGIN_CONFIGURATION_FIELD, GITLAB_PERSONAL_ACCESS_TOKEN_MODE_ID,
  GITLAB_SELF_HOSTED_PERSONAL_ACCESS_TOKEN_MODE_ID, GITLAB_TOKEN_CREDENTIAL_KEY,
} from './auth/connectedAccountRuntime.js';
import { GITLAB_READ_PUSH_WEBHOOK_SIGNING_ACTION_ID, GITLAB_READ_PUSH_WEBHOOK_SIGNING_LOCAL_ID,
  GITLAB_REGISTER_PUSH_WEBHOOK_ACTION_ID, GITLAB_REGISTER_PUSH_WEBHOOK_LOCAL_ID } from './hostedWebhookActionIds.js';
import { GITLAB_CONNECTED_ACCOUNT_SERVICE } from '@happier-dev/plugin-sdk/connected-accounts';
import { GITLAB_WEBHOOK_CONTRIBUTION_ID, normalizeGitlabWebhookDelivery } from './events.js';
import { GITLAB_EVENT_ACTION_IDS, GITLAB_EVENT_LOCAL_IDS } from './eventActionIds.js';
import { GITLAB_PUBLIC_ORIGIN, normalizeGitlabConfiguredBaseUrl } from './triage/origin.js';

type ProviderInvocation = {
  http: Pick<HttpService, 'request'>;
  signal: AbortSignal;
};
type Credential = {
  grant: string;
  scope: { authenticationModeId: string; settings: Readonly<Record<string, unknown>> };
};

function openGitlabApi({ http, signal }: ProviderInvocation, { grant, scope }: Credential, repositoryOrigin?: string) {
  const configured = scope.settings[GITLAB_ORIGIN_CONFIGURATION_FIELD];
  const base = scope.authenticationModeId === GITLAB_PERSONAL_ACCESS_TOKEN_MODE_ID ? GITLAB_PUBLIC_ORIGIN
    : typeof configured === 'string' ? normalizeGitlabConfiguredBaseUrl(configured)?.normalized : undefined;
  if (!base || (repositoryOrigin && normalizeGitlabConfiguredBaseUrl(repositoryOrigin)?.normalized !== base)) throw new PluginError({ code: 'gitlab_origin_undeclared' });
  return (method: HttpRequest['method'], path: string, body?: Uint8Array<ArrayBuffer>) => http.request({
    url: base + '/api/v4' + path,
    method, redirect: 'error',
    headers: {
      Authorization: 'Bearer ' + grant, Accept: 'application/json',
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body }),
  }, { signal });
}

function openProjectHooks(invocation: ProviderInvocation, credential: Credential, repositoryId: string, repositoryOrigin?: string) {
  const request = openGitlabApi(invocation, credential, repositoryOrigin);
  const path = '/projects/' + repositoryId + '/hooks';
  return (method: HttpRequest['method'], hookId?: string, body?: Uint8Array<ArrayBuffer>) =>
    request(method, hookId === undefined ? path : path + '/' + hookId, body);
}

function readRecord(bytes: Uint8Array): Readonly<Record<string, unknown>> {
  try {
    const value: unknown = JSON.parse(new TextDecoder().decode(bytes));
    if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
      return value as Readonly<Record<string, unknown>>;
    }
  } catch {
    // Malformed provider replies cannot confirm a write.
  }
  return {};
}

async function removeHook(projectHooks: ReturnType<typeof openProjectHooks>, hookId: string) {
  if (!/^[1-9][0-9]*$/u.test(hookId)) throw new PluginError({ code: 'broker_operation_unavailable' });
  const result = await projectHooks('DELETE', hookId);
  if (result.status !== 204) throw new PluginError({ code: 'gitlab_webhook_removal_unconfirmed' });
}

export const hostedBrokerContribution = {
  pluginId: GITLAB_CONNECTED_ACCOUNT_SERVICE.pluginId,
  operations: [{
    id: GITLAB_READ_PUSH_WEBHOOK_SIGNING_LOCAL_ID,
    actionId: GITLAB_READ_PUSH_WEBHOOK_SIGNING_ACTION_ID,
    effect: 'read' as const,
    personSetupOnly: true as const,
    prepare(origin: unknown) {
      if (typeof origin !== 'string' || !normalizeGitlabConfiguredBaseUrl(origin)) return;
      return async (invocation: ProviderInvocation & { credentials: readonly Credential[] }) => {
        const [credential] = invocation.credentials;
        if (!credential || invocation.credentials.length !== 1) throw new PluginError({ code: 'broker_operation_unavailable' });
        const response = await openGitlabApi(invocation, credential, origin)('GET', '/version');
        const { version } = readRecord(response.body);
        const major = typeof version === 'string' ? /^(\d+)\./u.exec(version)?.[1] : undefined;
        if (response.status !== 200 || major === undefined) throw new PluginError({ code: 'gitlab_webhook_setup_failed' });
        // The created hook must still attest that its signing token was installed.
        return { supportsSigning: Number(major) >= 19 };
      };
    },
  }, {
    id: GITLAB_REGISTER_PUSH_WEBHOOK_LOCAL_ID,
    actionId: GITLAB_REGISTER_PUSH_WEBHOOK_ACTION_ID,
    effect: 'write' as const,
    repositoryWebhook: {
      contributionLocalId: GITLAB_WEBHOOK_CONTRIBUTION_ID,
      handlerActionId: GITLAB_EVENT_ACTION_IDS.webhook,
      eventLocalId: GITLAB_EVENT_LOCAL_IDS.push,
      verifierKind: 'standard_webhooks_v1' as const,
      homeTokenVerifierKind: 'gitlab_token_v1' as const,
      projectEvent({ rawBody, occurrenceId, verifiedAt, signedAt, repositoryOrigin }: {
        rawBody: Uint8Array; occurrenceId: string; verifiedAt: number; signedAt?: number; repositoryOrigin?: string;
      }) {
        if (!repositoryOrigin || readRecord(rawBody).object_kind !== 'push') return null;
        try {
          const delivery = normalizeGitlabWebhookDelivery({ eventType: 'Push Hook', providerDeliveryId: occurrenceId,
            receivedAtMs: signedAt ?? verifiedAt, rawBody, baseUrl: repositoryOrigin });
          if (!delivery || !('ref' in delivery.payload)) return null;
          const { repository, ref, after } = delivery.payload;
          return { kind: 'push', facts: { repository: { repositoryId: repository.repositoryId,
            nameWithOwner: repository.nameWithOwner, baseUrl: repository.baseUrl, kind: 'gitlab' }, ref, after } };
        } catch {
          return null;
        }
      },
    },
    prepare(value: unknown) {
      const parsed = HostedRepositoryWebhookSetupV1Schema.safeParse(value);
      if (!parsed.success) return;
      const { publicUrl, repositoryId, repositoryOrigin, signingSecret, homeToken } = parsed.data;
      if (new URL(publicUrl).protocol !== 'https:') return;
      return async (invocation: ProviderInvocation & {
        credentials: readonly Credential[];
        openSealedInput(envelope: HostedRepositoryWebhookSetupV1['signingSecret'], context: Uint8Array,
          schema: typeof HostedWebhookSecretV1Schema): Promise<string | null>;
      }) => {
        const [credential] = invocation.credentials;
        if (!credential || invocation.credentials.length !== 1) throw new PluginError({ code: 'broker_operation_unavailable' });
        const context = createHostedRepositoryWebhookSealContextV1({
          publicUrl, repositoryId, repositoryOrigin, homeToken, keyId: signingSecret.keyId, actionId: GITLAB_REGISTER_PUSH_WEBHOOK_ACTION_ID,
        });
        const secret = await invocation.openSealedInput(signingSecret, context, HostedWebhookSecretV1Schema);
        if (!secret) throw new PluginError({ code: 'broker_operation_unavailable' });

        const projectHooks = openProjectHooks(invocation, credential, repositoryId, repositoryOrigin);
        const created = await projectHooks('POST', undefined, new TextEncoder().encode(JSON.stringify({
          url: publicUrl, push_events: true, enable_ssl_verification: true,
          ...(homeToken ? { token: secret } : { signing_token: secret }),
        })));
        if (created.status !== 201) throw new PluginError({
          code: created.status === 401 || created.status === 403 ? 'gitlab_insufficient_permission' : 'gitlab_webhook_setup_failed',
        });
        const { id } = readRecord(created.body);
        if (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 1) throw new PluginError({ code: 'outcome_unknown' });
        const providerId = String(id);
        if (homeToken) return { target: { repositoryId }, providerId };
        const saved = await projectHooks('GET', providerId);
        if (saved.status !== 200 || readRecord(saved.body).signing_token_present !== true) {
          await removeHook(projectHooks, providerId);
          throw new PluginError({
            code: saved.status === 200 ? 'gitlab_webhook_signing_unavailable' : 'gitlab_webhook_setup_failed',
          });
        }
        return { target: { repositoryId }, providerId };
      };
    },
    registration: {
      async remove({ target, providerId, credential, ...invocation }: ProviderInvocation & {
        target: unknown; providerId: string; credential: Credential;
      }) {
        const { repositoryId } = HostedRepositoryWebhookTargetV1Schema.parse(target);
        await removeHook(openProjectHooks(invocation, credential, repositoryId), providerId);
      },
    },
  }],
  readCredentialLifecycle(service: string, mode: string) {
    if (service !== GITLAB_CONNECTED_ACCOUNT_SERVICE.localId
      || (mode !== GITLAB_PERSONAL_ACCESS_TOKEN_MODE_ID && mode !== GITLAB_SELF_HOSTED_PERSONAL_ACCESS_TOKEN_MODE_ID)) return;
    return {
      async materialize({ credentialValues }: { credentialValues: Readonly<Record<string, string | null>> }) {
        const token = credentialValues[GITLAB_TOKEN_CREDENTIAL_KEY]?.trim();
        if (!token) throw new PluginError({ code: 'reconnect_required' });
        return token;
      },
      async refresh() { return { status: 'reconnectRequired' as const }; },
    };
  },
};
