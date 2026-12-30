import { describe, expect, it } from 'vitest';

import { DEFAULT_ACTIONS_SETTINGS_V1 } from '@happier-dev/protocol/account/settings/accountSettings';
import { resolveActionApprovalRouting } from '@happier-dev/protocol/actions/actionApprovalPolicy';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol/auth/apiTokenGrant';

import {
    applyActionSettingsTargetControlState,
    resolveActionSettingsTargetControlState,
    setActionEnabled,
    setActionTargetApprovalRequired,
    setActionTargetSelected,
} from './actionSettingsTargets';

describe('actionSettingsTargets', () => {
    it('enables opt-in placements through enabledPlacements', () => {
        const next = setActionTargetSelected({
            settings: DEFAULT_ACTIONS_SETTINGS_V1,
            actionId: 'review.start',
            targetId: 'agent_input_chips',
            selected: true,
        });

        expect(next.actions['review.start']).toMatchObject({
            enabledPlacements: ['agent_input_chips'],
            disabledSurfaces: [],
            disabledPlacements: [],
            approvalRequiredSurfaces: [],
        });
    });

    it('stores approval required surfaces through approvalRequiredSurfaces', () => {
        const next = setActionTargetApprovalRequired({
            settings: DEFAULT_ACTIONS_SETTINGS_V1,
            actionId: 'review.start',
            targetId: 'mcp',
            approvalRequired: true,
        });

        expect(next.actions['review.start']).toMatchObject({
            enabledPlacements: [],
            disabledSurfaces: [],
            disabledPlacements: [],
            approvalRequiredSurfaces: ['mcp'],
            toolExposureModes: {},
        });
    });

    it('stores approval required surfaces for slash_command targets as ui', () => {
        const next = setActionTargetApprovalRequired({
            settings: DEFAULT_ACTIONS_SETTINGS_V1,
            actionId: 'review.start',
            targetId: 'slash_command',
            approvalRequired: true,
        });

        expect(next.actions['review.start']).toMatchObject({
            enabledPlacements: [],
            disabledSurfaces: [],
            disabledPlacements: [],
            approvalRequiredSurfaces: ['ui'],
            toolExposureModes: {},
        });
    });

    it('preserves approvalRequiredSurfaces when mutating other target settings', () => {
        const seeded = setActionTargetApprovalRequired({
            settings: DEFAULT_ACTIONS_SETTINGS_V1,
            actionId: 'review.start',
            targetId: 'mcp',
            approvalRequired: true,
        });

        const next = setActionTargetSelected({
            settings: seeded,
            actionId: 'review.start',
            targetId: 'agent_input_chips',
            selected: true,
        });

        expect(next.actions['review.start']).toMatchObject({
            enabledPlacements: ['agent_input_chips'],
            disabledSurfaces: [],
            disabledPlacements: [],
            approvalRequiredSurfaces: ['mcp'],
        });
    });

    it('disables integration surfaces through disabledSurfaces', () => {
        const next = setActionTargetSelected({
            settings: DEFAULT_ACTIONS_SETTINGS_V1,
            actionId: 'review.start',
            targetId: 'mcp',
            selected: false,
        });

        expect(next.actions['review.start']).toMatchObject({
            enabledPlacements: [],
            disabledSurfaces: ['mcp'],
            disabledPlacements: [],
            approvalRequiredSurfaces: [],
        });
    });

    it('disables the session agent surface through disabledSurfaces', () => {
        const next = setActionTargetSelected({
            settings: DEFAULT_ACTIONS_SETTINGS_V1,
            actionId: 'session.message.send',
            targetId: 'agent',
            selected: false,
        });

        expect(next.actions['session.message.send']).toMatchObject({
            enabledPlacements: [],
            disabledSurfaces: ['agent'],
            disabledPlacements: [],
            approvalRequiredSurfaces: [],
        });
    });

    it('stores global action disablement separately from target overrides', () => {
        const next = setActionEnabled({
            settings: DEFAULT_ACTIONS_SETTINGS_V1,
            actionId: 'review.start',
            enabled: false,
        });

        expect(next.actions['review.start']).toMatchObject({
            enabled: false,
            enabledPlacements: [],
            disabledSurfaces: [],
            disabledPlacements: [],
            approvalRequiredSurfaces: [],
        });
    });

    it('retains API and trusted-plugin overrides for a qualified contributed Action id', () => {
        const actionId = 'com.acme.review/actions/review/start';
        const apiDisabled = setActionTargetSelected({
            settings: DEFAULT_ACTIONS_SETTINGS_V1,
            actionId,
            targetId: 'api',
            selected: false,
        });
        const pluginApprovalRequired = setActionTargetApprovalRequired({
            settings: apiDisabled,
            actionId,
            targetId: 'plugin',
            approvalRequired: true,
        });

        expect(pluginApprovalRequired.actions[actionId]).toEqual({
            enabledPlacements: [],
            disabledSurfaces: ['api'],
            disabledPlacements: [],
            approvalRequiredSurfaces: ['plugin'],
            toolExposureModes: {},
        });
    });

    it.each(['api', 'plugin'] as const)('offers off, default, ask-first, and allowed states for contributed %s', (targetId) => {
        const actionId = 'com.acme.review/actions/review/start';
        const initial = resolveActionSettingsTargetControlState({
            settings: DEFAULT_ACTIONS_SETTINGS_V1,
            actionId,
            targetId,
        });
        expect(initial).toMatchObject({ kind: 'approval', value: 'default' });

        const off = applyActionSettingsTargetControlState({
            settings: DEFAULT_ACTIONS_SETTINGS_V1,
            actionId,
            targetId,
            value: 'off',
        });
        expect(resolveActionSettingsTargetControlState({ settings: off, actionId, targetId }))
            .toMatchObject({ kind: 'approval', value: 'off' });

        const askFirst = applyActionSettingsTargetControlState({
            settings: off,
            actionId,
            targetId,
            value: 'ask_first',
        });
        expect(resolveActionSettingsTargetControlState({ settings: askFirst, actionId, targetId }))
            .toMatchObject({ kind: 'approval', value: 'ask_first' });

        const allowed = applyActionSettingsTargetControlState({
            settings: askFirst,
            actionId,
            targetId,
            value: 'allowed',
        });
        expect(resolveActionSettingsTargetControlState({ settings: allowed, actionId, targetId }))
            .toMatchObject({ kind: 'approval', value: 'default', approvalRequiredByPolicy: false });
    });

    it('keeps the Ask a person chooses for a command that asks by default, so a step of their own Workflow asks too', () => {
        const choice = { actionId: 'machines.command.run', targetId: 'agent' } as const;
        const ownStepAsks = (settings: typeof DEFAULT_ACTIONS_SETTINGS_V1) => resolveActionApprovalRouting({
            actionId: choice.actionId, spec: getActionSpec(choice.actionId), input: {}, settings,
            context: { surface: 'agent', authority: 'account_automation', actionCaller: { kind: 'workflowRun', runId: 'run', stepSavedByOwner: true,
                startApprovedByOwner: true, authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'default' } } },
        }).required;
        expect(resolveActionSettingsTargetControlState({ settings: DEFAULT_ACTIONS_SETTINGS_V1, ...choice }))
            .toMatchObject({ value: 'default', approvalRequiredByPolicy: true });
        expect(ownStepAsks(DEFAULT_ACTIONS_SETTINGS_V1)).toBe(false);

        const asks = applyActionSettingsTargetControlState({ settings: DEFAULT_ACTIONS_SETTINGS_V1, ...choice, value: 'ask_first' });
        expect(resolveActionSettingsTargetControlState({ settings: asks, ...choice })).toMatchObject({ value: 'ask_first' });
        expect(ownStepAsks(asks)).toBe(true);

        // "Use default" takes it back.
        const reset = applyActionSettingsTargetControlState({ settings: asks, ...choice, value: 'default' });
        expect(ownStepAsks(reset)).toBe(false);
    });

    it.each([
        ['session.permission.respond', 'api', {}],
        ['execution.run.permission.respond', 'mcp', { oauth: { resource: 'https://home.example.test/mcp', scope: 'mcp:tools' } }],
    ] as const)('keeps the Ask a person chooses for %s on %s, so a key with Approve asks too', (actionId, targetId, access) => {
        const keyAsks = (settings: typeof DEFAULT_ACTIONS_SETTINGS_V1) => resolveActionApprovalRouting({
            actionId, spec: getActionSpec(actionId), settings,
            context: { surface: targetId, authority: 'account_automation',
                externalActionCredential: { accountId: 'owner', principalId: 'key', credentialId: 'credential',
                    grant: { ...API_TOKEN_FULL_GRANT_V1, approve: true, ...access } } },
        }).required;
        expect(resolveActionSettingsTargetControlState({ settings: DEFAULT_ACTIONS_SETTINGS_V1, actionId, targetId }))
            .toMatchObject({ value: 'default', approvalRequiredByPolicy: true });
        expect(keyAsks(DEFAULT_ACTIONS_SETTINGS_V1)).toBe(false);

        const asks = applyActionSettingsTargetControlState({ settings: DEFAULT_ACTIONS_SETTINGS_V1, actionId, targetId, value: 'ask_first' });
        expect(resolveActionSettingsTargetControlState({ settings: asks, actionId, targetId })).toMatchObject({ value: 'ask_first' });
        expect(keyAsks(asks)).toBe(true);

        // "Use default" takes it back.
        const reset = applyActionSettingsTargetControlState({ settings: asks, actionId, targetId, value: 'default' });
        expect(keyAsks(reset)).toBe(false);
    });
});
