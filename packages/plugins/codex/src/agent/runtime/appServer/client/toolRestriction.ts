import { PluginError } from '@happier-dev/plugin-sdk';

import { CODEX_TOOL_RESTRICTION_RUNTIME_REMEDY } from '../../../cli/supportedRuntime.js';

export function assertCodexToolRestrictionRuntimeSupported(): never {
    // App Server's MCP status method omits model-selected built-ins. Launch flags
    // and version information alone cannot prove that they are unavailable.
    throw new PluginError({ code: 'codex_tool_restriction_unsupported_runtime',
        message: CODEX_TOOL_RESTRICTION_RUNTIME_REMEDY, retryable: false });
}
