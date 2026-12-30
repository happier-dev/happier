import * as React from 'react';
import { afterEach, expect, it } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';

import { VoicePipelineReadinessFacts, type VoicePipelineStep } from './VoicePipelineCard';

afterEach(standardCleanup);

const step = (roleLabel: string, message: string | null): VoicePipelineStep => ({
    key: roleLabel, roleLabel, mark: null, name: 'Local speech model', where: 'devbox', whereIcon: 'desktop',
    readiness: message ? { tone: 'needs_setup', message } : null,
});

it('names the part each open fact belongs to only when more than one is open', async () => {
    const status = { tone: 'needs_setup', text: 'Needs setup' } as const;
    const two = await renderScreen(<VoicePipelineReadinessFacts status={status}
        steps={[step('Hear', 'Install a model.'), step('Think', null), step('Speak', 'Install a model.')]} />);
    expect(two.getTextContent()).toContain('Hear');
    expect(two.getTextContent()).toContain('Speak');
    expect(two.getTextContent()).not.toContain('Think');
    const one = await renderScreen(<VoicePipelineReadinessFacts status={status} steps={[step('Hear', 'Install a model.')]} />);
    expect(one.getTextContent()).toContain('Install a model.');
    expect(one.getTextContent()).not.toContain('Hear');
});
