import { readFileSync } from 'node:fs';
import { relative, sep } from 'node:path';
import { isRecord, type PluginDiagnosticData } from '@happier-dev/plugin-sdk';
import {
  buildAgentProviderLimitDiagnostic,
  buildAgentResumeStateMissingDiagnostic,
  type AgentAcpRuntimeDefinition,
  type AgentAcpTerminalEvidence,
} from '@happier-dev/plugin-sdk/agents/runtime';
import { parseProviderResetAt } from '@happier-dev/plugin-sdk/connected-accounts';

import { getSuggestedGeminiModelsForUi } from '../models/suggestedModels.js';
import { GEMINI_TOOL_NAME_INFERENCE } from './toolNames.js';

// The CLI sends a terminal Google error as RequestError(status, server message) without data
// (upstream gemini-cli packages/core/src/core/turn.ts:455-467, packages/cli/src/acp/acpSession.ts:552-561).
// Per-minute "Suggested retry after Ns" errors stay with the host's generic evidence.
const GEMINI_TERMINAL_LIMITS: readonly Readonly<{
  fragment: string;
  limitCategory: 'usage_limit' | 'capacity';
  quotaScope: 'model' | 'provider';
}>[] = [
  // A per-day QuotaFailure rewritten to this fixed text. observed: upstream
  // packages/core/src/utils/googleQuotaErrors.ts:347-357.
  { fragment: 'You have exhausted your daily quota on this model.', limitCategory: 'usage_limit', quotaScope: 'model' },
  // Code Assist QUOTA_EXHAUSTED for the signed-in account and model, with "Your quota will reset after 19h14m47s."
  // observed: upstream googleQuotaErrors.ts:319-325 and its test :910-925.
  { fragment: 'You have exhausted your capacity on this model.', limitCategory: 'usage_limit', quotaScope: 'model' },
  // MODEL_CAPACITY_EXHAUSTED: the server has no capacity for the model, whichever account asks.
  // observed: upstream googleQuotaErrors.ts:369-378 and its test :84-95.
  { fragment: 'No capacity available for model', limitCategory: 'capacity', quotaScope: 'provider' },
];

function projectGeminiMissingSession(evidence: Extract<AgentAcpTerminalEvidence, { kind: 'request_error' }>): PluginDiagnosticData | null {
  if (evidence.code !== -32603 || !evidence.data || typeof evidence.data !== 'object' || !('details' in evidence.data)) return null;
  const { details } = evidence.data;
  // Gemini CLI 0.64.0's session/load reports a missing journal through SessionSelector.
  if (typeof details !== 'string' || !details.startsWith('Invalid session identifier "')
    || !details.includes('\n  Searched for sessions')) return null;

  return buildAgentResumeStateMissingDiagnostic({ providerErrorCode: evidence.code });
}

// Gemini CLI 0.64.0 and 0.74.1 refuse `session/set_mode` for Auto Edit and YOLO with this text in an untrusted folder.
function isGeminiFolderTrustRefusal(evidence: Extract<AgentAcpTerminalEvidence, { kind: 'request_error' }>): boolean {
  return isRecord(evidence.data) && typeof evidence.data.details === 'string'
    && evidence.data.details.includes('Cannot enable privileged approval modes in an untrusted folder');
}

function projectGeminiTerminalEvidence(evidence: AgentAcpTerminalEvidence): PluginDiagnosticData | null {
  if (evidence.kind !== 'request_error') return null;
  if (isGeminiFolderTrustRefusal(evidence)) return { code: 'gemini_workspace_trust_required', severity: 'error' };
  const missingSession = projectGeminiMissingSession(evidence);
  if (missingSession) return missingSession;
  const limit = GEMINI_TERMINAL_LIMITS.find(({ fragment }) => evidence.message.includes(fragment));
  if (!limit) return null;
  const timing = parseProviderResetAt({ nowMs: Date.now(), body: { message: evidence.message } });
  return buildAgentProviderLimitDiagnostic({
    message: evidence.message,
    limitCategory: limit.limitCategory,
    quotaScope: limit.quotaScope,
    resetAtMs: timing.resetAtMs,
    retryAfterMs: timing.retryAfterMs,
  });
}

const GEMINI_PLAN_TITLE_PREFIX = 'Requesting plan approval for: ';

/** The plan Gemini wrote for this conversation: `<tmp>/<project>/<session>/plans/...`. Anything else keeps the title. */
function readGeminiPlan(tmpDir: string, sessionId: string, planPath: string): string | undefined {
  const [project, ownerSessionId, folder] = relative(tmpDir, planPath).split(sep);
  if (project === '..' || ownerSessionId !== sessionId || folder !== 'plans') return undefined;
  try { return readFileSync(planPath, 'utf8') || undefined; } catch { return undefined; }
}

export function createGeminiAcpPermissions(tmpDir: string): NonNullable<AgentAcpRuntimeDefinition['permissions']> {
  return {
    projectPlanReview(request) {
      const { toolCall, options } = request;
      // Gemini names the tool in front of the call ID, or of its own time stamp when the model sent no ID.
      if (!/^exit_plan_mode(?:__|-)/.test(toolCall.toolCallId ?? '') || toolCall.kind !== 'other'
        || options.length !== 2
        || !options.some(option => option.optionId === 'proceed_once' && option.kind === 'allow_once')
        || !options.some(option => option.optionId === 'cancel' && option.kind === 'reject_once')) return null;
      const { title } = toolCall;
      if (typeof title !== 'string') return {};
      // Gemini CLI 0.74.1 sends only the path in the title. Its ACP request's
      // sessionId names the directory containing the plan.
      if (!title.startsWith(GEMINI_PLAN_TITLE_PREFIX) || !('sessionId' in request) || typeof request.sessionId !== 'string') {
        return { plan: title };
      }
      return { plan: readGeminiPlan(tmpDir, request.sessionId, title.slice(GEMINI_PLAN_TITLE_PREFIX.length)) ?? title };
    },
  };
}

export const GEMINI_ACP_RUNTIME_DEFINITION = Object.freeze({
  // Gemini CLI advertises Plan only when enabled. The host still mediates
  // read-only permission requests under the vendor's default approval mode.
  permissionModeMapping: {
    default: 'default',
    'read-only': 'default',
    'safe-yolo': ['autoEdit'],
    yolo: ['yolo'],
    plan: ['plan'],
  },
  timeouts: {
    initMs: 120_000,
    idleMs: 500,
  },
  stderrRules: {
    statusErrors: [
      {
        includes: ['status 404', 'code":404'],
        detail: `Model not found. Suggested models: ${getSuggestedGeminiModelsForUi().join(', ')}`,
      },
    ],
  },
  toolNameInference: GEMINI_TOOL_NAME_INFERENCE,
  sessionUpdates: {
    project: () => null,
    projectTerminalEvidence: projectGeminiTerminalEvidence,
  },
  mcp: {
    policy: 'pass_through',
  },
} satisfies AgentAcpRuntimeDefinition);
