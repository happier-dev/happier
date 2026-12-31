import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect, it } from 'vitest';

import { fakeClaudeFixturePath } from './fakeClaude';

it('returns a Workflow file when the report example is followed by more instructions', () => {
  const directory = mkdtempSync(join(tmpdir(), 'fake-claude-report-'));
  const sessionId = 'workflow-step-session';
  const example = JSON.stringify({
    summary: '...',
    deliverables: [{ kind: 'workspace_file', sessionId, path: 'relative/path', title: '...' }],
  });
  const input = {
    type: 'user',
    message: {
      role: 'user',
      content: [
        'AUTOMATION_V3_STOCK_LIST',
        `When you made files for the person, answer only with ${example}. You can also name an already kept file. Otherwise answer normally.`,
      ].join('\n\n'),
    },
  };

  try {
    const stdout = execFileSync(process.execPath, [
      fakeClaudeFixturePath(), '--input-format', 'stream-json', '--output-format', 'stream-json',
    ], {
      cwd: directory,
      env: { ...process.env, CLAUDE_CONFIG_DIR: directory },
      input: `${JSON.stringify(input)}\n`,
      encoding: 'utf8',
    });

    const events = stdout.trim().split('\n').map(line => JSON.parse(line));
    const reply = events.find(event => event.type === 'assistant');
    expect(JSON.parse(reply.message.content[0].text)).toEqual({
      summary: 'Stock list ready',
      deliverables: [{ kind: 'workspace_file', sessionId, path: 'stock-list.html', title: 'Stock list' }],
    });
    expect(events).toContainEqual(expect.objectContaining({ type: 'result', subtype: 'success' }));
    expect(readFileSync(join(directory, 'stock-list.html'), 'utf8')).toContain('<h1>Stock list</h1>');
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
