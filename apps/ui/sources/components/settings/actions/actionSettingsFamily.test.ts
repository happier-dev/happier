import { ACTION_ID_FAMILIES_V1, type ActionId, type ActionIdFamilyV1 } from '@happier-dev/protocol/actions/actionIds';
import { MACHINE_REPAIR_ACTION_IDS_V1 } from '@happier-dev/protocol/machines/managed/repairActionIdsV1';
import { listActionSpecs } from '@happier-dev/protocol/actions/actionSpecs';
import { describe, expect, it } from 'vitest';

import {
    ACTION_SETTINGS_CATEGORY_SUBGROUPS,
    ACTION_SETTINGS_FAMILY_ORDER,
    resolveActionSettingsPlacement,
    resolveActionIdFamilySettingsFamily,
} from './actionSettingsFamily';

function categoryOf(id: Parameters<typeof resolveActionSettingsPlacement>[0]) {
    return resolveActionSettingsPlacement(id).category;
}

describe('resolveActionSettingsPlacement', () => {
    it('maps runtime browser actions to the browser family', () => {
        expect(categoryOf('browser.navigate')).toBe('browser');
        expect(categoryOf('browser.automation.snapshot')).toBe('browser');
        expect(categoryOf('browser.recording.start')).toBe('browser');
    });

    it('keeps simulator Actions in the device category', () => {
        expect(categoryOf('devices.simulator.input.tap')).toBe('simulator');
        expect(categoryOf('devices.simulator.stream.keyframe')).toBe('simulator');
    });

    it('maps local-services actions to the localServices family', () => {
        expect(categoryOf('localServices.publicPreview.create')).toBe('localServices');
        expect(categoryOf('localServices.actions.stopManaged')).toBe('localServices');
    });

    it('maps plugin permission-grant actions to the plugins family', () => {
        expect(categoryOf('plugins.permissions.grants.grant')).toBe('plugins');
    });

    it('keeps registries and skills in the extensions family', () => {
        expect(resolveActionIdFamilySettingsFamily('registries')).toBe('plugins');
        expect(resolveActionIdFamilySettingsFamily('skills')).toBe('plugins');
    });

    it('maps qualified contributed actions to the plugins family', () => {
        expect(categoryOf('com.acme.review/actions/start')).toBe('plugins');
    });

    it('maps session/core actions to the session family', () => {
        expect(categoryOf('session.stop')).toBe('session');
        expect(categoryOf('session.message.send')).toBe('session');
    });

    it('classifies every topical protocol family, including families with no token-picker choices', () => {
        const crossCutting = new Set<ActionIdFamilyV1>(['discovery', 'inventory', 'scope', 'operation_output', 'observation']);
        const unclassified = [];
        for (const family of Object.keys(ACTION_ID_FAMILIES_V1)) {
            const protocolFamily = family as ActionIdFamilyV1;
            if (crossCutting.has(protocolFamily)) continue;
            const category = resolveActionIdFamilySettingsFamily(protocolFamily);
            if (category === 'general') {
                unclassified.push(family);
            }
        }
        expect(unclassified).toEqual([]);
        expect(categoryOf('account.apiTokens.list')).toBe('account');
        expect(categoryOf('artifact.folders.list')).toBe('artifacts');
    });

    it('gives each cross-cutting Action its own product home', () => {
        const actual = (['inventory', 'scope', 'operation_output', 'observation'] as const).flatMap<ActionId>(
            family => ACTION_ID_FAMILIES_V1[family],
        );
        const expected = {
            agents: [
                'machines.agents.list', 'agents.backends.list', 'agents.models.list', 'agents.config_options.list',
                'agents.session_modes.list', 'sessions.spawn.profiles.list',
            ],
            appearance: [
                'settings.column.filter.get', 'settings.column.filter.set', 'settings.column.filter.clear',
                'shell.column.get', 'shell.column.set',
            ],
            community: ['discussion.list.view.get', 'discussion.list.view.set', 'discussion.list.view.reset'],
            connections: ['sessions.spawn.connected_services.list', 'sessions.spawn.mcp_servers.preview'],
            files: [
                'paths.list_recent', 'file.view.get', 'file.view.set', 'file.view.preference.set',
                'file.editor.save', 'file.editor.resolve',
            ],
            general: ['wait', 'action.operations.list', 'action.operations.get', 'action.operations.cancel', 'action.operations.task.respond'],
            homes: ['servers.list'],
            machines: ['machines.list', 'machines.detail', 'machines.presence.read'],
            projects: [
                'projects.setup.set', 'projects.sessionDefaults.get', 'projects.context.update', 'projects.organization.update',
                'projects.visibility.set', 'projects.workspace.update', 'projects.services.pin', 'projects.workspace.forget',
                'projects.list', 'projects.open', 'projects.execution.output.read', 'projects.execution.output.open',
                'projects.execution.output.copy',
            ],
            prompts: ['prompts.invocations.list', 'prompts.invocation.resolve'],
            session: ['session.list.view.get', 'session.list.view.set', 'session.list.view.reset'],
            scm: ['review.engines.list'],
            workflows: [
                'workflow.library.view.get', 'workflow.library.view.set', 'workflow.library.view.reset',
                'workflow.run.view.get', 'workflow.run.view.set', 'workflow.run.view.reset',
            ],
        } as const;
        expect([...actual].sort()).toEqual(Object.values(expected).flat().sort());
        const mismatches = Object.entries(expected).flatMap(([category, ids]) =>
            ids.flatMap(id => categoryOf(id) === category ? [] : [{ id, category, actual: categoryOf(id) }]),
        );
        expect(mismatches).toEqual([]);
    });

    it('places SSH repair beside the Machine maintenance policy', () => {
        for (const actionId of Object.values(MACHINE_REPAIR_ACTION_IDS_V1)) {
            expect(resolveActionSettingsPlacement(actionId)).toMatchObject({ category: 'machines', subgroup: 'manage' });
        }
    });

    it('places mixed-domain Actions in the categories people use to grant them', () => {
        expect([
            categoryOf('machines.command.run'),
            categoryOf('workspace.files.exec'),
            categoryOf('subagents.delegate.start'),
            categoryOf('voice_agent.start'),
            categoryOf('machines.maintenance.set'),
            categoryOf('deployments.health.monitorPlacement.set'),
            categoryOf('session.draft.open'),
            categoryOf('inbox.get'),
            categoryOf('session.pending.reorder'),
            categoryOf('session.roles.override.set'),
            categoryOf('homes.connect'),
            categoryOf('bugreport.collectDiagnostics'),
            categoryOf('workspace.sync.relationship.disable'),
            categoryOf('projects.organization.color.set'),
            categoryOf('skills.rules.set'),
        ]).toEqual([
            'machines', 'session', 'session', 'agents', 'machines', 'deployments', 'session', 'notifications',
            'session', 'session', 'homes', 'diagnostics', 'files', 'projects', 'plugins',
        ]);
    });

    it('resolves every built-in Action to a subgroup of its category', () => {
        const misplaced = listActionSpecs().filter(({ id }) => {
            const { category, subgroup } = resolveActionSettingsPlacement(id);
            const subgroups: readonly string[] = ACTION_SETTINGS_CATEGORY_SUBGROUPS[category];
            return subgroup === null || !subgroups.includes(subgroup);
        });
        expect(misplaced.map(({ id }) => id)).toEqual([]);
        expect(resolveActionSettingsPlacement('machines.command.run')).toMatchObject({ category: 'machines', subgroup: 'manage' });
        expect(resolveActionSettingsPlacement('workspace.files.exec')).toMatchObject({ category: 'session', subgroup: 'execution' });
        expect(resolveActionSettingsPlacement('subagents.delegate.start')).toMatchObject({ category: 'session', subgroup: 'execution' });
        expect(resolveActionSettingsPlacement('settings.get')).toMatchObject({ category: 'account', subgroup: 'appSettings' });
        expect(resolveActionSettingsPlacement('artifact.folders.list')).toMatchObject({ category: 'artifacts', subgroup: 'artifacts' });
    });

    it('exposes a stable family order with runtime families ahead of general', () => {
        expect(ACTION_SETTINGS_FAMILY_ORDER).toContain('browser');
        expect(ACTION_SETTINGS_FAMILY_ORDER).toContain('simulator');
        expect(ACTION_SETTINGS_FAMILY_ORDER).toContain('localServices');
        expect(ACTION_SETTINGS_FAMILY_ORDER).toContain('plugins');
        expect(ACTION_SETTINGS_FAMILY_ORDER[ACTION_SETTINGS_FAMILY_ORDER.length - 1]).toBe('general');
    });
});
