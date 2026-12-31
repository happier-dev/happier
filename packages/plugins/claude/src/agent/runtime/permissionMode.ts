import type { RoleWorkspaceWritesV1 } from '@happier-dev/protocol/prompts/roles/roleWorkspaceWritesV1';

import { CLAUDE_ASK_FIRST_MODE_ID, CLAUDE_NATIVE_PERMISSION_MODES, type ClaudeProviderPermissionMode } from '../permissionModes.js';

export type { ClaudeProviderPermissionMode } from '../permissionModes.js';

export type ClaudePermissionModeInput = Readonly<{
    permissionMode: string;
    agentModeId?: string | null | undefined;
    workspaceWrites?: RoleWorkspaceWritesV1;
}>;


/** Preserve live SDK mode switching without making ordinary root launches fail. */
export function shouldAllowClaudePermissionBypass(env: Readonly<Record<string, string | undefined>>): boolean {
    // Claude checks capability enablement too. Honor only existing child sandbox assertions.
    return process.platform === 'win32'
        || process.getuid?.() !== 0
        || env.IS_SANDBOX === '1'
        || env.CLAUDE_CODE_BUBBLEWRAP === '1';
}

export function mapToClaudePermissionMode(mode: string | null | undefined): ClaudeProviderPermissionMode {
    const mapping: Readonly<Record<string, ClaudeProviderPermissionMode>> = CLAUDE_NATIVE_PERMISSION_MODES;
    return typeof mode === 'string' && Object.hasOwn(mapping, mode) ? mapping[mode] : 'default';
}

/**
 * Omit Claude's default override when inheriting native settings. An admitted
 * Machine policy can require spelling out default so native settings cannot
 * choose a different starting mode.
 */
export function buildClaudePermissionModeArgs(
    mode: string | null | undefined,
    { explicitDefault = false } = {},
): readonly string[] {
    const providerMode = mapToClaudePermissionMode(mode);
    return providerMode === 'default' && !explicitDefault ? [] : ['--permission-mode', providerMode];
}

export function readClaudeSessionPermissionModeOverride(agentModeId: string | null | undefined): 'plan' | 'default' | null {
    const modeId = typeof agentModeId === 'string' ? agentModeId.trim() : '';
    if (modeId === 'plan') return 'plan';
    if (modeId === CLAUDE_ASK_FIRST_MODE_ID) return 'default';
    return null;
}

export function resolveClaudePermissionModeFromRuntimeMode(mode: ClaudePermissionModeInput): ClaudeProviderPermissionMode {
    const nativeMode = readClaudeSessionPermissionModeOverride(mode.agentModeId) ?? mapToClaudePermissionMode(mode.permissionMode);
    return mode.workspaceWrites === 'ask' && (nativeMode === 'bypassPermissions' || nativeMode === 'auto' || nativeMode === 'acceptEdits')
        ? 'default' : nativeMode;
}
