import type {
  AgentAcpRuntimeOptions,
  AgentAcpTerminalEvidence,
  AgentAcpModel,
  AgentExecutionRunOpenRequest,
  AgentSessionOpenRequest,
} from '@happier-dev/plugin-sdk/agents/runtime';
import type { ExecService } from '@happier-dev/plugin-sdk/exec';
import { buildQualifiedPluginContributionKey, isRecord, PluginError, redactBugReportSensitiveText } from '@happier-dev/plugin-sdk';
import { buildAgentProviderLimitDiagnostic } from '@happier-dev/plugin-sdk/agents/runtime';
import { parseProviderResetAt } from '@happier-dev/plugin-sdk/connected-accounts';

import type { CodexReasoningSummaries } from '../../agentSettings/reasoningSummaries.js';
import { resolveCodexApiKeyAuthMethodId } from '../cli/auth/environment.js';
import { buildCodexExecutionRunBaseEnv } from '../executionRuns/environment.js';
import { buildCodexAcpEnvOverrides, CODEX_ACP_TIMEOUT_ENV_KEYS } from './env.js';
import { resolveCodexAcpSpawnWithOptions } from './command.js';
import { resolveCodexConnectedServiceRefreshSelectionFromEnv } from '../auth/services/runtime/auth/generationRequest.js';
import { CODEX_NATIVE_UPSTREAM_CONFIG_ENV } from '../providerBinding/runtimeConfig.js';
import { CODEX_MODEL_SOURCE_ACCOUNTS } from '../runtime/connectedAccountKeys.js';
import {
  CODEX_ACP_TOOL_PATTERNS,
  resolveCodexAcpExplicitToolHint,
} from './transport.js';

export function buildCodexNativeAcpRuntimeOptions(
  request: AgentSessionOpenRequest | AgentExecutionRunOpenRequest,
  exec?: Pick<ExecService, 'readEnvironment'>,
  reasoningSummaries?: CodexReasoningSummaries,
) {
  if (Object.keys(request.mcpToolPolicy ?? {}).length > 0) {
    throw new PluginError({ code: 'codex_mcp_tool_policy_unsupported_transport',
      message: 'Codex ACP cannot apply native MCP tool filters. Use App Server routing for this policy.' });
  }
  if (request.configuration?.unlistedTools === 'deny') {
    throw new PluginError({
      code: 'codex_tool_restriction_unsupported_transport',
      message: 'Codex ACP cannot establish underlying native tool-confinement support. Use App Server routing for confined sessions.',
      remediation: { kind: 'openSettings', path: '/settings/agents/codex' },
    });
  }
  const env = buildCodexExecutionRunBaseEnv({
    exec,
    isolationEnv: request.launchEnvironment?.values,
    unset: request.launchEnvironment?.unset,
  }) ?? {};
  if (resolveCodexConnectedServiceRefreshSelectionFromEnv(env)) {
    throw new PluginError({
      code: 'codex_refresh_free_auth_unsupported',
      message: 'Codex ACP cannot delegate Connected Account refresh to the host. Use App Server routing for this account.',
      remediation: { kind: 'openSettings', path: '/settings/agents/codex' },
    });
  }
  const permissionMode = request.configuration?.permissionIntent.value ?? undefined;
  const spawn = resolveCodexAcpSpawnWithOptions({
    env,
    permissionMode,
    workspaceWrites: request.configuration?.workspaceWrites,
    nativeSandbox: request.configuration?.nativeSandbox,
    reasoningSummaries,
    currentWorkingDirectory: request.cwd,
  });
  const timeouts = resolveCodexAcpBackendTimeouts({
    command: spawn.command,
    env,
  });
  const authMethodId = resolveCodexApiKeyAuthMethodId(env);
  const purposes = 'runId' in request ? request.runnerConnectedAccountPurposes ?? []
    : request.connectedAccounts?.map(({ purpose }) => purpose) ?? [];
  const [service, ambiguous] = CODEX_MODEL_SOURCE_ACCOUNTS.filter(source => purposes.includes(source.purpose));
  const connectedServiceId = service && !ambiguous && !request.providerBinding
    ? buildQualifiedPluginContributionKey(service.service) : undefined;

  return Object.freeze({
    transport: Object.freeze({
      kind: 'stdio' as const,
      executable: Object.freeze({ kind: 'managedDependency' as const, id: 'codex-acp' }),
      args: Object.freeze(spawn.args),
      env: Object.freeze(buildCodexAcpEnvOverrides({
        baseEnv: env,
        inheritedPath: exec?.readEnvironment?.(['PATH']).PATH,
        projectDir: request.cwd,
      })),
      timeouts: Object.freeze({ initializeMs: timeouts.initMs }),
    }),
    definition: Object.freeze({
      ...(env[CODEX_NATIVE_UPSTREAM_CONFIG_ENV] ? { models: {
        catalogConfidence: 'account_unverified' as const,
        projectModel: (_rawModel: unknown, normalizedModel: AgentAcpModel) => normalizedModel,
      } } : {}),
      ...(authMethodId ? { auth: Object.freeze({ methodId: authMethodId }) } : {}),
      sessionUpdates: Object.freeze({
        project: () => null,
        projectTerminalEvidence: (evidence: AgentAcpTerminalEvidence) => {
          // Codex ACP emits -32003 only for a terminal quota refusal, and
          // includes resetsAt only when it can identify when retry may succeed.
          if (evidence.kind !== 'request_error' || evidence.code !== -32003) return null;
          const data = isRecord(evidence.data) ? evidence.data : null;
          return buildAgentProviderLimitDiagnostic({
            message: redactBugReportSensitiveText(evidence.message).slice(0, 1_000),
            limitCategory: 'usage_limit',
            ...(connectedServiceId ? { connectedServiceId } : {}),
            ...parseProviderResetAt({ body: { resetsAt: data?.resetsAt }, nowMs: Date.now() }),
          });
        },
      }),
      timeouts: Object.freeze(timeouts),
      toolNameInference: Object.freeze({
        patterns: CODEX_ACP_TOOL_PATTERNS,
        preferLongestPattern: true,
        unknownToolNames: ['unknown', 'other', 'unknown tool'],
      }),
      toolNameResolver: resolveCodexAcpExplicitToolHint,
      mcp: Object.freeze({ policy: 'pass_through' as const }),
    }),
  } satisfies AgentAcpRuntimeOptions);
}

export function resolveCodexAcpBackendTimeouts(params: Readonly<{
  command: string;
  env?: Readonly<Record<string, string | undefined>>;
}>): Readonly<{
  initMs: number;
  preToolCallIdleMs: number;
}> {
  const env = params.env ?? process.env;
  const npxSpecific = params.command === 'npx'
    ? readPositiveIntEnv(env, CODEX_ACP_TIMEOUT_ENV_KEYS.npxInitialize)
    : null;
  const base = readPositiveIntEnv(env, CODEX_ACP_TIMEOUT_ENV_KEYS.initialize);
  return {
    initMs: npxSpecific ?? base ?? 180_000,
    preToolCallIdleMs: readPositiveIntEnv(env, CODEX_ACP_TIMEOUT_ENV_KEYS.preToolCallIdle) ?? 1_000,
  };
}

function readPositiveIntEnv(
  env: Readonly<Record<string, string | undefined>>,
  name: string,
): number | null {
  const raw = typeof env[name] === 'string' ? env[name]!.trim() : '';
  if (!raw) return null;
  const n = Number(raw);
  if (!Number.isFinite(n) || !Number.isInteger(n) || n <= 0) return null;
  return n;
}
