import { describe, expect, it } from 'vitest';

import { normalizeEditInput } from './edit';
import { normalizeBashInput } from './execute';
import { normalizeReadInput } from './read';
import { normalizeWriteInput } from './write';
import { normalizeTodoWriteInput } from './todo';
import { canonicalizeToolNameV2 } from '../index';
import { normalizeAntigravityToolName, resolveAntigravityAcpToolName } from '../../../../../../../packages/plugins/antigravity/src/agent/normalize/toolNames';

// Input shapes `agy acp` 1.5.18 sends for run_command, view_file and replace_file_content.
describe('agy tool inputs', () => {
  it('reads the shell command from CommandLine', () => {
    expect(normalizeBashInput({ CommandLine: 'npm test', WaitMsBeforeAsync: 500, IsDaemon: false }))
      .toMatchObject({ command: 'npm test' });
  });

  it('reads the file path from Path', () => {
    expect(normalizeReadInput({ Path: '/repo/a.ts', StartLine: 1, EndLine: 20 })).toMatchObject({ file_path: '/repo/a.ts' });
  });

  it('reads the edited path and replaced text from Path, Target and Replacement', () => {
    expect(normalizeEditInput({ Path: '/repo/a.ts', Target: 'const a = 1;', Replacement: 'const a = 2;' }))
      .toMatchObject({ file_path: '/repo/a.ts', old_string: 'const a = 1;', new_string: 'const a = 2;' });
  });

  it('treats an edit that sends the whole file as Content as a write of that file', () => {
    const input = { Path: '/repo/b.ts', Content: 'export {};\n', Overwrite: true };
    expect(canonicalizeToolNameV2({ protocol: 'acp', toolName: 'edit', toolInput: input })).toBe('Write');
    expect(normalizeWriteInput(input)).toMatchObject({ file_path: '/repo/b.ts', content: 'export {};\n' });
  });

  it('presents the update_steps checklist as the todo list', () => {
    // agy reports its step checklist only as a generic `Run update_steps` tool call (never an ACP plan).
    const input = {
      steps: [{ title: 'Create a.txt', status: 'done' }, { title: 'Create b.txt', status: 'in_progress' }, { title: 'Ship', status: 'pending' }],
      _acp: { title: 'Run update_steps' },
    };
    const toolName = resolveAntigravityAcpToolName({ toolName: 'other', toolCallId: 'call-1', input, context: { toolCallCountSincePrompt: 0 } });
    expect(toolName).toBe('TodoWrite');
    // CLI transcripts name the same tool directly with the same arguments.
    expect(normalizeAntigravityToolName({ sourceName: 'update_steps', input: { steps: input.steps } })).toBe('TodoWrite');
    expect(canonicalizeToolNameV2({ protocol: 'acp', toolName: 'TodoWrite', toolInput: input })).toBe('TodoWrite');
    expect(normalizeTodoWriteInput(input)).toEqual({ todos: [
      { content: 'Create a.txt', status: 'completed' },
      { content: 'Create b.txt', status: 'in_progress' },
      { content: 'Ship', status: 'pending' },
    ] });
  });
});
