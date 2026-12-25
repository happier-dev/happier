import { describe, expect, it } from 'vitest';

import {
    mapToClaudePermissionMode,
    resolveClaudePermissionModeFromRuntimeMode,
} from './permissionMode.js';

describe('Claude runtime permission mode mapping', () => {
    it('maps canonical cross-provider permission modes to Claude provider modes', () => {
        expect(mapToClaudePermissionMode('yolo')).toBe('bypassPermissions');
        expect(mapToClaudePermissionMode('safe-yolo')).toBe('auto');
        expect(mapToClaudePermissionMode('read-only')).toBe('plan');
    });

    it('preserves Claude-native modes and lets plan agent mode win', () => {
        expect(mapToClaudePermissionMode('acceptEdits')).toBe('acceptEdits');
        expect(resolveClaudePermissionModeFromRuntimeMode({
            permissionMode: 'safe-yolo',
            agentModeId: 'plan',
        })).toBe('plan');
    });
});
