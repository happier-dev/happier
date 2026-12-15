import { describe, expect, it } from 'vitest';

import { listVoiceToolActionSpecs } from './actionSpecs.js';
import { describeActionForVoiceTool } from './actionVoiceToolSummary.js';

describe('describeActionForVoiceTool', () => {
    const description = 'Send the request to the coding session and return the resulting status.';
    const hint = 'Send to session';
    const spec = {
        title: 'Send a request',
        description,
        inputHints: { description: hint },
    } satisfies Parameters<typeof describeActionForVoiceTool>[0];

    it('uses the Action instructions when the form supplies separate help text', () => {
        expect(describeActionForVoiceTool(spec)).toBe(description);
    });

    it('uses the form help text when the Action instructions are blank', () => {
        expect(describeActionForVoiceTool({ ...spec, description: '   ' })).toBe(hint);
    });
});

// These 63 Actions already shared descriptions in 13 groups before Voice changed precedence.
// Keep each group separate so an Action joining another group is reported as a new collision.
const knownSharedDescriptionGroups: readonly (readonly string[])[] = [
    [
        'actions.policy.get',
        'actions.policy.reset',
        'actions.policy.set',
    ],
    [
        'artifact.access.grants.list',
        'artifact.access.grants.remove',
        'artifact.access.grants.set',
    ],
    [
        'machines.terminal.close',
        'machines.terminal.open',
        'machines.terminal.restart',
        'machines.terminal.write',
    ],
    [
        'machines.terminal.list',
        'machines.terminal.read',
    ],
    [
        'machines.worker.policy.set',
        'projects.worker.preferences.reset',
        'projects.worker.preferences.set',
    ],
    [
        'notifications.desktop.permission.read',
        'notifications.desktop.permission.request',
    ],
    [
        'notifications.push.permission.read',
        'notifications.push.permission.request',
    ],
    [
        'notifications.push.tokens.list',
        'notifications.push.tokens.remove',
    ],
    [
        'notifications.webhooks.add',
        'notifications.webhooks.list',
        'notifications.webhooks.remove',
        'notifications.webhooks.signingSecret.clear',
        'notifications.webhooks.signingSecret.set',
        'notifications.webhooks.update',
    ],
    [
        'session.delivery.mute.list',
        'session.delivery.mute.remove',
        'session.delivery.mute.set',
    ],
    [
        'session.terminals.close',
        'session.terminals.close_others',
        'session.terminals.close_tab',
        'session.terminals.detach',
        'session.terminals.focus',
        'session.terminals.list',
        'session.terminals.list_view',
        'session.terminals.open',
        'session.terminals.open_in_details',
        'session.terminals.rename',
        'session.terminals.reorder',
        'session.terminals.resize',
        'session.terminals.restart',
        'session.terminals.run_script',
        'session.terminals.split',
    ],
    [
        'settings.get',
        'settings.invoke',
        'settings.reset',
    ],
    [
        'workspace.files.link.get',
        'workspace.groups.focus',
        'workspace.groups.maximize',
        'workspace.groups.restore',
        'workspace.resize',
        'workspace.split',
        'workspace.tabs.activate',
        'workspace.tabs.close',
        'workspace.tabs.closed.list',
        'workspace.tabs.list',
        'workspace.tabs.move',
        'workspace.tabs.open',
        'workspace.tabs.pin',
        'workspace.tabs.reopen',
        'workspace.tabs.reorder',
    ],
];

describe('Voice Action catalog descriptions', () => {
    it('does not make any additional Voice tools share a description', () => {
        const actionsByDescription = new Map<string, string[]>();
        for (const spec of listVoiceToolActionSpecs()) {
            const description = describeActionForVoiceTool(spec).replace(/\s+/g, ' ');
            const ids = actionsByDescription.get(description);
            if (ids) ids.push(spec.id);
            else actionsByDescription.set(description, [spec.id]);
        }

        const newGroups = [...actionsByDescription.values()]
            .filter(ids => ids.length > 1)
            .filter(ids => !knownSharedDescriptionGroups.some(known => ids.every(id => known.includes(id))))
            .map(ids => ids.sort());

        expect(newGroups).toEqual([]);
    });
});
