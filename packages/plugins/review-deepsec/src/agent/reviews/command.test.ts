import { describe, expect, it } from 'vitest';

import { buildDeepSecCommand } from './command.js';

describe('buildDeepSecCommand', () => {
  it('honors the selected local harness', () => {
    expect(buildDeepSecCommand({ mode: 'staged', agentCli: 'claude' }))
      .toEqual(['process', '--project-id', 'happier-review', '--diff-staged', '--agent', 'claude']);
  });

  it('passes selected reasoning effort to investigation but not the regex scan', () => {
    expect(buildDeepSecCommand({ mode: 'staged', thinkingLevel: 'high' }))
      .toEqual(['process', '--project-id', 'happier-review', '--diff-staged', '--thinking-level', 'high']);
    expect(buildDeepSecCommand({ mode: 'repository_security_audit', thinkingLevel: 'high' })).toEqual(['scan', '--project-id', 'happier-review']);
  });

  it('passes parallel work to both process modes and leaves scan and the native default alone', () => {
    expect(buildDeepSecCommand({ mode: 'staged', concurrency: 3 }))
      .toEqual(expect.arrayContaining(['--concurrency', '3']));
    expect(buildDeepSecCommand({ mode: 'repository_security_audit_process', concurrency: 4 }))
      .toEqual(expect.arrayContaining(['--concurrency', '4']));
    expect(buildDeepSecCommand({ mode: 'repository_security_audit_process' })).not.toContain('--concurrency');
    expect(buildDeepSecCommand({ mode: 'repository_security_audit', concurrency: 4 })).not.toContain('--concurrency');
  });
  it('names the chosen OpenAI access program for the paid investigation only', () => {
    expect(buildDeepSecCommand({ mode: 'repository_security_audit_process', agentCli: 'codex', nativeLogin: true, accessProgram: 'daybreak_blue' }))
      .toEqual(expect.arrayContaining(['--cyber-access-program', 'daybreak_blue']));
    expect(buildDeepSecCommand({ mode: 'staged', agentCli: 'codex', nativeLogin: true })).not.toContain('--cyber-access-program');
    expect(buildDeepSecCommand({ mode: 'repository_security_audit', accessProgram: 'daybreak_blue' })).not.toContain('--cyber-access-program');
  });
  it('restricts repository investigation to a folder prefix boundary', () => {
    const args = buildDeepSecCommand({ mode: 'repository_security_audit_process', folder: './apps\\server/' });
    expect(args.slice(args.indexOf('--filter'), args.indexOf('--filter') + 2)).toEqual(['--filter', 'apps/server/']);
  });

  it('maps supported review actions to exact DeepSec args', () => {
    expect(buildDeepSecCommand({ mode: 'current_diff', filesFromPath: '/tmp/files.txt' })).toEqual([
      'process',
      '--project-id',
      'happier-review',
      '--files-from',
      '/tmp/files.txt',
      '--no-ignore',
    ]);
    expect(buildDeepSecCommand({ mode: 'staged' })).toEqual([
      'process',
      '--project-id',
      'happier-review',
      '--diff-staged',
    ]);
    expect(buildDeepSecCommand({ mode: 'working_tree' })).toEqual([
      'process',
      '--project-id',
      'happier-review',
      '--diff-working',
    ]);
    expect(buildDeepSecCommand({
      mode: 'selected_files',
      filesFromPath: '/tmp/files.txt',
    })).toEqual(['process', '--project-id', 'happier-review', '--files-from', '/tmp/files.txt', '--no-ignore']);
    expect(buildDeepSecCommand({ mode: 'repository_security_audit' })).toEqual(['scan', '--project-id', 'happier-review']);
    expect(buildDeepSecCommand({
      mode: 'repository_security_audit_process',
      rootPath: '/repo',
    })).toEqual(['process', '--project-id', 'happier-review', '--root', '/repo']);
  });
});
