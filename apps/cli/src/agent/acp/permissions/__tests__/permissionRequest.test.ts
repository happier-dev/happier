import { describe, expect, it } from 'vitest';

import {
  extractPermissionInputWithFallback,
  extractPermissionToolNameHint,
  refinePermissionToolNameWithInput,
  resolvePermissionToolName,
  shouldReplaceCachedPermissionToolName,
} from '../permissionRequest';

describe('extractPermissionInputWithFallback', () => {
  // Kimi Code 2.9.0 packages/acp-server/src/approval.ts emits these display blocks without rawInput or kind.
  it('uses the full execute approval command and working directory instead of the action summary', () => {
    const command = "printf '%s\\n' 'first line'\n  printf '%s\\n' 'second line'";
    const request = {
      toolCall: {
        title: 'Bash',
        content: [
          { type: 'content', content: { type: 'text', text: command } },
          { type: 'content', content: { type: 'text', text: 'Working directory\nC:\\Work Space' } },
          { type: 'content', content: { type: 'text', text: "Requesting approval to run `printf 'first line'`" } },
        ],
      },
    };

    expect(extractPermissionInputWithFallback(request)).toEqual({ command, cwd: 'C:\\Work Space' });
    // The input the same call already named wins; the approval's text then only adds the folder.
    expect(extractPermissionInputWithFallback(request, { command: 'rm -rf build' }))
      .toEqual({ command: 'rm -rf build', cwd: 'C:\\Work Space' });
  });

  it('passes a file-only approval location to the canonical file renderer input', () => {
    const request = {
      toolCall: {
        title: 'Write',
        locations: [{ path: '/work/project with spaces/note.txt' }],
        content: [{ type: 'content', content: { type: 'text', text: 'Requesting approval to write a file' } }],
      },
    };

    expect(extractPermissionInputWithFallback(request)).toEqual({ file_path: '/work/project with spaces/note.txt' });
  });

  it('uses the typed ACP diff for an edit approval without a cached tool call', () => {
    const request = {
      toolCall: {
        title: 'Edit',
        locations: [{ path: '/work/note.txt' }],
        content: [
          { type: 'diff', path: '/work/note.txt', oldText: '  before\n', newText: '  after\n' },
          { type: 'content', content: { type: 'text', text: 'Requesting approval to edit a file' } },
        ],
      },
    };

    expect(extractPermissionInputWithFallback(request)).toEqual({ file_path: '/work/note.txt', old_string: '  before\n', new_string: '  after\n' });
  });

  it('uses params input when present', () => {
    expect(
      extractPermissionInputWithFallback(
        { toolCall: { rawInput: { filePath: '/tmp/a' } } },
        { filePath: '/tmp/fallback' },
      )
    ).toEqual({ filePath: '/tmp/a' });
  });

  it.each([['a string', 'rm -rf build', 'rm -rf build'], ['an argument list', ['rm', 'my build'], ['rm', 'my build']]])(
    'uses the input the same call sent earlier as %s', (_name, earlier, command) => {
      expect(extractPermissionInputWithFallback({ toolCall: { kind: 'execute', title: 'Clean up' } }, earlier)).toEqual({ command });
    });

  // Kiro 3.14.0 names the tool in the call itself; its later question carries the id and a title only.
  it('shows the file and both texts of an edit whose question repeats neither its tool nor its input', () => {
    const edit = { command: 'strReplace', path: '/work/notes.txt', oldStr: '  line one', newStr: '  line two' };
    expect(extractPermissionInputWithFallback({ toolCall: { title: 'Editing notes.txt' } }, edit, 'edit'))
      .toEqual({ ...edit, file_path: '/work/notes.txt', old_string: '  line one', new_string: '  line two' });
  });

  it('names one operation for an argument list, whichever field carries it', () => {
    const argv = ['rm', 'my build'];
    expect(extractPermissionInputWithFallback({ toolCall: { kind: 'execute', rawInput: { argv } } })).toEqual({ argv, command: "rm 'my build'" });
  });

  it('wraps raw argv arrays as a command record', () => {
    expect(
      extractPermissionInputWithFallback(
        { toolCall: { rawInput: ['bash', '-lc', 'echo hi'] } },
      ),
    ).toEqual({ command: ['bash', '-lc', 'echo hi'] });
  });

  it('wraps raw string inputs as a command record', () => {
    expect(
      extractPermissionInputWithFallback(
        { toolCall: { rawInput: "bash -lc 'echo hi'" } },
      ),
    ).toEqual({ command: "bash -lc 'echo hi'" });
  });

  it('keeps write inputs whose content field is the file text', () => {
    const rawInput = { file_path: '/tmp/outside/a.txt', content: 'OUTSIDE_DEFAULT_E2E' };
    expect(
      extractPermissionInputWithFallback({ toolCall: { kind: 'edit', rawInput } }),
    ).toEqual(rawInput);
  });

  it('uses toolCallId fallback when params input is empty', () => {
    expect(
      extractPermissionInputWithFallback(
        { toolCall: { kind: 'other' } },
        { filePath: '/tmp/fallback' },
      )
    ).toEqual({ filePath: '/tmp/fallback' });
  });

  it('returns empty object when nothing is available', () => {
    expect(extractPermissionInputWithFallback({})).toEqual({});
  });

  it.each([
    ['a title', { title: 'git status --short' }],
    ['a title with a command prefix', { title: 'Run terminal command: git status --short' }],
    ['a quoted word in the text', { content: [{ type: 'content', content: { type: 'text', text: 'Run `git status`' } }] }],
    ['shell metadata', { rawInput: { title: 'bash -lc ls', description: 'Shell', _acp: { title: 'bash -lc ls' } } }],
  ])('never takes %s for the command', (_name, words) => {
    expect(extractPermissionInputWithFallback({ toolCall: { kind: 'execute', ...words } })).toEqual({});
    expect(extractPermissionInputWithFallback({ toolCall: { kind: 'execute', ...words } }, { command: 'rm -rf build' }))
      .toEqual({ command: 'rm -rf build' });
  });

  it('keeps a command whose input also carries text content or items', () => {
    const rawInput = { command: 'rm -rf build', content: [{ text: '`ls`' }], items: ['ls'] };
    expect(extractPermissionInputWithFallback({ toolCall: { kind: 'execute', rawInput } })).toEqual(rawInput);
  });

  it('does not turn non-execute titles into command input', () => {
    expect(
      extractPermissionInputWithFallback(
        {
          toolCall: {
            kind: 'read',
            title: 'cat package.json',
          },
          options: [
            { optionId: 'proceed_always', kind: 'allow_always', name: 'Allow for this session' },
            { optionId: 'proceed_once', kind: 'allow_once', name: 'Allow' },
            { optionId: 'cancel', kind: 'reject_once', name: 'Reject' },
          ],
        } as any,
        { path: 'package.json' },
      ),
    ).toEqual({ path: 'package.json', file_path: 'package.json' });
  });

  it('does not derive command input from permission option labels', () => {
    expect(
      extractPermissionInputWithFallback(
        {
          toolCall: {
            kind: 'execute',
          },
          options: [
            { optionId: 'proceed_always', kind: 'allow_always', name: 'Allow for this session' },
            { optionId: 'proceed_once', kind: 'allow_once', name: 'Allow' },
            { optionId: 'cancel', kind: 'reject_once', name: 'Reject' },
          ],
        } as any,
      ),
    ).toEqual({});
  });

  it('falls back to cached input instead of permission option labels', () => {
    expect(
      extractPermissionInputWithFallback(
        {
          toolCall: {
            kind: 'execute',
          },
          options: [
            { optionId: 'proceed_always', kind: 'allow_always', name: 'Allow for this session' },
            { optionId: 'proceed_once', kind: 'allow_once', name: 'Allow' },
            { optionId: 'cancel', kind: 'reject_once', name: 'Reject' },
          ],
        } as any,
        { command: 'git status --porcelain' },
      ),
    ).toEqual({ command: 'git status --porcelain' });
  });
});

describe('extractPermissionToolNameHint', () => {
  it('prefers title-derived tool name when kind is generic and title is more specific', () => {
    expect(
      extractPermissionToolNameHint({
        toolCall: {
          kind: 'other',
          toolName: 'Read',
          title: 'Edit file outside working directory: /tmp/outside.txt',
        },
      })
    ).toBe('Edit');
  });

  it('does not downgrade a dangerous toolName based on a safer-looking title', () => {
    expect(
      extractPermissionToolNameHint({
        toolCall: {
          kind: 'other',
          toolName: 'Bash',
          title: 'Read file outside working directory: /tmp/outside.txt',
        },
      })
    ).toBe('Bash');
  });

  it('does not override toolName with non-tool title prefixes', () => {
    expect(
      extractPermissionToolNameHint({
        toolCall: {
          kind: 'other',
          toolName: 'Read',
          title: 'Access to file outside working directory: /tmp/outside.txt',
        },
      })
    ).toBe('Read');
  });

  it('infers ACP web wrapper tool names from rawInput metadata when kind is a generic file/web family', () => {
    expect(
      extractPermissionToolNameHint({
        toolCall: {
          kind: 'read',
          toolName: 'Read',
          rawInput: {
            title: 'web_fetch',
            description: 'web_fetch',
            _acp: { title: 'web_fetch' },
            url: 'https://example.com',
          },
        },
      } as any),
    ).toBe('web_fetch');
  });

  it('infers change_title from ACP metadata when the provider reports a generic tool kind', () => {
    expect(
      extractPermissionToolNameHint({
        toolCall: {
          kind: 'other',
          toolName: 'unknown',
          rawInput: {
            title: 'change_title',
            description: 'change_title',
            _acp: { title: 'change_title' },
          },
        },
      } as any),
    ).toBe('change_title');
  });
});

describe('resolvePermissionToolName', () => {
  it('upgrades a cached generic tool name when permission metadata is more specific', () => {
    expect(
      resolvePermissionToolName({
        toolNameHint: 'web_fetch',
        mappedToolName: 'read',
      }),
    ).toBe('web_fetch');
  });

  it('does not downgrade a cached specific tool name to a generic hint', () => {
    expect(
      resolvePermissionToolName({
        toolNameHint: 'read',
        mappedToolName: 'web_fetch',
      }),
    ).toBe('web_fetch');
  });

  it('upgrades cached tool names when the new hint is higher risk (even if not more specific)', () => {
    expect(shouldReplaceCachedPermissionToolName('read', 'bash')).toBe(true);
    expect(
      resolvePermissionToolName({
        toolNameHint: 'bash',
        mappedToolName: 'read',
      }),
    ).toBe('bash');
  });
});

describe('refinePermissionToolNameWithInput', () => {
  it('upgrades a generic read hint when fallback input carries ACP web_fetch metadata', () => {
    expect(
      refinePermissionToolNameWithInput('read', {
        title: 'web_fetch',
        description: 'web_fetch',
        _acp: { title: 'web_fetch' },
      }),
    ).toBe('web_fetch');
  });

  it('does not downgrade a specific tool name when fallback input is generic', () => {
    expect(
      refinePermissionToolNameWithInput('web_fetch', {
        title: 'read',
        description: 'read',
        _acp: { title: 'read' },
      }),
    ).toBe('web_fetch');
  });
});
