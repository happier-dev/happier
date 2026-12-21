import { expect, it } from 'vitest';

import { parseTriageActions } from './actions.js';

// Triage action catalogs written before the Session preset rename name the Preset as profileId.
it('reads a stored triage action that names its Preset', () => {
    const stored = { actionId: 'my-act', label: 'Mine', enabled: true, appliesTo: ['pullRequest'], profileId: null,
        workspaceMode: 'pull_request',
        target: { kind: 'agent', delivery: 'compose', promptInvocationId: null, seededFallbackInstruction: 'Review it' } };
    const parsed = parseTriageActions({ v: 1, actions: [stored] }, []);
    expect(parsed).not.toMatchObject({ kind: 'unreadable' });
    expect(JSON.stringify(parsed)).toContain('my-act');
});
