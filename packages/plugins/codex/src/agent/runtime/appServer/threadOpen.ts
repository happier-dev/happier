import { PluginError } from '@happier-dev/plugin-sdk';
import { readJsonRpcApplicationRejection } from '@happier-dev/plugin-sdk/exec/protocol-clients';

import { parseCodexCliStableVersion } from '../../cli/detect.js';
import { CODEX_MULTI_AGENT_V2_ENABLED, CODEX_MULTI_AGENT_V2_NATIVE_TOOLS_DISABLED } from './config/overrides.js';
import { shouldRetryWithoutCodexAppServerPermissionProfile } from './permissionProfile.js';
import { readRecord } from './wire/fields.js';

type CodexThreadOpenMethod = 'thread/start' | 'thread/resume' | 'thread/fork' | 'conversation/fork';
const CODEX_MULTI_AGENT_V2_CONFIG_REFUSAL =
  'failed to load configuration: data did not match any variant of untagged enum FeatureToml\nin `features.multi_agent_v2`';
export const CODEX_LEGACY_HELPER_CONFINEMENT_REMEDY =
  'Update Codex to 0.145.0 or newer to disable native helpers for Plan or a restricted conversation.';

function assertLegacyHelperConfinement(nativeVersion: string | undefined, cause: unknown): void {
  const version = parseCodexCliStableVersion(nativeVersion ?? '');
  // 0.145.0 introduced agents.enabled, which overrides model and retained
  // thread delegation when V2 is also disabled.
  if (!version || (version.major === 0 && version.minor < 145)) {
    throw new PluginError({ code: 'codex_tool_restriction_unsupported_runtime', retryable: false,
      message: CODEX_LEGACY_HELPER_CONFINEMENT_REMEDY }, { cause });
  }
}

export function isCodexNativeHelperConfigRefusal(error: unknown, method?: CodexThreadOpenMethod): boolean {
  const rejection = readJsonRpcApplicationRejection(error);
  return rejection !== null && (method === undefined || rejection.method === method) && rejection.providerErrorCode === -32600
    && error instanceof Error && error.message.trimEnd() === CODEX_MULTI_AGENT_V2_CONFIG_REFUSAL;
}

export async function requestWithPermissionFallback<Params extends Record<string, unknown>>(
  method: CodexThreadOpenMethod,
  initialParams: Params,
  request: (params: Params) => Promise<unknown>,
  options: Readonly<{
    nativeVersion?: string;
    resumesDaemonThread?: boolean;
    withoutPermissionProfile?: (params: Params) => Params;
  }> = {},
): Promise<unknown> {
  if (method === 'thread/resume' && options.resumesDaemonThread
    && readRecord(initialParams.config)?.[CODEX_MULTI_AGENT_V2_NATIVE_TOOLS_DISABLED] === true) {
    // An active or subscribed thread can keep its loaded config on daemon resume.
    throw new PluginError({ code: 'codex_tool_restriction_unsupported_transport', retryable: false });
  }
  const { withoutPermissionProfile } = options;
  let params = initialParams;
  for (;;) {
    try {
      return await request(params);
    } catch (error) {
      if (withoutPermissionProfile && shouldRetryWithoutCodexAppServerPermissionProfile(error, params)) {
        params = withoutPermissionProfile(params);
        continue;
      }
      const config = readRecord(params.config);
      if (config?.[CODEX_MULTI_AGENT_V2_NATIVE_TOOLS_DISABLED] !== true
        || config[CODEX_MULTI_AGENT_V2_ENABLED] !== true || config['features.multi_agent'] !== false
        || !isCodexNativeHelperConfigRefusal(error, method)) {
        throw error;
      }
      assertLegacyHelperConfinement(options.nativeVersion, error);
      const legacyConfig: Record<string, unknown> = { ...config, [CODEX_MULTI_AGENT_V2_ENABLED]: false, 'agents.enabled': false };
      delete legacyConfig[CODEX_MULTI_AGENT_V2_NATIVE_TOOLS_DISABLED];
      params = { ...params, config: legacyConfig };
    }
  }
}
