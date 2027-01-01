import { describe, expect, it } from 'vitest';
import { roleInstructionsFromTextV1 } from '@happier-dev/protocol/prompts/roles/roleInstructionsV1';

import { describeRoleRow, describeRoleSource } from './rolePresentation';
import { t } from '@/text';

describe('role source presentation', () => {
    it('names a plugin by its admitted display name rather than its opaque id', () => {
        const entry = { source: 'plugin' as const, pluginId: 'com.example.roles', pluginDisplayName: 'Example tools' };
        const label = describeRoleSource(entry);
        expect(label).toContain(entry.pluginDisplayName);
        expect(label).not.toContain(entry.pluginId);
    });
});

describe('role row line', () => {
    const instructions = roleInstructionsFromTextV1('Writes release notes. Never edits code.');

    it('says what the role is for', () => {
        expect(describeRoleRow({ role: { roleId: 'writer', instructions } }, { label: null, unavailable: false })).toBe('Writes release notes.');
    });

    it('says to choose an engine when the role names one this Account has not enabled', () => {
        const line = describeRoleRow({ role: { roleId: 'writer', instructions, engine: { agentTargetKey: 'backend:gone:configured:gone' } } },
            { label: 'gone-model', unavailable: true });
        expect(line).toContain('gone-model');
        expect(line).toContain(t('roles.rail.chooseEngine'));
    });
});
