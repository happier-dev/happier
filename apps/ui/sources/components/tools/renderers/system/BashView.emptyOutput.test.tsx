import React from 'react';
import { USER_SHELL_TOOL_INPUT } from '@/sync/domains/messages/userShellToolInput';

import { describe, expect, it, vi } from 'vitest';
import { collectHostText, makeToolCall, makeToolViewProps, renderScreen } from '@/dev/testkit';
import { installSystemToolRendererCommonModuleMocks } from './systemToolRendererTestHelpers';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('@/components/ui/text/Text', () => ({
    Text: (props: any) => React.createElement('Text', props, props.children),
    TextSelectabilityScope: (props: any) => React.createElement('TextSelectabilityScope', props, props.children),
}));

installSystemToolRendererCommonModuleMocks({
    text: async () => {
        const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
        return createTextModuleMock({ translate: (key) => key });
    },
});

const NOTICE = 'commandView.completedWithNoOutput';

async function renderOutput(state: 'running' | 'completed', stdout: string, input: object = USER_SHELL_TOOL_INPUT) {
    const { BashView } = await import('./BashView');
    const tool = makeToolCall({ name: 'Bash', state, input, result: { stdout, stderr: '' } });
    const screen = await renderScreen(React.createElement(BashView, makeToolViewProps(tool, { detailLevel: 'summary' })));
    return collectHostText(screen.tree).join('\n');
}

describe('BashView empty output', () => {
    it.each([
        ['no output', ''],
        ['a newline', '\n'],
        ['more blank lines than the card shows', '\n'.repeat(6001)],
    ])('says a finished command without a command line printed nothing: %s', async (_label, stdout) => {
        const text = await renderOutput('completed', stdout);
        expect(text).toContain(NOTICE);
        expect(text).not.toContain('…');
    });

    it('does not say so while the command is running', async () => {
        expect(await renderOutput('running', '')).not.toContain(NOTICE);
    });

    it('keeps the empty-output notice exclusive to user shell rows', async () => {
        expect(await renderOutput('completed', '', {})).not.toContain(NOTICE);
    });

    it('keeps the ellipsis when cut output had visible text', async () => {
        const text = await renderOutput('completed', `done${'\n'.repeat(6001)}`);
        expect(text).toContain('…');
        expect(text).not.toContain(NOTICE);
    });
});
