import { describe, expect, it, vi } from 'vitest';
import type { ToolCall } from '@happier-dev/session-core/messages';

import { installToolShellPresentationCommonModuleMocks } from './toolShellPresentationTestHelpers';

// Platform boundaries only; the catalog and its words are real.
installToolShellPresentationCommonModuleMocks({ text: () => vi.importActual('@/text') });

const { resolveToolHeaderTextPresentation } = await import('./resolveToolHeaderTextPresentation');

function makeToolCall(overrides: Partial<ToolCall>): ToolCall {
    return { name: 'Unknown', state: 'completed', input: {}, result: null, createdAt: 1, startedAt: 1, completedAt: 1,
        description: null, permission: undefined, ...overrides };
}

describe('resolveToolHeaderTextPresentation: a call\'s purpose', () => {
    it('leads a work call with the agent\'s own purpose, keeping what it touched beside it (#996)', () => {
        const run = resolveToolHeaderTextPresentation({ metadata: null, tool: makeToolCall({ name: 'Bash',
            description: 'Run the settings suite', input: { command: 'yarn test settings' } }) });
        expect(run.title).toBe('Run the settings suite');
        expect(run.subtitle).toBe('yarn test settings');
        const edit = resolveToolHeaderTextPresentation({ metadata: null, tool: makeToolCall({ name: 'Edit',
            description: 'Key the sheet by pathname', input: { file_path: '/repo/settingsRoutes.ts', old_string: 'a', new_string: 'b' } }) });
        expect(edit.title).toBe('Key the sheet by pathname');
        // A marker or a bare word is not a purpose; a question's description is its card's own field, not a purpose.
        const marker = resolveToolHeaderTextPresentation({ metadata: null, tool: makeToolCall({ name: 'Bash',
            description: 'execute', input: { command: 'yarn test settings' } }) });
        expect(marker.title).not.toBe('execute');
        const question = resolveToolHeaderTextPresentation({ metadata: null, tool: makeToolCall({ name: 'AskUserQuestion',
            description: 'Worker question', input: { questions: [] } }) });
        expect(question.title).not.toBe('Worker question');
    });

    it('keeps an approval on the call itself: the command leads, never the agent\'s description of it', () => {
        const tool = makeToolCall({ name: 'Bash', description: 'Run the settings suite', input: { command: 'rm -rf build' } });
        const model = resolveToolHeaderTextPresentation({ metadata: null, tool, purposeLead: false });
        expect(model.title).not.toBe('Run the settings suite');
        expect(model.subtitle).toBe('rm -rf build');
    });

});
