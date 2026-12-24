import { describe, it, expect } from 'vitest';
import { mkdir, writeFile, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { withTempDir } from '@/testkit/fs/tempDir';
import { localWorkspaceSource } from '@/workspaces/source/localWorkspaceSource';
import { runWithWorkspaceSource } from '@/workspaces/source/workspaceSource';
import { extractShellCommand, isToolAllowedForSession, makeToolIdentifier } from './permissionToolIdentifier';

describe('permissionToolIdentifier', () => {
  it('does not use controller realpaths to grant a scoped target Read', async () => {
    await withTempDir('happier-target-tool-scope-', async directory => {
      const path = join(directory, 'same.txt');
      await writeFile(path, 'controller file inside scope');
      const source = { ...localWorkspaceSource, kind: 'target' as const, id: 'guest' };
      expect(runWithWorkspaceSource(source,
        () => isToolAllowedForSession([`Read(${directory}/**)`], 'Read', { path }))).toBe(false);
    });
  });
  it('matches an MCP server wildcard without admitting another server', () => {
    const allowed = ['mcp__wilson-intake__*'];
    expect(isToolAllowedForSession(allowed, 'mcp__wilson-intake__intake_lead', {})).toBe(true);
    expect(isToolAllowedForSession(allowed, 'mcp__wilson-other__intake_lead', {})).toBe(false);
  });
  it('confines scoped Read rules to real files beneath the allowed directory', async () => {
    await withTempDir('happier-tool-scope-', async (directory) => {
      const attachments = join(directory, 'attachments');
      await mkdir(attachments);
      const inside = join(attachments, 'lead.pdf');
      const outside = join(directory, 'canary.txt');
      await writeFile(inside, 'lead');
      await writeFile(outside, 'canary');
      const allowed = [`Read(${attachments}/**)`];
      expect(isToolAllowedForSession(allowed, 'Read', { file_path: inside })).toBe(true);
      expect(isToolAllowedForSession(allowed, 'Read', { file_path: outside })).toBe(false);
      expect(isToolAllowedForSession(allowed, 'Read', { file_path: join(attachments, '..', 'canary.txt') })).toBe(false);
      expect(isToolAllowedForSession(allowed, 'Read', {})).toBe(false);
      if (process.platform !== 'win32') {
        const link = join(attachments, 'escape');
        await symlink(outside, link);
        expect(isToolAllowedForSession(allowed, 'Read', { file_path: link })).toBe(false);
      }
    });
  });
  it('extracts command from bash -lc wrapper arrays', () => {
    expect(extractShellCommand({ command: ['bash', '-lc', 'echo hello'] })).toBe('echo hello');
  });

  it('joins command arrays when not a shell wrapper', () => {
    expect(extractShellCommand({ command: ['git', 'status', '--porcelain'] })).toBe('git status --porcelain');
  });

  it('extracts command from items[] wrapper', () => {
    expect(extractShellCommand({ items: ['bash', '-lc', 'echo hello'] })).toBe('echo hello');
  });

  it('extracts command from execute tool titles', () => {
    expect(
      extractShellCommand({
        toolCall: {
          kind: 'execute',
          title:
            "node apps/cli/src/index.ts tools call --source happier --tool change_title --args-json '{\"title\":\"Done\"}' --json",
        },
      }),
    ).toBe(
      "node apps/cli/src/index.ts tools call --source happier --tool change_title --args-json '{\"title\":\"Done\"}' --json",
    );
  });

  it('extracts command from titles when the resolved tool name is shell-like', () => {
    expect(
      extractShellCommand({
        toolCall: {
          kind: 'other',
          toolName: 'Bash',
          title: 'git status --porcelain',
        },
      }),
    ).toBe('git status --porcelain');
  });

  it('builds a specific identifier for bash with a command', () => {
    expect(makeToolIdentifier('bash', { command: ['bash', '-lc', 'echo hello'] })).toBe('bash(echo hello)');
  });

  it('keeps non-shell tool identifiers as toolName only', () => {
    expect(makeToolIdentifier('read', { path: 'foo' })).toBe('read');
  });

  it('treats non-shell tool names as case-insensitive for allowlist matching (legacy → canonical)', () => {
    const allowed = new Set(['read']);
    expect(isToolAllowedForSession(allowed, 'Read', { path: 'foo' })).toBe(true);
  });

  it('treats non-shell tool names as case-insensitive for allowlist matching (canonical → legacy)', () => {
    const allowed = new Set(['Read']);
    expect(isToolAllowedForSession(allowed, 'read', { path: 'foo' })).toBe(true);
  });

  it('accepts shell-tool synonyms for exact matches', () => {
    const allowed = new Set(['execute(git status)']);
    expect(isToolAllowedForSession(allowed, 'bash', { command: 'git status' })).toBe(true);
  });

  it('accepts direct shell tool-name identifiers for tool-wide session approvals', () => {
    const allowed = new Set(['Bash']);
    expect(isToolAllowedForSession(allowed, 'bash', { command: 'git status' })).toBe(true);
  });

  it('accepts shell-tool synonyms for prefix matches', () => {
    const allowed = new Set(['execute(git status:*)']);
    expect(isToolAllowedForSession(allowed, 'bash', { command: 'git status --porcelain' })).toBe(true);
  });

  it('requires explicit approval for leading env assignments', () => {
    const allowed = new Set(['execute(git:*)']);
    expect(isToolAllowedForSession(allowed, 'bash', { command: 'FOO=bar git status --porcelain' })).toBe(false);
  });

  it('requires explicit approval for a leading unset prelude segment', () => {
    const allowed = new Set(['execute(pwd:*)']);
    expect(
      isToolAllowedForSession(allowed, 'bash', {
        command:
          'unset ANTHROPIC_API_KEY ANTHROPIC_AUTH_TOKEN ANTHROPIC_OAUTH_TOKEN CLAUDE_CODE_OAUTH_TOKEN CLAUDE_CODE_SETUP_TOKEN; pwd',
      }),
    ).toBe(false);
  });

  it('does not treat chained commands as allowed unless each segment is allowed', () => {
    const allowed = new Set(['execute(git:*)']);
    expect(isToolAllowedForSession(allowed, 'bash', { command: 'git status && rm -rf /tmp/x' })).toBe(false);
  });

  it('allows chained commands when each segment is allowed', () => {
    const allowed = new Set(['execute(git:*)', 'execute(rm:*)']);
    expect(isToolAllowedForSession(allowed, 'bash', { command: 'git status && rm -rf /tmp/x' })).toBe(true);
  });

  it('does not treat pipelines as allowed unless each segment is allowed', () => {
    const allowed = new Set(['execute(git:*)']);
    expect(isToolAllowedForSession(allowed, 'bash', { command: 'git diff | cat' })).toBe(false);
  });

  it('allows pipelines when each segment is allowed', () => {
    const allowed = new Set(['execute(git:*)', 'execute(cat:*)']);
    expect(isToolAllowedForSession(allowed, 'bash', { command: 'git diff | cat' })).toBe(true);
  });

  it("lets a listed plugin Action's id stand for that Action only", () => {
    const allowed = ['acme.notes/actions/publish'];
    const execute = 'mcp__happier__action_execute';
    expect(isToolAllowedForSession(allowed, execute, { actionId: 'acme.notes/actions/publish', input: {} })).toBe(true);
    expect(isToolAllowedForSession(allowed, execute, { actionId: 'acme.notes/actions/delete', input: {} })).toBe(false);
  });

  it("lets a listed Action's name stand for that Action only, also through action_execute", () => {
    const allowed = ['workflow.run.start'];
    const execute = 'mcp__happier__action_execute';
    expect(isToolAllowedForSession(allowed, execute, { actionId: 'workflow.run.start', input: {} })).toBe(true);
    expect(isToolAllowedForSession(allowed, 'mcp__happier__workflow_run_start', {})).toBe(true);
    expect(isToolAllowedForSession(allowed, execute, { actionId: 'session.message.send', input: {} })).toBe(false);
    expect(isToolAllowedForSession(allowed, execute, {})).toBe(false);
    expect(isToolAllowedForSession(allowed, 'mcp__happier__session_message_send', {})).toBe(false);
    expect(isToolAllowedForSession(allowed, 'mcp__other__action_execute', { actionId: 'workflow.run.start' })).toBe(false);
    expect(isToolAllowedForSession(allowed, 'bash', { command: 'workflow.run.start' })).toBe(false);
  });
});
