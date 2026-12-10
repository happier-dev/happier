import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getProjectPath } from './path';

let previousClaudeConfigDir: string | undefined;
let previousHappierClaudeConfigDir: string | undefined;
let previousHome: string | undefined;

function restoreClaudeConfigDir(value: string | undefined): void {
  if (value === undefined) {
    delete process.env.CLAUDE_CONFIG_DIR;
    return;
  }
  process.env.CLAUDE_CONFIG_DIR = value;
}

function restoreHappierClaudeConfigDir(value: string | undefined): void {
  if (value === undefined) {
    delete process.env.HAPPIER_CLAUDE_CONFIG_DIR;
    return;
  }
  process.env.HAPPIER_CLAUDE_CONFIG_DIR = value;
}

function restoreHome(value: string | undefined): void {
  if (value === undefined) {
    delete process.env.HOME;
    return;
  }
  process.env.HOME = value;
}

describe('getProjectPath', () => {
  beforeEach(() => {
    previousClaudeConfigDir = process.env.CLAUDE_CONFIG_DIR;
    previousHappierClaudeConfigDir = process.env.HAPPIER_CLAUDE_CONFIG_DIR;
    previousHome = process.env.HOME;
    delete process.env.CLAUDE_CONFIG_DIR;
    delete process.env.HAPPIER_CLAUDE_CONFIG_DIR;
  });

  afterEach(() => {
    restoreClaudeConfigDir(previousClaudeConfigDir);
    restoreHappierClaudeConfigDir(previousHappierClaudeConfigDir);
    restoreHome(previousHome);
  });

  it('should replace slashes with hyphens in the project path', () => {
    process.env.CLAUDE_CONFIG_DIR = '/test/home/.claude';
    const workingDir = '/Users/steve/projects/my-app';
    const result = getProjectPath(workingDir);
    expect(result).toBe(join('/test/home/.claude', 'projects', '-Users-steve-projects-my-app'));
  });

  it('should replace dots with hyphens in the project path', () => {
    process.env.CLAUDE_CONFIG_DIR = '/test/home/.claude';
    const workingDir = '/Users/steve/projects/app.test.js';
    const result = getProjectPath(workingDir);
    expect(result).toBe(join('/test/home/.claude', 'projects', '-Users-steve-projects-app-test-js'));
  });

  it('keeps a Windows absolute workspace verbatim instead of grafting it onto the POSIX cwd', () => {
    process.env.CLAUDE_CONFIG_DIR = '/test/home/.claude';
    const result = getProjectPath('C:\\Users\\me');
    expect(result).toBe(join('/test/home/.claude', 'projects', 'C--Users-me'));
  });

  it('should handle paths with both slashes and dots', () => {
    process.env.CLAUDE_CONFIG_DIR = '/test/home/.claude';
    const workingDir = '/var/www/my.site.com/public';
    const result = getProjectPath(workingDir);
    expect(result).toBe(join('/test/home/.claude', 'projects', '-var-www-my-site-com-public'));
  });

  it('should replace all non [a-zA-Z0-9-] characters to match Claude Code parity', () => {
    process.env.CLAUDE_CONFIG_DIR = '/test/home/.claude';

    expect(getProjectPath('/Users/alice/@work/repo')).toBe(
      join('/test/home/.claude', 'projects', '-Users-alice--work-repo'),
    );

    expect(getProjectPath('/Users/alice/projects/repo (v2) [x]')).toBe(
      join('/test/home/.claude', 'projects', '-Users-alice-projects-repo--v2---x-'),
    );

    expect(getProjectPath('/Users/alice/projects/repo+test#1')).toBe(
      join('/test/home/.claude', 'projects', '-Users-alice-projects-repo-test-1'),
    );

    expect(getProjectPath('/Users/alice/~ scratch/repo')).toBe(
      join('/test/home/.claude', 'projects', '-Users-alice---scratch-repo'),
    );
  });

  it('keeps Claude project ids length-safe for deep absolute workspace roots', () => {
    process.env.CLAUDE_CONFIG_DIR = '/test/home/.claude';
    const workingDir = join(
      '/Users',
      'alice',
      ...Array.from({ length: 12 }, (_, index) => `very-long-segment-${String(index).padStart(2, '0')}`),
      'repo-with-an-exceptionally-long-name-for-claude-project-id-derivation',
    );

    const result = getProjectPath(workingDir);
    const projectId = result.slice(join('/test/home/.claude', 'projects').length + 1);
    const rawProjectId = resolve(workingDir).replace(/[^a-zA-Z0-9-]/g, '-');

    expect(projectId).not.toBe(rawProjectId);
    expect(projectId.length).toBeLessThan(120);
  });

  it('normalizes workingDirectory via realpath when available (macOS /tmp → /private/tmp)', () => {
    if (process.platform === 'win32') return;
    process.env.CLAUDE_CONFIG_DIR = '/test/home/.claude';

    const root = mkdtempSync('/tmp/happier-claude-project-id-test-');
    const realDir = join(root, 'real');
    const linkDir = join(root, 'link');
    mkdirSync(realDir, { recursive: true });
    symlinkSync(realDir, linkDir, 'dir');

    try {
      const expectedPhysical = realpathSync(linkDir);
      const expectedProjectId = expectedPhysical.replace(/[^a-zA-Z0-9-]/g, '-');
      const result = getProjectPath(linkDir);
      expect(result).toBe(join('/test/home/.claude', 'projects', expectedProjectId));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('should handle relative paths by resolving them first', () => {
    process.env.CLAUDE_CONFIG_DIR = '/test/home/.claude';
    const workingDir = './my-project';
    const result = getProjectPath(workingDir);
    expect(result).toContain(join('/test/home/.claude', 'projects'));
    expect(result).toContain('my-project');
  });

  it('should handle empty directory path', () => {
    process.env.CLAUDE_CONFIG_DIR = '/test/home/.claude';
    const workingDir = '';
    const result = getProjectPath(workingDir);
    expect(result).toContain(join('/test/home/.claude', 'projects'));
  });

  describe('CLAUDE_CONFIG_DIR support', () => {
    it('should prefer explicit claudeConfigDir argument over process.env.CLAUDE_CONFIG_DIR', () => {
      process.env.CLAUDE_CONFIG_DIR = '/env/claude/config';
      const workingDir = '/Users/steve/projects/my-app';
      const result = getProjectPath(workingDir, '/override/claude/config');
      expect(result).toBe(join('/override/claude/config', 'projects', '-Users-steve-projects-my-app'));
    });

    it('should use default .claude directory when CLAUDE_CONFIG_DIR is not set', () => {
      const workingDir = '/Users/steve/projects/my-app';
      const result = getProjectPath(workingDir);
      expect(result).toContain('projects');
      expect(result).toContain('-Users-steve-projects-my-app');
    });

    it('should use CLAUDE_CONFIG_DIR when set', () => {
      process.env.CLAUDE_CONFIG_DIR = '/custom/claude/config';
      const workingDir = '/Users/steve/projects/my-app';
      const result = getProjectPath(workingDir);
      expect(result).toBe(join('/custom/claude/config', 'projects', '-Users-steve-projects-my-app'));
    });

    it('should use HAPPIER_CLAUDE_CONFIG_DIR when CLAUDE_CONFIG_DIR is unset', () => {
      process.env.HAPPIER_CLAUDE_CONFIG_DIR = '/custom/happier-claude/config';
      const workingDir = '/Users/steve/projects/my-app';
      const result = getProjectPath(workingDir);
      expect(result).toBe(join('/custom/happier-claude/config', 'projects', '-Users-steve-projects-my-app'));
    });

    it('should expand ~/ CLAUDE_CONFIG_DIR using HOME', () => {
      const fakeHome = mkdtempSync(join(tmpdir(), 'happier-claude-config-home-'));
      process.env.HOME = fakeHome;
      process.env.CLAUDE_CONFIG_DIR = '~/team-claude';
      const workingDir = '/Users/steve/projects/my-app';
      const result = getProjectPath(workingDir);
      expect(result).toBe(join(fakeHome, 'team-claude', 'projects', '-Users-steve-projects-my-app'));
    });

    it('should handle relative CLAUDE_CONFIG_DIR path', () => {
      process.env.CLAUDE_CONFIG_DIR = './config/claude';
      const workingDir = '/Users/steve/projects/my-app';
      const result = getProjectPath(workingDir);
      expect(result).toBe(join('./config/claude', 'projects', '-Users-steve-projects-my-app'));
    });

    it('should fallback to default when CLAUDE_CONFIG_DIR is empty string', () => {
      process.env.CLAUDE_CONFIG_DIR = '';
      const workingDir = '/Users/steve/projects/my-app';
      const result = getProjectPath(workingDir);
      expect(result).toContain('projects');
      expect(result).toContain('-Users-steve-projects-my-app');
    });

    it('should handle CLAUDE_CONFIG_DIR with trailing slash', () => {
      process.env.CLAUDE_CONFIG_DIR = '/custom/claude/config/';
      const workingDir = '/Users/steve/projects/my-app';
      const result = getProjectPath(workingDir);
      expect(result).toBe(join('/custom/claude/config/', 'projects', '-Users-steve-projects-my-app'));
    });

    it('should trim whitespace in CLAUDE_CONFIG_DIR', () => {
      process.env.CLAUDE_CONFIG_DIR = '  /custom/claude/config  ';
      const workingDir = '/Users/steve/projects/my-app';
      const result = getProjectPath(workingDir);
      expect(result).toBe(join('/custom/claude/config', 'projects', '-Users-steve-projects-my-app'));
    });
  });
});
