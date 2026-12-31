import { expect, it } from 'vitest';

import { LINEAR_PLUGIN } from './manifest.js';

it('does not offer starting work from an assigned Linear issue', () => {
    const [source] = LINEAR_PLUGIN.manifest.contributes.targetedPluginContributions;
    expect(source).toBeDefined();
    expect(source?.descriptor).not.toHaveProperty('assignmentEventId');
});
