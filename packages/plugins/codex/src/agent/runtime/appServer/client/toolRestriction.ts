import { PluginError } from '@happier-dev/plugin-sdk';
import type { AgentSessionConfigurationSnapshot, AgentSessionOpenRequest } from '@happier-dev/plugin-sdk/agents/runtime';

import { CODEX_TOOL_RESTRICTION_RUNTIME_REMEDY } from '../../../cli/supportedRuntime.js';

type CodexToolRestriction = Pick<AgentSessionConfigurationSnapshot, 'allowedTools' | 'unlistedTools'>;

export function isCodexTextOnlyToolRestriction(restriction: CodexToolRestriction | undefined): boolean {
    return restriction?.unlistedTools === 'deny' && restriction.allowedTools?.length === 0;
}

/**
 * A limit that a person or their Workflow chose must be proven, which Codex cannot do. Happier's own text tasks only
 * need no tools: they open with everything switched off that Codex can switch off, read-only and without approvals.
 */
export function mustProveCodexToolRestriction(
    restriction: CodexToolRestriction | undefined,
    backgroundTask: AgentSessionOpenRequest['backgroundTask'],
): boolean {
    return restriction?.unlistedTools === 'deny' && !(backgroundTask && isCodexTextOnlyToolRestriction(restriction));
}

export function assertCodexToolRestrictionRuntimeSupported(): never {
    // App Server's MCP status method omits model-selected built-ins. Launch flags
    // and version information alone cannot prove that they are unavailable.
    throw new PluginError({ code: 'codex_tool_restriction_unsupported_runtime',
        message: CODEX_TOOL_RESTRICTION_RUNTIME_REMEDY, retryable: false });
}
