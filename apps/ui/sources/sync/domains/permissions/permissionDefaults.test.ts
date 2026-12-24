import { describe, expect, it } from 'vitest';
import { resolveBackendTargetKeyV2 } from '@/agents/backendCatalog/backendTargetKeyV2';
import type { PermissionMode } from './permissionTypes';
import { readAccountPermissionDefaults, resolveNewSessionDefaultPermissionModeDecision } from './permissionDefaults';

const resolveNewSessionDefaultPermissionMode = (params: Parameters<typeof resolveNewSessionDefaultPermissionModeDecision>[0]) =>
    resolveNewSessionDefaultPermissionModeDecision(params).permissionMode;

describe('resolveNewSessionDefaultPermissionMode', () => {
    it('previews policy-enabled sandbox availability without changing approval intent', () => {
        const params = {
            agentType: 'codex', accountDefaults: readAccountPermissionDefaults({}, ['codex']),
            nativeSandboxAvailable: true,
            machineIsolation: { environment: 'managed-guest', provisionerId: 'example.machine/guest' } as const,
            machineIsolationPolicy: { agentNativeSandboxEnabled: true },
        };
        expect(resolveNewSessionDefaultPermissionModeDecision(params)).toMatchObject({
            permissionMode: 'default', nativeSandbox: { value: 'on', availability: {
                status: 'unavailable', reason: 'not_available_in_sandbox_type',
            } },
        });
        expect(resolveNewSessionDefaultPermissionModeDecision({ ...params, sandboxTypeSupportsNativeSandbox: true })).toMatchObject({
            permissionMode: 'default', nativeSandbox: { value: 'on', availability: { status: 'enabled' } },
        });
    });

    it('preserves a retained native profile instead of applying a fresh Machine default', () => {
        const params = {
            agentType: 'codex', accountDefaults: readAccountPermissionDefaults({}, ['codex']),
            nativeSandboxAvailable: true, retainedNativeProfile: true,
            machineIsolation: { environment: 'managed-guest', provisionerId: 'example.machine/guest' } as const,
        };
        expect(resolveNewSessionDefaultPermissionModeDecision(params).nativeSandbox.value).toBeUndefined();
    });
    it('previews the machine sandbox default separately from approval intent and keeps explicit sandbox choices', () => {
        const params = {
            agentType: 'codex', accountDefaults: readAccountPermissionDefaults({}, ['codex']),
            nativeSandboxAvailable: true,
            machineIsolation: { environment: 'managed-guest', provisionerId: 'example.machine/guest' } as const,
        };
        expect(resolveNewSessionDefaultPermissionModeDecision(params)).toMatchObject({
            permissionMode: 'default', nativeSandbox: { value: 'off' },
        });
        expect(resolveNewSessionDefaultPermissionModeDecision({ ...params, explicitAgentSandbox: 'on' })).toMatchObject({
            permissionMode: 'default', nativeSandbox: { value: 'on' },
        });
    });
    const accountDefaultsByTargetKey = {
        [resolveBackendTargetKeyV2({ kind: 'backend', backendId: 'claude' })]: 'plan' as PermissionMode,
        [resolveBackendTargetKeyV2({ kind: 'backend', backendId: 'codex' })]: 'safe-yolo' as PermissionMode,
        [resolveBackendTargetKeyV2({ kind: 'backend', backendId: 'gemini' })]: 'read-only' as PermissionMode,
    };
    const accountDefaults = readAccountPermissionDefaults(accountDefaultsByTargetKey, ['claude', 'codex', 'gemini']);

    it('preselects the Team permission without changing personal settings', () => {
        const targetKey = resolveBackendTargetKeyV2({ kind: 'backend', backendId: 'codex' });
        const emptyDefaults = readAccountPermissionDefaults({}, ['codex']);
        const input = {
            agentType: 'codex', accountDefaults: emptyDefaults,
            managedDefaults: {
                teamDefaults: { team: { permissionModeByAgentTargetKey: { [targetKey]: 'read-only' as const } }, groups: {} },
                groupIds: [],
            },
        };
        expect(resolveNewSessionDefaultPermissionMode(input)).toBe('read-only');
        expect(emptyDefaults.byTargetKey).toEqual({});
    });

    it('keeps managed defaults above Account fallbacks and policy locks above explicit choices', () => {
        const targetKey = resolveBackendTargetKeyV2({ kind: 'backend', backendId: 'codex' });
        const managedDefaults = {
            teamDefaults: { team: { permissionModeByAgentTargetKey: { [targetKey]: 'read-only' as const } }, groups: {} },
            policyDefaults: { organization: 'Example', locked: false, values: { permissionModeByAgentTargetKey: { [targetKey]: 'yolo' as const } } },
        };
        // Team defaults precede the Account fallback in the Session start decision.
        expect(resolveNewSessionDefaultPermissionMode({ agentType: 'codex', accountDefaults, managedDefaults })).toBe('read-only');
        expect(resolveNewSessionDefaultPermissionMode({ agentType: 'codex', accountDefaults, managedDefaults, explicitPermissionMode: 'default' })).toBe('default');
        expect(resolveNewSessionDefaultPermissionMode({
            agentType: 'codex', accountDefaults, explicitPermissionMode: 'safe-yolo',
            managedDefaults: { ...managedDefaults, policyDefaults: { ...managedDefaults.policyDefaults, locked: true } },
        })).toBe('yolo');
    });

    it('reads account defaults from backend target keys', () => {
        expect(readAccountPermissionDefaults(accountDefaultsByTargetKey, ['claude', 'codex', 'gemini'])).toEqual({
            byTargetKey: {
                [resolveBackendTargetKeyV2({ kind: 'backend', backendId: 'claude' })]: 'plan',
                [resolveBackendTargetKeyV2({ kind: 'backend', backendId: 'codex' })]: 'safe-yolo',
                [resolveBackendTargetKeyV2({ kind: 'backend', backendId: 'gemini' })]: 'read-only',
            },
        });
    });

    it('uses account defaults when no profile override is present', () => {
        expect(resolveNewSessionDefaultPermissionMode({ agentType: 'claude', accountDefaults })).toBe('plan');
        expect(resolveNewSessionDefaultPermissionMode({ agentType: 'codex', accountDefaults })).toBe('safe-yolo');
        expect(resolveNewSessionDefaultPermissionMode({ agentType: 'gemini', accountDefaults })).toBe('read-only');
    });

    it('shows Preset permission before the Project default while preserving policy locks and explicit choice', () => {
        const targetKey = resolveBackendTargetKeyV2({ kind: 'backend', backendId: 'claude' });
        const input = {
            agentType: 'claude', accountDefaults,
            inheritedPermissionMode: 'read-only' as const,
            managedDefaults: { projectDefaults: { permissionModeByAgentTargetKey: { [targetKey]: 'safe-yolo' as const } } },
        };
        expect(resolveNewSessionDefaultPermissionMode(input)).toBe('read-only');
        expect(resolveNewSessionDefaultPermissionMode({ ...input, explicitPermissionMode: 'default' })).toBe('default');
        expect(resolveNewSessionDefaultPermissionMode({
            ...input, explicitPermissionMode: 'default',
            managedDefaults: {
                ...input.managedDefaults,
                policyDefaults: { organization: 'Example', locked: true,
                    values: { permissionModeByAgentTargetKey: { [targetKey]: 'yolo' } } },
            },
        })).toBe('yolo');
    });

    it('prefers configured ACP backend target defaults over the agent-type fallback default', () => {
        const configuredTarget = { kind: 'configuredAcpBackend', backendId: 'review-bot' } as const;
        const configuredDefaults = readAccountPermissionDefaults({
            [resolveBackendTargetKeyV2({ kind: 'backend', backendId: 'codex' })]: 'read-only',
            [resolveBackendTargetKeyV2(configuredTarget)]: 'safe-yolo',
        }, ['codex']);

        expect(resolveNewSessionDefaultPermissionMode({
            agentType: 'codex',
            backendTarget: configuredTarget,
            accountDefaults: configuredDefaults,
        })).toBe('safe-yolo');
    });

    it('requires an external Agent descriptor before preserving planning behavior', () => {
        const externalTarget = { kind: 'backend', backendId: 'acme.review.backend' } as const;
        const externalDefaults = readAccountPermissionDefaults({
            [resolveBackendTargetKeyV2(externalTarget)]: 'plan',
        }, ['codex']);

        expect(resolveNewSessionDefaultPermissionMode({
            agentType: 'acme.review.backend',
            backendTarget: externalTarget,
            accountDefaults: externalDefaults,
        })).toBe('read-only');
        expect(resolveNewSessionDefaultPermissionMode({
            agentType: 'acme.review.backend',
            backendTarget: externalTarget,
            accountDefaults: externalDefaults,
            sessionModeDescriptor: { source: 'provider-native', semantics: 'agent-modes', runtimeSwitch: 'provider-native' },
        })).toBe('plan');
    });
});
