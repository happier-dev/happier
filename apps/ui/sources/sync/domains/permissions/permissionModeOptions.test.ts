import { describe, expect, it } from 'vitest';
import type { PermissionMode } from './permissionTypes';
import type { Metadata } from '@happier-dev/session-core/state';

import {
    describePermissionChoice,
    getGenericPermissionModeOptions,
    getPermissionModeBadgeLabelForAgentType,
    getPermissionModeLabelForAgentType,
    getPermissionModeTitleForAgentType,
    getPermissionModesForAgentType,
    getPermissionModeOptionsForAgentType,
    getPermissionModeOptionsForSession,
    normalizePermissionModeForAgentType,
    restrictPermissionModeOptions,
    resolveAssignmentStartOutgoing,
} from './permissionModeOptions';
import { resolveAgentCatalogProjection } from '@/agents/backendCatalog/agentCatalogProjection';
import { adaptDaemonContributionRegistryProjectionToMergedProjectionInputs } from '@/agents/backendCatalog/daemonContributionRegistryProjectionAdapters';
import { PluginProjectionV2Schema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { t } from '@/text';
import { AGENT_IDS } from '@/agents/catalog/catalog';

describe('permissionModeOptions', () => {
    it('names a permission of an added Agent as its picker does', () => {
        expect(getGenericPermissionModeOptions().map(option => getPermissionModeLabelForAgentType('custom-acp', option.value)))
            .toEqual(getGenericPermissionModeOptions().map(option => option.label));
    });

    it('retains installed native planning through the daemon and resolved catalog descriptor (01C)', () => {
        const projection = PluginProjectionV2Schema.parse({ v: 2, generation: 1, agentsById: {
            'acme.agent': { id: 'acme.agent', sessionModeDescriptor: {
                source: 'provider-native', semantics: 'agent-modes', runtimeSwitch: 'provider-native',
            } },
        } });
        const inputs = adaptDaemonContributionRegistryProjectionToMergedProjectionInputs(projection);
        const resolved = resolveAgentCatalogProjection('acme.agent', { enabledAgentIds: ['acme.agent'], ...inputs });
        expect(normalizePermissionModeForAgentType('plan', resolved.agentId, resolved.sessionModeDescriptor)).toBe('plan');
        expect(normalizePermissionModeForAgentType('plan', 'acme.agent')).toBe('read-only');
    });
    it('describes Default where the Agent itself may start in Auto', () => {
        const describeDefault = (agent: string) => getPermissionModeOptionsForAgentType(agent)
            .find(option => option.value === 'default')?.description;
        for (const agent of ['claude', 'qwen'] as const) {
            expect(describeDefault(agent)).toBe(t('agentInput.permissionMode.ownDefaultDescription', {
                agent: t(`agentInput.agent.${agent}`),
            }));
        }
        // These two are started asking, whatever their own settings say.
        for (const agent of ['muse', 'gemini'] as const) {
            expect(describeDefault(agent)).toBe(t('agentInput.permissionMode.defaultDescription'));
        }
    });

    it('maps every outgoing fact to the window kind and normalized mode', () => {
        expect(resolveAssignmentStartOutgoing({ mode: 'yolo', outgoingAllowed: false }))
            .toEqual({ kind: 'never', mode: 'yolo' });
        expect(resolveAssignmentStartOutgoing({ agentId: 'unlisted', mode: 'plan', outgoingAllowed: true }))
            .toEqual({ kind: 'named', mode: 'plan' });
        expect(resolveAssignmentStartOutgoing({ agentId: 'claude', mode: 'safe-yolo', outgoingAllowed: false }))
            .toEqual({ kind: 'sometimes', mode: 'safe-yolo' });
        expect(resolveAssignmentStartOutgoing({ agentId: 'gemini', mode: 'default', outgoingAllowed: false }))
            .toEqual({ kind: 'asks', mode: 'default' });
        expect(resolveAssignmentStartOutgoing({ agentId: 'gemini', mode: 'default', outgoingAllowed: true }))
            .toEqual({ kind: 'sometimes', mode: 'default' });
        expect(resolveAssignmentStartOutgoing({ agentId: 'gemini', mode: 'read-only', outgoingAllowed: false }))
            .toEqual({ kind: 'named', mode: 'read-only' });
        expect(resolveAssignmentStartOutgoing({ agentId: 'gemini', mode: 'full-access', outgoingAllowed: false }))
            .toEqual({ kind: 'never', mode: 'yolo' });
        expect(resolveAssignmentStartOutgoing({ agentId: 'claude', mode: 'default', outgoingAllowed: false }))
            .toEqual({ kind: 'ownDefault', mode: 'default' });
        expect(resolveAssignmentStartOutgoing({ agentId: 'unlisted', mode: 'default', outgoingAllowed: false })).toBeUndefined();
        expect(resolveAssignmentStartOutgoing({ mode: 'default', outgoingAllowed: true })).toBeUndefined();
        expect(resolveAssignmentStartOutgoing({ agentId: 'claude', outgoingAllowed: false })).toBeUndefined();
        expect(resolveAssignmentStartOutgoing({ agentId: 'claude', mode: 'default' })).toBeUndefined();
    });

    it('exposes canonical intents in option lists', () => {
        const claude = getPermissionModeOptionsForAgentType('claude').map((o) => o.value);
        expect(claude).toContain('safe-yolo');
        expect(claude).toContain('yolo');
        expect(claude).not.toContain('acceptEdits');
        expect(claude).not.toContain('bypassPermissions');
    });

    it('normalizes unsupported planning without discarding declared Agent-mode behavior', () => {
        expect(normalizePermissionModeForAgentType('read-only', 'claude')).toBe('read-only');
        expect(normalizePermissionModeForAgentType('acceptEdits', 'codex')).toBe('safe-yolo');
        expect(normalizePermissionModeForAgentType('plan', 'codex')).toBe('read-only');
        expect(normalizePermissionModeForAgentType('plan', 'claude')).toBe('plan');
        expect(normalizePermissionModeForAgentType('plan', 'acme.agent')).toBe('read-only');
        expect(normalizePermissionModeForAgentType('plan', 'acme.agent', {
            source: 'provider-native', semantics: 'agent-modes', runtimeSwitch: 'provider-native',
        })).toBe('plan');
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
                agentId: 'codex',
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

    it('maps legacy plan badge to the read-only badge', () => {
        expect(getPermissionModeBadgeLabelForAgentType('claude', 'plan' as PermissionMode)).toBe(
            getPermissionModeBadgeLabelForAgentType('claude', 'read-only' as PermissionMode),
        );
    });

    it('keeps a catalog-projected external Agent neutral without borrowing Claude permission facts', () => {
        const projection = resolveAgentCatalogProjection('acme.agent', {
            enabledAgentIds: ['acme.agent'],
            mergedProviderProjectionById: {
                'acme.agent': {
                    agentId: 'acme.agent',
                    title: 'Acme Agent',
                    channel: 'plugin',
                    isBuiltIn: false,
                },
            },
        });

        expect(projection).toEqual(expect.objectContaining({
            agentId: 'acme.agent',
            catalogAgentId: null,
            isBuiltIn: false,
        }));
        expect(getPermissionModesForAgentType(projection.agentId)).toEqual([]);
        expect(getPermissionModeOptionsForSession(projection.agentId, null)).toEqual([]);
        expect(getPermissionModeBadgeLabelForAgentType(projection.agentId, 'safe-yolo')).toBe('');
        expect(getPermissionModeTitleForAgentType(projection.agentId)).toBe(
            t('settingsSession.permissions.title'),
        );
        expect(getPermissionModeLabelForAgentType(projection.agentId, 'default')).toBe(t('common.default'));
        expect(getPermissionModeLabelForAgentType(projection.agentId, 'safe-yolo')).toBe(t('agentInput.permissionMode.safeYolo'));
    });

    it('says the same limit for every bundled Agent, including one that cannot hold Read only or Auto', () => {
        expect(AGENT_IDS).toContain('copilot');
        for (const agentId of AGENT_IDS) {
            const byMode = new Map(getPermissionModeOptionsForAgentType(agentId).map((option) => [option.value, option.description]));
            expect([agentId, byMode.get('read-only'), byMode.get('safe-yolo'), byMode.get('yolo')]).toEqual([
                agentId,
                t('agentInput.permissionMode.readOnlyDescription'),
                t('agentInput.permissionMode.safeYoloDescription'),
                t('agentInput.permissionMode.yoloDescription'),
            ]);
        }
    });

    it('reads every stored spelling of one choice as the same choice', () => {
        const readOnly = { label: t('agentInput.permissionMode.readOnly'), note: t('agentInput.permissionMode.readOnlyDescription') };
        const auto = { label: t('agentInput.permissionMode.safeYolo'), note: t('agentInput.permissionMode.safeYoloDescription') };
        const yolo = { label: t('agentInput.permissionMode.yolo'), note: t('agentInput.permissionMode.yoloDescription') };
        for (const value of ['read-only', 'read_only']) expect(describePermissionChoice(value)).toEqual(readOnly);
        for (const value of ['safe-yolo', 'workspace_write', 'auto']) expect(describePermissionChoice(value)).toEqual(auto);
        expect(describePermissionChoice('yolo')).toEqual(yolo);
        // Older stored modes keep their label; they run as Auto and YOLO, so they carry the same warning.
        expect(describePermissionChoice('acceptEdits')).toEqual({ ...auto, label: t('agentInput.permissionMode.acceptEdits') });
        expect(describePermissionChoice('bypassPermissions')).toEqual({ ...yolo, label: t('agentInput.permissionMode.bypassPermissions') });
    });

    it('never reads a value as stricter or looser than it is', () => {
        // Default depends on the Agent, so it carries no sentence of its own.
        expect(describePermissionChoice('default')).toEqual({ label: t('agentInput.permissionMode.default') });
        // Removing every tool is its own choice, not Read only.
        expect(describePermissionChoice('no_tools')).toEqual({ label: t('llmTaskRunner.permission.no_tools') });
        // An unknown word is nothing this owner can name; the surface shows it as it is.
        for (const value of ['sandboxed', '', undefined, null, 3]) expect(describePermissionChoice(value)).toBeNull();
    });

    it('offers an Agent with no bundled entry the generic choices, with the limits it can vouch for', () => {
        expect(getGenericPermissionModeOptions().map(({ value, description }) => [value, description])).toEqual([
            ['default', ''],
            ['read-only', t('agentInput.permissionMode.readOnlyDescription')],
            ['safe-yolo', t('agentInput.permissionMode.safeYoloDescription')],
            ['yolo', t('agentInput.permissionMode.yoloDescription')],
        ]);
    });

    it('restricts the options to an allowed subset (an embed grant) without adding any', () => {
        const all = getPermissionModeOptionsForAgentType('claude');
        const restricted = restrictPermissionModeOptions(all, ['default', 'read-only', 'not-a-mode' as PermissionMode]);

        expect(restricted.map((option) => option.value)).toEqual(all.map((option) => option.value).filter((mode) => mode === 'default' || mode === 'read-only'));
        expect(restrictPermissionModeOptions(all, null)).toBe(all);
        expect(restrictPermissionModeOptions(all, ['acceptEdits', 'bypassPermissions']).map((option) => option.value))
            .toEqual(['safe-yolo', 'yolo']);
    });
});
