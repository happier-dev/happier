import type { ExternalActionExecutionAuthorizationV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { REQUESTER_ADMITTED_FACTS_UNAVAILABLE } from '@/agent/runtime/session/process/agentRuntimeDaemonServiceProtocol';
import { readRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { resolveWidgetMentionReferences, type WidgetMentionReference } from '@/agent/runtime/turns/resolveWidgetMentionReferences';
import type { StructuredInputCatalogReaders } from '@/agent/runtime/turns/resolveStructuredInputProviderContext';
import { fetchServerFeaturesSnapshot, type CliServerFeaturesSnapshot } from '@/features/serverFeaturesClient';
import { createCliActionDeps } from '@/session/actions/createCliActionDeps';
import type { SavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';

type ReferenceAction = NonNullable<StructuredInputCatalogReaders['readReferenceAction']>;

type RequesterReferenceScope = Readonly<{
  operationContext: SavedSecretOperationContextV1;
  home: Readonly<{ serverId: string; serverIdentityId: string }>;
  accountEncryptionMode: 'plain' | 'e2ee';
  resolveServerFeaturesSnapshot?: () => Promise<CliServerFeaturesSnapshot>;
  signal: AbortSignal;
  isCurrent: () => boolean | Promise<boolean>;
}>;

/** Runs mention lookups as the requester, against the requester's Home. */
async function withRequesterReferenceReads<Result>(
  { operationContext, home, accountEncryptionMode, resolveServerFeaturesSnapshot, signal, isCurrent }: RequesterReferenceScope,
  use: (read: (id: Parameters<ReferenceAction>[0], input: unknown) => Promise<unknown>) => Promise<Result>,
): Promise<Result | null> {
  const { credentials, serverHttpBaseUrl } = operationContext;
  if (credentials.encryptionUnavailable || !await isCurrent()) return null;
  return await runWithServerHttpBaseUrl(serverHttpBaseUrl, async () => {
    const actions = createActionExecutor(createCliActionDeps({
      ...home, sessionId: 'cli-global', token: credentials.token, credentials, serverHttpBaseUrl, savedSecretOperationContext: operationContext,
      mode: accountEncryptionMode, ctx: null,
      admittedAccountEncryptionMode: accountEncryptionMode, isCredentialCurrent: isCurrent,
      ...(resolveServerFeaturesSnapshot ? { resolveServerFeaturesSnapshot } : {}),
    }));
    return await use(async (id, input) => {
      signal.throwIfAborted();
      const outcome = await actions.execute(id, input, { surface: 'cli', authority: 'account_automation',
        actionCaller: { kind: 'host' }, serverIdentityId: home.serverIdentityId, signal });
      signal.throwIfAborted();
      return outcome.ok ? outcome.result : outcome;
    });
  });
}

/** The retained requester opens only the reference label and availability. */
export async function readAdmittedWidgets({ references, ...scope }: RequesterReferenceScope & Readonly<{
  references: readonly WidgetMentionReference[];
}>) {
  return await withRequesterReferenceReads(scope, async read => await resolveWidgetMentionReferences(references, read));
}

/** A Run whose requester isn't the Session's reads mentions under its own authorization. */
export async function readAdmittedRunReference(
  authorization: ExternalActionExecutionAuthorizationV1 | undefined,
  actionId: Parameters<ReferenceAction>[0],
  input: unknown,
  signal: AbortSignal = new AbortController().signal,
): Promise<unknown> {
  const unavailable = { ok: false, errorCode: REQUESTER_ADMITTED_FACTS_UNAVAILABLE } as const;
  const requester = readRequesterAccountActionContext(authorization);
  const projection = authorization?.requesterAccountProjection;
  if (!requester?.accountSettingsContext || !projection || !authorization) return unavailable;
  const operationContext = requester.savedSecretOperationContext;
  return await withRequesterReferenceReads({ operationContext, signal,
    // Workflows open only where this Home has them enabled.
    resolveServerFeaturesSnapshot: async () => await fetchServerFeaturesSnapshot({
      serverUrl: operationContext.serverHttpBaseUrl, token: operationContext.credentials.token, signal }),
    home: { serverId: projection.serverId, serverIdentityId: authorization.binding.serverIdentityId },
    accountEncryptionMode: projection.accountEncryptionMode,
    isCurrent: () => operationContext.isCurrent(signal),
  }, async read => await read(actionId, input)) ?? unavailable;
}
