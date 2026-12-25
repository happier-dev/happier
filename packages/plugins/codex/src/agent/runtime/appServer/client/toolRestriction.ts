import { PluginError } from '@happier-dev/plugin-sdk';
import type { AgentSessionConfigurationSnapshot } from '@happier-dev/plugin-sdk/agents/runtime';

import { CODEX_TOOL_RESTRICTION_RUNTIME_REMEDY } from '../../../cli/supportedRuntime.js';

/**
 * A limit that a person or their Workflow chose must be proven, which Codex cannot do. Happier's own text tasks only
 * need no tools: they open with everything switched off that Codex can switch off, read-only and without approvals.
 */
export function mustProveCodexToolRestriction(
    restriction: Pick<AgentSessionConfigurationSnapshot, 'allowedTools' | 'unlistedTools'> | undefined,
    backgroundTask: true | undefined,
): boolean {
    return restriction?.unlistedTools === 'deny' && !(backgroundTask && restriction.allowedTools?.length === 0);
}

export function assertCodexToolRestrictionRuntimeSupported(): never {
    // App Server's MCP status method omits model-selected built-ins. Launch flags
    // and version information alone cannot prove that they are unavailable.
    throw new PluginError({ code: 'codex_tool_restriction_unsupported_runtime',
        message: CODEX_TOOL_RESTRICTION_RUNTIME_REMEDY, retryable: false });
}
