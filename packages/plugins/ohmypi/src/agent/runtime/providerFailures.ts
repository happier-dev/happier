import { buildQualifiedPluginContributionKey, type PluginDiagnosticData } from '@happier-dev/plugin-sdk';
import {
  buildAgentProviderLimitDiagnostic,
  type AgentConnectedAccountRuntimeFailureClassificationV1,
} from '@happier-dev/plugin-sdk/agents/runtime';
import { parseProviderResetAt } from '@happier-dev/plugin-sdk/connected-accounts';

type ServiceIdentity = Readonly<{ pluginId: string; localId: string }>;

/**
 * oh-my-pi holds several connected services in one runtime and sends a failed turn's `errorMessage` as one plain
 * assistant chunk ending with `end_turn`, without the provider, model or status (observed: can1357/oh-my-pi 49dc75e819b0
 * packages/coding-agent/src/modes/acp/acp-agent.ts:2228-2251, modes/acp/acp-event-mapper.ts:334-341). Only texts that
 * name their provider can be attributed; these are its Codex handler's (packages/ai/src/providers/openai-codex/
 * response-handler.ts:72-91). The whole reply must be the message, so quoted text never matches.
 */
const PROVIDER_FAILURES: readonly Readonly<{
  nativeProvider: string;
  pattern: RegExp;
  kind: 'usage_limit' | 'rate_limit';
}>[] = [
  { nativeProvider: 'openai-codex', kind: 'usage_limit',
    pattern: /^You have hit your ChatGPT usage limit(?: \([a-z0-9][a-z0-9 _-]{0,31} plan\))?\.(?: Try again in ~\d{1,9} min\.)?$/u },
  { nativeProvider: 'openai-codex', kind: 'rate_limit', pattern: /^ChatGPT rate limit exceeded\.(?: Try again in ~\d{1,9} min\.)?$/u },
];

/**
 * Projects a terminal provider failure onto the selected account it names. `servicesByNativeProvider` holds the
 * services this launch materialized, keyed by the oh-my-pi provider each one serves.
 */
export function createOhMyPiOutputDiagnosticProjector(servicesByNativeProvider: ReadonlyMap<string, ServiceIdentity>) {
  return (text: string): PluginDiagnosticData | null => {
    const message = text.trim();
    const failure = PROVIDER_FAILURES.find((candidate) => candidate.pattern.test(message));
    const service = failure ? servicesByNativeProvider.get(failure.nativeProvider) : undefined;
    if (!failure || !service) return null;
    const timing = parseProviderResetAt({ nowMs: Date.now(), body: { message } });
    const diagnostic = buildAgentProviderLimitDiagnostic({ message, limitCategory: failure.kind,
      resetAtMs: timing.resetAtMs, retryAfterMs: timing.retryAfterMs });
    // Text that ended a turn keeps an unknown scope: the pool offers a manual switch and never rotates on it.
    const classification = {
      kind: failure.kind, limitCategory: failure.kind, quotaScope: 'unknown',
      serviceId: buildQualifiedPluginContributionKey(service) as AgentConnectedAccountRuntimeFailureClassificationV1['serviceId'],
      profileId: null, groupId: null, resetsAtMs: timing.resetAtMs, retryAfterMs: timing.retryAfterMs,
      planType: null, rateLimits: null, source: 'stable_provider_message',
    } satisfies AgentConnectedAccountRuntimeFailureClassificationV1;
    const details = diagnostic.details && typeof diagnostic.details === 'object' && !Array.isArray(diagnostic.details)
      ? diagnostic.details : {};
    return { ...diagnostic, details: { ...details, usageLimitEvidence: 'terminal_text',
      runtimeAuthClassification: classification } };
  };
}
