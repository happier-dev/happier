import { redactBugReportSensitiveText, type PluginDiagnosticData } from '@happier-dev/plugin-sdk';
import { buildAgentProviderLimitDiagnostic, type AgentAcpTerminalEvidence } from '@happier-dev/plugin-sdk/agents/runtime';

/**
 * Kimi Code's quota and balance messages (429, "retrying won't help"). Each phrase is a fragment of the documented
 * message that avoids its apostrophe, whose byte the server's wording does not pin down.
 * observed: https://www.kimi.com/code/docs/en/kimi-code/error-reference.html (fetched 2026-11-28).
 * Upstream decides quota only from the structured error type and forwards the vendor message unchanged
 * (upstream packages/core/src/llm/builtin/provider/kimi/errors.ts:29-55), so the message is the only fact on ACP.
 */
const KIMI_QUOTA_MESSAGES: readonly Readonly<{ fragment: string; quotaScope: 'account' | 'organization' }>[] = [
  // A personal 5-hour, weekly or monthly quota, also for enterprise members (same message, per the reference).
  { fragment: 'reached your 5-hour usage limit', quotaScope: 'account' },
  { fragment: 'reached your weekly (7-day) usage limit', quotaScope: 'account' },
  { fragment: 'reached your monthly usage limit', quotaScope: 'account' },
  { fragment: 'Your credit balance is insufficient', quotaScope: 'account' },
  // The personal Extra Usage limit an organization set for this account.
  { fragment: 'reached the Extra Usage limit set for your account', quotaScope: 'account' },
  // The organization's shared Extra Usage balance.
  { fragment: 'Extra Usage balance has run out', quotaScope: 'organization' },
];

/**
 * Kimi's quota facts for a failure message. ACP sends JSON-RPC -32603 with the vendor message and
 * `data: { code }` only: `provider.api_error` for a typed quota, `provider.rate_limit` for a 429 retried to exhaustion
 * (observed: upstream packages/acp-server/src/events-map.ts:56-73). A quota message counts whatever the code, since a
 * membership 429 without the quota type arrives as `provider.rate_limit`; other throttling keeps the host classification.
 */
export function projectKimiProviderFailure(providerMessage: string): PluginDiagnosticData | null {
  const quota = KIMI_QUOTA_MESSAGES.find(({ fragment }) => providerMessage.includes(fragment));
  if (!quota) return null;
  const message = redactBugReportSensitiveText(providerMessage).slice(0, 1_000).trim();
  const diagnostic = buildAgentProviderLimitDiagnostic({ message, limitCategory: 'usage_limit', quotaScope: quota.quotaScope });
  const details = diagnostic.details && typeof diagnostic.details === 'object' && !Array.isArray(diagnostic.details)
    ? diagnostic.details : {};
  return { ...diagnostic, details: { ...details, usageLimitEvidence: 'terminal_text' } };
}

/**
 * Kimi's 403 plan and membership refusals. Upstream maps every 403 to `provider.auth_error`, which ACP sends as
 * `-32000 Authentication required: <text>` without data (upstream packages/acp-server/src/events-map.ts answerForTurnEnd,
 * isAuthError), so a valid sign-in that lacks the membership would read as one to repeat. observed texts: the Kimi
 * Code error reference (403 rows) and upstream packages/oauth/test/managed-kimi-code.test.ts:730.
 */
const KIMI_PLAN_REFUSALS = ['unable to verify your membership benefits', 'Your current subscription does not have access to'];

export function projectKimiTerminalEvidence(evidence: AgentAcpTerminalEvidence): PluginDiagnosticData | null {
  if (evidence.kind !== 'request_error') return null;
  if (KIMI_PLAN_REFUSALS.some((fragment) => evidence.message.includes(fragment))) {
    const message = redactBugReportSensitiveText(evidence.message).slice(0, 1_000).trim();
    return buildAgentProviderLimitDiagnostic({ message, limitCategory: 'plan_invalid', quotaScope: 'account' });
  }
  return projectKimiProviderFailure(evidence.message);
}
