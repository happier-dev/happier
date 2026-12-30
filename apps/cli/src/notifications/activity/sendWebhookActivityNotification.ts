import { createHmac } from 'node:crypto';
import { assertCredentialRequestRedirectAllowed } from '@happier-dev/cli-common/homeTarget';
import { lookup } from 'node:dns/promises';

import { assessEndpointHostLocality, ProviderEndpointSafetyError } from '@happier-dev/protocol/providers/safety/url';
import { classifyProviderHostnameSyntax, parseProviderIpAddress } from '@happier-dev/protocol/providers/safety/locality';
import { isProviderMetadataHostname } from '@happier-dev/protocol/providers/safety/metadataDestinations';
import { buildActivityWebhookPayload } from '@happier-dev/protocol/activity/webhookPayload';
import type { AttentionPreviewBehavior } from '@happier-dev/protocol';
import type { WebhookNotificationChannelRecordV1 } from '@happier-dev/protocol/account/settings/notificationChannelRecordV1';
import type { JsonValue } from '@happier-dev/protocol/json/strictJsonValue';

import { openPinnedHttpStream, type PinnedHttpStreamTransport, type PinnedHttpStreamResponse } from '@/network/pinnedHttp';

import type { ActivityNotificationEvent } from './activityNotificationEvent';
import { buildActivityNotificationContent } from './buildActivityNotificationContent';
import { SavedSecretResolutionError, type SavedSecretMaterializerV1 } from '@/settings/secrets/savedSecretCatalog';
import { createHttpStatusError } from '@/api/client/httpStatusError';

/** DNS is a genuine system boundary; every caller may substitute it. */
export type WebhookDestinationAddressResolver = (hostname: string) => Promise<readonly string[]>;

export type WebhookActivityNotificationNetworkDependencies = Readonly<{
  resolveAddresses?: WebhookDestinationAddressResolver;
  openPinnedStream?: PinnedHttpStreamTransport;
}>;

const resolveWebhookDestinationAddresses: WebhookDestinationAddressResolver = async (hostname) => (
  (await lookup(hostname, { all: true, verbatim: true })).map((answer) => answer.address)
);

/**
 * Keeps the bound the previous global-`fetch` transport applied — undici caps
 * header and body waits at 300s — because `node:http` applies none. An
 * unresponsive receiver otherwise holds this socket and the sequential channel
 * loop behind it forever.
 */
const WEBHOOK_REQUEST_WALL_TIME_MS = 300_000;

type AdmittedWebhookDestination = Readonly<{
  url: string;
  validatedAddresses: readonly string[];
}>;

/** This failure is known to precede the outbound effect, unlike a transport failure. */
export class WebhookDestinationAdmissionError extends Error {
  constructor(cause: unknown) {
    super(cause instanceof Error ? cause.message : 'Webhook destination rejected', { cause });
    this.name = 'WebhookDestinationAdmissionError';
  }
}

/** Admission and delivery use the same canonical SavedSecret material owner. */
export function resolveWebhookNotificationSigningSecret(input: Readonly<{
  channel: WebhookNotificationChannelRecordV1;
  savedSecretMaterializer?: SavedSecretMaterializerV1;
}>) {
  const reference = input.channel.signingSecretRef;
  if (reference === null) return null;
  const resolved = input.savedSecretMaterializer?.resolve(reference) ?? { status: 'temporarily_unavailable' as const };
  if (resolved.status !== 'ready') throw new SavedSecretResolutionError({ reference, status: resolved.status,
    consumer: 'notification-channel', field: 'signingSecretRef' });
  return { reference, value: resolved.value, fingerprint: resolved.fingerprint };
}

/**
 * Admits one webhook destination through the canonical host-locality owner and
 * carries the exact admitted answers to the pinned socket owner, so the address
 * this decision saw is the address the connection uses. Resolving again at the
 * socket would reopen the window this check closes.
 *
 * Notifications require HTTPS for public destinations: their automatic payload
 * carries Session previews and a channel HMAC. Explicitly authored JSON Actions
 * may use HTTP, and a name in the person's own network: they wrote the address
 * themselves. Both use the same host-locality and pinned-socket policy, which
 * refuses cloud metadata addresses. A notification's non-public destination is
 * admitted only when the configured URL itself names it — a literal address, or
 * a `localhost` host that the locality owner confirms resolves wholly inside
 * loopback. A name that merely *resolves* into loopback, private, link-local or
 * an unsafe range is refused, so DNS cannot turn a public-looking channel into a
 * request against the machine's own network.
 */
async function admitWebhookDestination(
  rawUrl: string,
  resolveAddresses: WebhookDestinationAddressResolver,
  requirePublicHttps: boolean,
): Promise<AdmittedWebhookDestination> {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Webhook notification destination must use HTTP or HTTPS');
  }
  if (parsed.username || parsed.password) {
    throw new Error('Webhook notification destination must not contain URL credentials');
  }
  const hostname = parsed.hostname.replace(/^\[|\]$/gu, '').toLowerCase().replace(/\.$/u, '');
  if (isProviderMetadataHostname(hostname)) {
    throw new Error('Webhook notification destination rejected (unsafe_address)');
  }
  const literalAddress = parseProviderIpAddress(hostname);
  const resolvedAddresses = literalAddress ? undefined : await resolveAddresses(hostname);

  let assessed: ReturnType<typeof assessEndpointHostLocality>;
  try {
    assessed = assessEndpointHostLocality({
      hostname,
      literalAddress,
      ...(resolvedAddresses ? { resolvedAddresses } : {}),
    });
  } catch (error) {
    if (error instanceof ProviderEndpointSafetyError) {
      throw new Error(`Webhook notification destination rejected (${error.code})`);
    }
    throw error;
  }

  if (assessed.locality === 'public') {
    if (requirePublicHttps && parsed.protocol !== 'https:') {
      throw new Error('Webhook notification destination must use HTTPS');
    }
  } else if (requirePublicHttps && literalAddress === null && classifyProviderHostnameSyntax(hostname) !== 'loopback') {
    throw new Error('Webhook notification destination resolved to a non-public address');
  }

  return Object.freeze({
    url: parsed.toString(),
    validatedAddresses: Object.freeze([...assessed.resolvedAddresses]),
  });
}

/** The one destination admission and pinned POST path for notifications and JSON Actions. */
async function openWebhookPostAsync(params: Readonly<{
  url: string; body: Buffer; headers: Readonly<Record<string, string>>;
  requirePublicHttps: boolean;
  beforeOpen?: () => void | Promise<void>;
  signal?: AbortSignal; wallTimeMs?: number; network?: WebhookActivityNotificationNetworkDependencies;
}>): Promise<PinnedHttpStreamResponse> {
  params.signal?.throwIfAborted();
  let destination: AdmittedWebhookDestination;
  try {
    destination = await admitWebhookDestination(params.url,
      params.network?.resolveAddresses ?? resolveWebhookDestinationAddresses, params.requirePublicHttps);
  } catch (error) {
    throw new WebhookDestinationAdmissionError(error);
  }
  params.signal?.throwIfAborted();
  await params.beforeOpen?.();
  return (params.network?.openPinnedStream ?? openPinnedHttpStream)({
    url: destination.url, validatedAddresses: destination.validatedAddresses,
    method: 'POST', headers: params.headers, body: params.body,
    signal: params.signal ?? new AbortController().signal,
    ...(params.wallTimeMs === undefined ? {} : { wallTimeMs: params.wallTimeMs }),
  });
}

export async function postWebhookJsonAsync(params: Readonly<{
  url: string; body: JsonValue; idempotencyKey: string; signal?: AbortSignal;
  network?: WebhookActivityNotificationNetworkDependencies;
}>): Promise<Readonly<{ status: number; body: string }>> {
  const body = Buffer.from(JSON.stringify(params.body), 'utf8');
  const response = await openWebhookPostAsync({ ...params, body, requirePublicHttps: false, headers: {
    'content-type': 'application/json', 'content-length': String(body.byteLength),
    'idempotency-key': params.idempotencyKey,
  } });
  try {
    const chunks: Uint8Array[] = [];
    for (;;) {
      const chunk = await response.read();
      if (chunk === null) break;
      chunks.push(chunk);
    }
    return { status: response.status, body: Buffer.concat(chunks).toString('utf8') };
  } finally {
    response.cancel();
  }
}

export async function sendWebhookActivityNotificationAsync(params: Readonly<{
  channel: WebhookNotificationChannelRecordV1;
  event: Exclude<ActivityNotificationEvent, { topic: 'plugin_notification' }>;
  savedSecretMaterializer?: SavedSecretMaterializerV1;
  assertCurrent?: () => void | Promise<void>;
  nowMs?: () => number;
  network?: WebhookActivityNotificationNetworkDependencies;
  previewBehavior?: AttentionPreviewBehavior;
  signal?: AbortSignal;
}>): Promise<void> {
  const built = buildActivityNotificationContent(params.event, {
    readyIncludeMessageText: params.channel.readyIncludeMessageText !== false,
    requestIncludeMessageText: params.channel.requestIncludeMessageText !== false,
    previewBehavior: params.previewBehavior,
  });
  const request = params.event.topic === 'permission_request' || params.event.topic === 'user_action_request'
    ? {
      requestId: params.event.requestId,
      kind: params.event.topic === 'user_action_request' ? 'user_action' as const : 'permission' as const,
      toolName: params.event.toolName,
      toolDetails: built.toolDetails ?? null,
    }
    : null;
  const payload = buildActivityWebhookPayload({
    // Only the canonical content builder's privacy-admitted projection leaves
    // the process; raw Account evidence never bypasses preview policy.
    ...(params.event.topic === 'connected_service_usage' || params.event.topic === 'resource_limit' || params.event.topic === 'service_health' ? { metadata: built.data } : {}),
    ...(params.event.topic === 'notify_me' ? { notificationOpen: params.event.open } : {}),
    ...(params.event.topic === 'follow_update' ? { follow: params.event.follow } : {}),
    channelId: params.channel.id,
    createdAt: (params.nowMs ?? (() => Date.now()))(),
    topic: params.event.topic,
    content: {
      title: built.title,
      body: built.body,
    },
    session: 'sessionId' in params.event && params.event.sessionId ? {
      sessionId: params.event.sessionId,
      title: params.previewBehavior === 'status_only' || !('sessionTitle' in params.event) ? null : params.event.sessionTitle ?? null,
    } : null,
    request,
    workflowRun: params.event.topic === 'workflow_run_update'
      ? {
        runId: params.event.runId,
        updateKind: params.event.updateKind,
        ...(params.event.reason ? { reason: params.event.reason } : {}),
        ...(params.event.review ? { review: params.event.review } : {}),
      }
      : null,
  });
  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    'content-length': String(body.byteLength),
  };
  const signingSecret = resolveWebhookNotificationSigningSecret(params);
  if (signingSecret) {
    headers['x-happier-signature-256'] = `sha256=${createHmac('sha256', signingSecret.value).update(body).digest('hex')}`;
  }

  const response = await openWebhookPostAsync({ url: params.channel.url, body, headers, requirePublicHttps: true,
    beforeOpen: async () => {
      await params.assertCurrent?.();
      if (!signingSecret) return;
      const current = params.savedSecretMaterializer?.recheck(signingSecret.reference, signingSecret.fingerprint)
        ?? { status: 'temporarily_unavailable' as const };
      if (current.status !== 'ready') throw new SavedSecretResolutionError({ reference: signingSecret.reference,
        status: current.status, consumer: 'notification-channel', field: 'signingSecretRef' });
    },
    signal: params.signal, wallTimeMs: WEBHOOK_REQUEST_WALL_TIME_MS, ...(params.network ? { network: params.network } : {}) });
  response.cancel();
  assertCredentialRequestRedirectAllowed(response.status);
  if (response.status < 200 || response.status >= 300) {
    throw createHttpStatusError(response.status, `Webhook notification failed with status ${response.status}`);
  }
}
