import { describe, expect, it } from 'vitest';
import { DEFAULT_ACTIONS_SETTINGS_V1 } from '@happier-dev/protocol/account/settings/accountSettings';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';

import { buildApiTokenGrantActionGroups } from '../apiTokens/grant/apiTokenGrantCatalog';
import { buildActionSettingsEntry, type ActionSettingsEntry } from './buildActionSettingsEntries';
import { groupActionSettingsEntriesByFamily } from './groupActionSettingsEntriesByFamily';

function entry(actionId: string, title: string): ActionSettingsEntry {
    return {
        kind: 'host',
        actionId: actionId as Extract<ActionSettingsEntry, { kind: 'host' }>['actionId'],
        title,
        description: null,
        enabled: true,
        targets: [],
    };
}

function contributed(pluginId: string, localId: string, title: string): ActionSettingsEntry {
    return {
        kind: 'contributed',
        actionId: formatQualifiedPluginActionId({ pluginId, localId }) as Extract<ActionSettingsEntry, { kind: 'contributed' }>['actionId'],
        title,
        description: null,
        enabled: true,
        targets: [],
    };
}

describe('groupActionSettingsEntriesByFamily', () => {
    it('gives each contributing plugin its own section, named for the plugin', () => {
        // One "Plugins" bucket mixing every plugin's Actions says nothing about where an Action
        // comes from; provenance is the section, read before the rows, once per plugin.
        const sections = groupActionSettingsEntriesByFamily([
            contributed('happier.triage', 'sources-administer', 'Configure a source'),
            contributed('happier.scm.forge.github', 'scan', 'Scan GitHub pull requests and issues'),
            contributed('happier.triage', 'pin', 'Pin or unpin an entry'),
        ], new Map([
            ['happier.triage', 'PRs & Issues'],
            ['happier.scm.forge.github', 'GitHub'],
        ]));

        expect(sections.map((section) => [section.family, section.title ?? null])).toEqual([
            ['plugins', 'GitHub'],
            ['plugins', 'PRs & Issues'],
        ]);
        expect(sections[1]?.entries.map((candidate) => candidate.title)).toEqual([
            'Configure a source',
            'Pin or unpin an entry',
        ]);
        expect(new Set(sections.map((section) => section.key)).size).toBe(2);
    });

    it('puts topical sections in category order and preserves row order within each section', () => {
        const sections = groupActionSettingsEntriesByFamily([
            entry('memory.search', 'Search memory'),
            entry('browser.navigate', 'Navigate browser'),
            entry('devices.simulator.input.tap', 'Tap simulator'),
            entry('browser.reload', 'Reload browser'),
        ]);

        const families = sections.map((section) => section.family);
        expect(families).toEqual(['prompts', 'browser', 'simulator']);
        // Browser section keeps both browser entries.
        const browser = sections.find((section) => section.family === 'browser')!;
        expect(browser.entries.map((candidate) => candidate.actionId)).toEqual(['browser.navigate', 'browser.reload']);
    });

    it('omits empty families and never emits a section with zero entries', () => {
        const sections = groupActionSettingsEntriesByFamily([entry('session.stop', 'Stop session')]);
        expect(sections).toHaveLength(1);
        expect(sections[0]!.family).toBe('session');
        expect(sections.every((section) => section.entries.length > 0)).toBe(true);
    });

    it('returns no sections for an empty entry list', () => {
        expect(groupActionSettingsEntriesByFamily([])).toEqual([]);
    });

    it('uses the same product categories in Settings and token grants without multiplying whole-family choices', () => {
        const actionIds = ['projects.list', 'machines.list', 'file.editor.save', 'artifact.folders.list', 'wait'] as const;
        const settingsEntries = actionIds.map(actionId => {
            const built = buildActionSettingsEntry({
                actionId,
                settings: DEFAULT_ACTIONS_SETTINGS_V1,
                availability: {
                    executionRunsEnabled: true, memorySearchEnabled: true, voiceEnabled: true,
                    sessionHandoffEnabled: true, voiceShareDeviceInventory: true,
                },
            });
            if (!built) throw new Error(`Action Settings did not produce ${actionId}`);
            return built;
        });
        const settingsGroups = groupActionSettingsEntriesByFamily(settingsEntries);
        const tokenGroups = buildApiTokenGrantActionGroups();
        const familyRows = tokenGroups.flatMap(group => group.families);
        expect(familyRows.map(row => row.family).sort()).toEqual(
            [...new Set(tokenGroups.flatMap(group => group.actions.flatMap(row => row.family === null ? [] : [row.family])))].sort(),
        );
        expect(actionIds.map(actionId => ({
            actionId,
            settingsCategory: settingsGroups.find(group => group.entries.some(row => row.actionId === actionId))?.family,
            tokenCategories: tokenGroups.filter(group => group.actions.some(row => row.id === actionId)).map(group => group.settingsFamily),
        }))).toEqual([
            { actionId: 'projects.list', settingsCategory: 'projects', tokenCategories: ['projects'] },
            { actionId: 'machines.list', settingsCategory: 'machines', tokenCategories: ['machines'] },
            { actionId: 'file.editor.save', settingsCategory: 'files', tokenCategories: ['files'] },
            { actionId: 'artifact.folders.list', settingsCategory: 'artifacts', tokenCategories: ['artifacts'] },
            { actionId: 'wait', settingsCategory: 'general', tokenCategories: ['general'] },
        ]);
    });

    it('uses the person-facing catalog description in token rows when it differs from tool prose', () => {
        const spec = getActionSpec('artifact.folders.list');
        const personDescription = 'Browse your library folders.';
        const rows = buildApiTokenGrantActionGroups([{
            ...spec,
            description: 'List folders and their identifiers.',
            inputHints: { description: personDescription, fields: [] },
        }]).flatMap(group => group.actions);
        expect(rows).toEqual([expect.objectContaining({ id: spec.id, description: personDescription })]);
    });

    it('shows readable text for a catalog Action without agent prose', () => {
        const spec = getActionSpec('secrets.list');
        const { description: _description, inputHints: _inputHints, ...withoutCopy } = spec;
        const rows = buildApiTokenGrantActionGroups([withoutCopy]).flatMap(group => group.actions);
        expect(rows).toEqual([expect.objectContaining({ id: spec.id, description: spec.title })]);
    });

    it('authors person-facing text for the Actions that previously had neither description', () => {
        const previouslyUndescribed = [
            'mcp.servers.signIn.start',
            'mcp.servers.create',
            'registries.updates.check',
            'registries.sources.detect',
            'registries.sources.create',
            'registries.sources.update',
            'registries.sources.token.set',
            'registries.sources.delete',
            'secrets.list',
            'secrets.create',
            'secrets.update',
            'secrets.delete',
            'secrets.link',
            'secrets.export',
            'mcp.rules.set',
            'skills.rules.set',
            'session.capabilities.get',
            'session.capabilities.set',
            'skills.found.read',
            'skills.found.adopt',
            'skills.list',
            'skills.create',
            'skills.update',
            'skills.duplicate',
            'skills.delete',
            'skills.install',
            'skills.export',
            'skills.updates.diff',
            'skills.updates.apply',
            'review.apply',
        ] as const;
        const missing = previouslyUndescribed.filter(id => !getActionSpec(id).inputHints?.description?.trim());
        expect(missing).toEqual([]);
    });

    it('splits resource reads from changes while leaving Session and Source control in their own families', () => {
        const sections = groupActionSettingsEntriesByFamily([
            entry('machines.storage.trash.move', 'Move items to Trash'),
            entry('machines.vitals.get', 'Read vitals'),
            entry('machines.processes.startAgain', 'Start again'),
            entry('machines.resources.policy.get', 'Read resource policy'),
            entry('machines.guard.get', 'Read guard'),
            entry('machines.processes.list', 'List processes'),
            entry('machines.storage.summary.get', 'Read storage summary'),
            entry('machines.resources.policy.set', 'Change resource policy'),
            entry('session.stop', 'Stop session'),
            entry('scm.worktree.remove', 'Remove worktree'),
        ]);

        const resources = sections.filter(section => section.family === 'resources');
        expect(resources.map((section) => section.titleKey)).toEqual([
            'settingsActions.families.resources.reading.title',
            'settingsActions.families.resources.changing.title',
        ]);
        expect(resources[0]?.entries.map((candidate) => candidate.actionId)).toEqual([
            'machines.vitals.get',
            'machines.resources.policy.get',
            'machines.guard.get',
            'machines.processes.list',
            'machines.storage.summary.get',
        ]);
        expect(resources[1]?.entries.map((candidate) => candidate.actionId)).toEqual([
            'machines.storage.trash.move',
            'machines.processes.startAgain',
            'machines.resources.policy.set',
        ]);
        expect(sections.find(section => section.family === 'session')?.entries.map((candidate) => candidate.actionId)).toEqual(['session.stop']);
        expect(sections.find(section => section.family === 'scm')?.entries.map((candidate) => candidate.actionId)).toEqual(['scm.worktree.remove']);
        expect(resources[1]?.relatedActionIds).toEqual(['session.stop', 'scm.worktree.remove']);
    });
});
