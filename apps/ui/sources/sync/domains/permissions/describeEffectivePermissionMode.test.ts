import { describe, expect, it } from 'vitest';

import type { Metadata } from '@/sync/domains/state/storageTypes';
import { setPreferredLanguageFromSettings } from '@/text';

import { describeEffectivePermissionMode } from './describeEffectivePermissionMode';

function reasonCodes(res: ReturnType<typeof describeEffectivePermissionMode>): string[] {
    return res.reasons.map((r) => r.code);
}

function buildMetadata(overrides: Partial<Metadata> = {}): Metadata {
    return {
        path: '/tmp',
        host: 'h',
        ...overrides,
    };
}

describe('describeEffectivePermissionMode', () => {
    it.each([['claude', 'Claude'], ['codex', 'Codex']] as const)(
        'identifies %s as the source of an unreported Default permission mode', (agentType, agent) => {
            const result = describeEffectivePermissionMode({ agentType, selectedMode: 'default', metadata: null, applyTiming: 'immediate' });
            expect(result.effectiveMode).toBe('default');
            expect(result.nativeModeLabel).toBeUndefined();
            expect(result.reasons).toContainEqual({ code: 'agent_default_permissions', params: { agent } });
            expect(result.notes.some(note => note.includes(agent))).toBe(true);
        },
    );

    it.each([
        { modeIds: ['auto', 'ask', 'full-access'], expected: 'auto' },
        { modeIds: ['code', 'ask'], expected: 'code' },
        { modeIds: ['code', 'auto', 'ask', 'full-access'], expected: 'auto' },
        { modeIds: ['ask', 'full-access'], expected: undefined },
    ])('describes only an advertised FX automatic-review mode ($modeIds)', ({ modeIds, expected }) => {
        const result = describeEffectivePermissionMode({
            agentType: 'fx', selectedMode: 'safe-yolo', applyTiming: 'immediate',
            metadata: buildMetadata({ sessionModesV1: {
                v: 1, provider: 'fx', updatedAt: 1, currentModeId: modeIds[0],
                availableModes: modeIds.map((id) => ({ id, name: id })),
            } }),
        });
        expect(result.effectiveMode).toBe('safe-yolo');
        expect(result.reasons.find((reason) => reason.code === 'mode_mapped_for_provider')?.params?.providerMode).toBe(expected);
    });

    it('describes the agy approval mode chosen by the permission selector and Plan as the only Mode override', () => {
        const metadata = buildMetadata({ sessionModesV1: {
            v: 1, provider: 'agy', updatedAt: 1, currentModeId: 'accept-edits',
            availableModes: [{ id: 'default', name: 'Default' }, { id: 'accept-edits', name: 'Accept edits' }, { id: 'plan', name: 'Plan' }, { id: 'auto', name: 'Auto' }],
        } });
        const yolo = describeEffectivePermissionMode({ agentType: 'agy', selectedMode: 'yolo', applyTiming: 'immediate', metadata });
        expect(yolo.nativeModeLabel).toBe('Accept edits');
        expect(yolo.reasons.find((reason) => reason.code === 'mode_mapped_for_provider')?.params?.providerMode).toBe('auto');
        expect(reasonCodes(yolo)).not.toContain('native_mode_overrides_permissions');

        metadata.sessionModeOverrideV1 = { v: 1, updatedAt: 2, modeId: 'accept-edits' };
        expect(reasonCodes(describeEffectivePermissionMode({ agentType: 'agy', selectedMode: 'yolo', applyTiming: 'immediate', metadata })))
            .not.toContain('native_mode_overrides_permissions');

        metadata.sessionModeOverrideV1 = { v: 1, updatedAt: 3, modeId: 'plan' };
        const plan = describeEffectivePermissionMode({ agentType: 'agy', selectedMode: 'yolo', applyTiming: 'immediate', metadata });
        expect(plan.reasons[0]).toEqual({ code: 'native_mode_overrides_permissions', params: { mode: 'Plan' } });
        expect(plan.nativeModeLabel).toBe('Accept edits');
    });

    it('does not borrow automatic-review modes from another agent', () => {
        const result = describeEffectivePermissionMode({
            agentType: 'fx', selectedMode: 'safe-yolo', applyTiming: 'immediate',
            metadata: buildMetadata({ sessionModesV1: {
                v: 1, provider: 'opencode', updatedAt: 1, currentModeId: 'auto',
                availableModes: [{ id: 'auto', name: 'Auto' }],
            } }),
        });
        expect(reasonCodes(result)).not.toContain('mode_mapped_for_provider');
    });

    it('does not describe generic Plan as an explicit native approval override', () => {
        const res = describeEffectivePermissionMode({
            agentType: 'codebuddy', selectedMode: 'plan', applyTiming: 'next_prompt',
            metadata: buildMetadata({
                permissionMode: 'plan',
                sessionModesV1: {
                    v: 1, provider: 'codebuddy', updatedAt: 1, currentModeId: 'auto',
                    availableModes: [{ id: 'auto', name: 'Auto' }, { id: 'plan', name: 'Plan' }],
                },
            }),
        });
        expect(res.effectiveMode).toBe('plan');
        expect(reasonCodes(res)).not.toContain('native_mode_overrides_permissions');
        expect(reasonCodes(res)).not.toContain('native_mode_pending');
        expect(reasonCodes(res)).toContain('applies_on_next_message');
    });

    it.each(['codebuddy', 'devin', 'fx'] as const)('describes %s native policy and leaves a persisted approval preset to the permission selector', (agentType) => {
        const res = describeEffectivePermissionMode({
            agentType,
            selectedMode: 'read-only',
            applyTiming: 'immediate',
            metadata: buildMetadata({
                sessionModesV1: {
                    v: 1, provider: agentType, updatedAt: 2, currentModeId: 'unrestricted',
                    availableModes: [{ id: 'unrestricted', name: 'Unrestricted' }],
                },
                sessionModeOverrideV1: { v: 1, updatedAt: 1, modeId: 'unrestricted' },
            }),
        });
        expect(res).toMatchObject({ effectiveMode: 'read-only', nativeModeLabel: 'Unrestricted' });
        expect(reasonCodes(res)).not.toContain('native_mode_overrides_permissions');
        expect(reasonCodes(res)).not.toContain('read_only_enforced_by_tool_gating');
    });

    it('keeps the reported policy visible while a CodeBuddy Plan switch is pending', () => {
        const res = describeEffectivePermissionMode({
            agentType: 'codebuddy', selectedMode: 'read-only', applyTiming: 'immediate',
            metadata: buildMetadata({
                sessionModesV1: {
                    v: 1, provider: 'codebuddy', updatedAt: 1, currentModeId: 'dontAsk',
                    availableModes: [{ id: 'dontAsk', name: 'No prompts' }, { id: 'plan', name: 'Plan' }],
                },
                sessionModeOverrideV1: { v: 1, updatedAt: 2, modeId: 'plan' },
            }),
        });
        expect(res).toMatchObject({ nativeModeLabel: 'No prompts' });
        expect(res.reasons[0]).toEqual({ code: 'native_mode_overrides_permissions', params: { mode: 'Plan' } });
        expect(reasonCodes(res)).toContain('native_mode_pending');
    });

    it('uses a declared ACP plan mapping instead of claiming an unsupported permission fallback', () => {
        const res = describeEffectivePermissionMode({
            agentType: 'codebuddy', selectedMode: 'plan', metadata: buildMetadata(), applyTiming: 'immediate',
        });
        expect(res.effectiveMode).toBe('plan');
        expect(reasonCodes(res)).not.toContain('plan_not_supported_for_provider');
        expect(res.reasons).not.toContainEqual({ code: 'mode_mapped_for_provider', params: { providerMode: 'dontAsk' } });
    });

    it('stops describing override precedence after an explicit clear', () => {
        const res = describeEffectivePermissionMode({
            agentType: 'codebuddy', selectedMode: 'read-only', applyTiming: 'immediate',
            metadata: buildMetadata({
                sessionModesV1: {
                    v: 1, provider: 'codebuddy', updatedAt: 3, currentModeId: 'dontAsk',
                    availableModes: [{ id: 'dontAsk', name: 'No prompts' }],
                },
                sessionModeOverrideV1: { v: 1, updatedAt: 2, modeId: '' },
            }),
        });
        expect(res).toMatchObject({ nativeModeLabel: 'No prompts' });
        expect(reasonCodes(res)).not.toContain('native_mode_overrides_permissions');
    });

    it.each(['codebuddy', 'opencode'] as const)('does not borrow an unrelated or behavioral native mode for %s permissions', (agentType) => {
        const res = describeEffectivePermissionMode({
            agentType, selectedMode: 'read-only', applyTiming: 'immediate',
            metadata: buildMetadata({
                sessionModesV1: {
                    v: 1, provider: 'opencode', updatedAt: 2, currentModeId: 'build',
                    availableModes: [{ id: 'build', name: 'Build' }],
                },
                sessionModeOverrideV1: { v: 1, updatedAt: 1, modeId: 'build' },
            }),
        });
        expect(res.nativeModeLabel).toBeUndefined();
        expect(reasonCodes(res)).not.toContain('native_mode_overrides_permissions');
    });

    it('fails closed to read-only for codex-like plan and emits reason codes', () => {
        const res = describeEffectivePermissionMode({
            agentType: 'codex',
            selectedMode: 'plan',
            metadata: buildMetadata(),
            applyTiming: 'immediate',
        });

        expect(res.effectiveMode).toBe('read-only');
        expect(reasonCodes(res)).toContain('plan_not_supported_for_provider');
    });

    it('maps legacy plan to read-only for Claude and emits plan fallback reason', () => {
        const res = describeEffectivePermissionMode({
            agentType: 'claude',
            selectedMode: 'plan',
            metadata: buildMetadata(),
            applyTiming: 'immediate',
        });

        expect(res.effectiveMode).toBe('read-only');
        expect(reasonCodes(res)).toContain('plan_not_supported_for_provider');
    });

    it('uses the selected language for legacy Plan guidance', () => {
        const describePlan = () => describeEffectivePermissionMode({
            agentType: 'claude', selectedMode: 'plan', metadata: null, applyTiming: 'immediate',
        });
        try {
            setPreferredLanguageFromSettings('en');
            const english = describePlan();
            setPreferredLanguageFromSettings('de');
            const german = describePlan();
            expect(reasonCodes(english)).toContain('plan_not_supported_for_provider');
            expect(german.reasons).toEqual(english.reasons);
            expect(german.notes).not.toEqual(english.notes);
        } finally {
            setPreferredLanguageFromSettings(null);
        }
    });

    it('emits provider-native mapping reason when provider canonicalization changes the mode', () => {
        const res = describeEffectivePermissionMode({
            agentType: 'claude',
            selectedMode: 'safe-yolo',
            metadata: buildMetadata(),
            applyTiming: 'immediate',
        });

        expect(res.reasons).toContainEqual({
            code: 'mode_mapped_for_provider',
            params: { providerMode: 'auto' },
        });
    });

    it('emits codex-like read-only enforcement reason', () => {
        const res = describeEffectivePermissionMode({
            agentType: 'opencode',
            selectedMode: 'read-only',
            metadata: buildMetadata(),
            applyTiming: 'immediate',
        });

        expect(res.effectiveMode).toBe('read-only');
        expect(reasonCodes(res)).toContain('read_only_enforced_by_tool_gating');
    });

    it('emits next-prompt timing reason when apply timing is deferred', () => {
        const res = describeEffectivePermissionMode({
            agentType: 'claude',
            selectedMode: 'default',
            metadata: buildMetadata(),
            applyTiming: 'next_prompt',
        });

        expect(reasonCodes(res)).toContain('applies_on_next_message');
    });

    it('emits codex-like approval behavior reason for safe-yolo', () => {
        const res = describeEffectivePermissionMode({
            agentType: 'codex',
            selectedMode: 'safe-yolo',
            metadata: buildMetadata(),
            applyTiming: 'immediate',
        });

        expect(reasonCodes(res)).toContain('approval_setting_controls_auto_approval');
    });

    it('keeps default for pi (tool gating handled at spawn)', () => {
        const res = describeEffectivePermissionMode({
            agentType: 'pi',
            selectedMode: 'default',
            metadata: buildMetadata(),
            applyTiming: 'immediate',
        });

        expect(res.effectiveMode).toBe('default');
        expect(reasonCodes(res)).not.toContain('read_only_enforced_by_tool_gating');
    });

    it('emits read_only_best_effort when provider maps read-only to a non-read-only native mode', () => {
        const res = describeEffectivePermissionMode({
            agentType: 'claude',
            selectedMode: 'read-only',
            metadata: buildMetadata(),
            applyTiming: 'immediate',
        });

        expect(reasonCodes(res)).toContain('read_only_best_effort');
        expect(res.notes.some((note) => /best effort/i.test(note))).toBe(true);
    });

    it('emits MCP spawn restriction reason when ACP policy providers have no ACP metadata', () => {
        const res = describeEffectivePermissionMode({
            agentType: 'codex',
            selectedMode: 'default',
            metadata: buildMetadata(),
            applyTiming: 'immediate',
        });

        expect(reasonCodes(res)).toContain('mcp_sandbox_restrictions_apply_on_spawn');
    });

    it('does not emit MCP spawn restriction reason when generic session-control metadata is present', () => {
        const res = describeEffectivePermissionMode({
            agentType: 'codex',
            selectedMode: 'default',
            metadata: buildMetadata({
                sessionModesV1: {
                    v: 1,
                    provider: 'unexpected-provider',
                    updatedAt: 1,
                    currentModeId: 'default',
                    availableModes: [],
                },
            }),
            applyTiming: 'immediate',
        });

        expect(reasonCodes(res)).not.toContain('mcp_sandbox_restrictions_apply_on_spawn');
    });

    it('falls back to legacy ACP metadata keys when generic session-control keys are absent', () => {
        const res = describeEffectivePermissionMode({
            agentType: 'codex',
            selectedMode: 'default',
            metadata: buildMetadata({
                acpSessionModesV1: {
                    v: 1,
                    provider: 'unexpected-provider',
                    updatedAt: 1,
                    currentModeId: 'default',
                    availableModes: [],
                },
            }),
            applyTiming: 'immediate',
        });

        expect(reasonCodes(res)).not.toContain('mcp_sandbox_restrictions_apply_on_spawn');
    });
});
