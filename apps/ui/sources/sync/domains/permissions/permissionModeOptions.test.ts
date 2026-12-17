import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setPreferredLanguageFromSettings } from '@/text';
import type { PermissionMode } from './permissionTypes';
import type { Metadata } from '../state/storageTypes';

import {
    getPermissionModeBadgeLabelForAgentType,
    getPermissionModeOptionsForAgentType,
    getPermissionModeOptionsForSession,
    normalizePermissionModeForAgentType,
} from './permissionModeOptions';

describe('permissionModeOptions', () => {
    beforeEach(() => setPreferredLanguageFromSettings('en'));
    afterEach(() => setPreferredLanguageFromSettings(null));

    it('exposes canonical intents in option lists', () => {
        const claude = getPermissionModeOptionsForAgentType('claude').map((o) => o.value);
        expect(claude).toContain('safe-yolo');
        expect(claude).toContain('yolo');
        expect(claude).not.toContain('acceptEdits');
        expect(claude).not.toContain('bypassPermissions');
    });

    it('normalizes unsupported modes per agent group', () => {
        expect(normalizePermissionModeForAgentType('read-only', 'claude')).toBe('read-only');
        expect(normalizePermissionModeForAgentType('acceptEdits', 'codex')).toBe('safe-yolo');
        expect(normalizePermissionModeForAgentType('plan', 'codex')).toBe('read-only');
        expect(normalizePermissionModeForAgentType('plan', 'claude')).toBe('read-only');
    });

    it('does not include legacy plan in option lists', () => {
        expect(getPermissionModeOptionsForAgentType('claude').map((o) => o.value)).not.toContain('plan');
        expect(getPermissionModeOptionsForAgentType('codex').map((o) => o.value)).not.toContain('plan');

        expect(getPermissionModeOptionsForSession('claude', { path: '/tmp', host: 'h' } as Metadata).map((o) => o.value)).not.toContain('plan');
        expect(getPermissionModeOptionsForSession('codex', { path: '/tmp', host: 'h' } as Metadata).map((o) => o.value)).not.toContain('plan');
    });

    it('does not treat ACP session modes as permission modes', () => {
        const metadata = {
            path: '/tmp',
            host: 'h',
            acpSessionModesV1: {
                v: 1,
                provider: 'codex',
                updatedAt: 1,
                currentModeId: 'code',
                availableModes: [
                    { id: 'code', name: 'Code' },
                    { id: 'plan', name: 'Plan' },
                ],
            },
        } as Metadata;

        expect(getPermissionModeOptionsForSession('codex', metadata).map((o) => o.value)).not.toContain('plan');
    });

    it('returns empty badge for default mode', () => {
        expect(getPermissionModeBadgeLabelForAgentType('claude', 'default')).toBe('');
        expect(getPermissionModeBadgeLabelForAgentType('codex', 'default')).toBe('');
    });

    it('returns a non-empty badge label for non-default supported modes', () => {
        expect(getPermissionModeBadgeLabelForAgentType('claude', 'safe-yolo' as PermissionMode)).not.toBe('');
        expect(getPermissionModeBadgeLabelForAgentType('codex', 'read-only' as PermissionMode)).not.toBe('');
        expect(getPermissionModeBadgeLabelForAgentType('gemini', 'safe-yolo' as PermissionMode)).not.toBe('');
    });

    it('labels Goose approval policies consistently in the picker and session badge', () => {
        const options = getPermissionModeOptionsForAgentType('goose');
        const manual = options.find((option) => option.value === 'read-only');
        expect(manual?.label).toBe('Ask for approval');
        expect(manual?.description).toContain('tool rules');
        expect(getPermissionModeBadgeLabelForAgentType('goose', 'read-only')).toBe(manual?.label);

        const smart = options.find((option) => option.value === 'safe-yolo');
        expect(smart?.label).toBe('Smart approval');
        expect(getPermissionModeBadgeLabelForAgentType('goose', 'safe-yolo')).toBe(smart?.label);
    });

    it.each(['devin', 'fx', 'agy', 'kimi'] as const)('labels the %s approval preset as asking for approval', (agentType) => {
        expect(getPermissionModeOptionsForAgentType(agentType).find((option) => option.value === 'read-only')?.label).toBe('Ask for approval');
    });

    it('keeps the read-only label for CodeBuddy native deny mode', () => {
        expect(getPermissionModeOptionsForAgentType('codebuddy').find((option) => option.value === 'read-only')?.label).toBe(getPermissionModeOptionsForAgentType('codex').find((option) => option.value === 'read-only')?.label);
    });

    it('maps legacy plan badge to the read-only badge', () => {
        expect(getPermissionModeBadgeLabelForAgentType('claude', 'plan' as PermissionMode)).toBe(
            getPermissionModeBadgeLabelForAgentType('claude', 'read-only' as PermissionMode),
        );
    });
});
