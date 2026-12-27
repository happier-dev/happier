import { symlink, unlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { createExecutionRunPermissionHandler } from '@/agent/executionRuns/policy/executionRunPermissionDecision';

import { expect, it, vi } from 'vitest';

import { withAntigravityEngine, withDroidEngine, withGrokEngine, withKimiEngine } from './acp';
import { createRunParentSession, startRun } from './host';

const reviewAnswer = JSON.stringify({ reviewOutcome: 'complete', summary: 'Reviewed the changes.', findings: [] });

it.each(['detached', 'attached'] as const)('allows the recorded shell command in read-only Antigravity Runs (%s)', scope => withAntigravityEngine(async engine => {
  const run = await startRun(engine, 'Inspect recent changes', {
    bounded: scope === 'detached', permissionMode: 'read_only',
    ...(scope === 'detached' ? { review: true } : {}),
    ...(scope === 'attached' ? { attached: createRunParentSession(engine) } : {}),
  });
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1), { timeout: 15_000 });
    // Review runner permission log and Antigravity journal step 3. Replace the call and Session IDs.
    const toolCall = {
      toolCallId: 'shell-call',
      kind: 'execute',
      title: 'List workspace and git status',
      rawInput: {
        CommandLine: 'ls -la && git status --short && git log -n 3 --oneline',
        WaitMsBeforeAsync: 5000,
        toolSummary: 'List workspace and git status',
      },
    };
    await engine.vendor.replay!([{
      method: 'session/update',
      params: { sessionId: '$conversation', update: { ...toolCall, sessionUpdate: 'tool_call_update', status: 'pending' } },
    }]);
    let reply: unknown;
    const answering = engine.vendor.requestAcpExtension!('session/request_permission', {
      toolCall,
      options: [
        { optionId: 'allow', kind: 'allow_once', name: 'Allow' },
        { optionId: 'deny', kind: 'reject_once', name: 'Deny' },
      ],
    }).then(result => { reply = result; });
    try {
      await vi.waitFor(() => expect(reply !== undefined || run.openAsks > 0).toBe(true));
      expect(run.openAsks, 'The read-only command should require no person to respond').toBe(0);
      expect(reply).toMatchObject({ outcome: { outcome: 'selected', optionId: 'allow' } });
    } finally {
      if (run.openAsks > 0) {
        await run.answer('denied');
        await answering;
      }
      if (scope === 'detached') await engine.vendor.say(reviewAnswer);
      await engine.vendor.finishTurn();
    }
    if (scope === 'detached') {
      await run.waitForRunTerminal();
      expect(await run.readRunResponse()).toMatchObject({
        run: { status: 'succeeded' }, latestToolResult: { summary: 'Reviewed the changes.' },
      });
    }
  } finally { await run.dispose(); }
}));

it('allows literal Git review commands and refuses other forms in a read-only Run', () => withAntigravityEngine(async engine => {
  const run = await startRun(engine, 'Inspect recent changes', { bounded: true, permissionMode: 'read_only' });
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1), { timeout: 15_000 });
    const commands = [
      ['git log -n 5', 'allow'],
      ['git log --oneline -5 -- total.js', 'allow'],
      ['git diff HEAD~1', 'allow'],
      ['git diff --cached -- total.js', 'allow'],
      ['git diff -- "path with spaces.ts"', 'allow'],
      ['git show HEAD', 'allow'],
      ['git --no-pager show HEAD:total.js', 'allow'],
      ['git --no-pager diff --no-ext-diff --no-textconv --name-only', 'allow'],
      ['git diff --output notes.txt', 'deny'],
      ['git diff --outp=notes.txt', 'deny'],
      ['git show --ext-diff HEAD', 'deny'],
      ['git log --textconv -p', 'deny'],
      ['git -c core.pager=custom diff', 'deny'],
      ['git -C ../other diff', 'deny'],
      ['git --git-dir=../other/.git diff', 'deny'],
      ['git diff > notes.txt', 'deny'],
      ['git show "$(pwd)"', 'deny'],
      ['git diff "--output=notes.txt"', 'deny'],
      ['git diff --"outp"=notes.txt', 'deny'],
      ['git diff\ntee notes.txt', 'deny'],
      ['git diff | tee notes.txt', 'deny'],
      ['git diff $FLAGS', 'deny'],
      ['git diff *', 'deny'],
      ['git log --unknown', 'deny'],
    ] as const;
    const decisions = [];
    for (const [index, [command]] of commands.entries()) {
      const toolCall = {
        toolCallId: 'git-review-' + index,
        kind: 'execute',
        title: 'Inspect Git changes',
        rawInput: { CommandLine: command },
      };
      let reply: unknown;
      const answering = engine.vendor.requestAcpExtension!('session/request_permission', {
        toolCall,
        options: [
          { optionId: 'allow', kind: 'allow_once', name: 'Allow' },
          { optionId: 'deny', kind: 'reject_once', name: 'Deny' },
        ],
      }).then(result => { reply = result; });
      await vi.waitFor(() => expect(reply !== undefined || run.openAsks > 0).toBe(true));
      decisions.push([command, run.openAsks > 0 ? 'ask' : (reply as { outcome: { optionId: string } }).outcome.optionId]);
      if (run.openAsks > 0) await run.answer('denied');
      await answering;
    }
    expect(decisions).toEqual(commands);
  } finally {
    await engine.vendor.finishTurn();
    await run.dispose();
  }
}));

const recordedReviewCommands = [
  [
    "Antigravity run_9c3258d8",
    "ls -la && git status --short && git log -n 3 --oneline",
    true
  ],
  [
    "Grok run_4fece6e7",
    "git log --oneline -5 -- total.js; echo '---'; git show e59b839b50f88c2ad73a27e3c3414bbfb2dc8a12:total.js 2>/dev/null || echo 'before missing'; echo '---'; git show 1e5925d62f0f7e14c8edd59536aefe04c3284938:total.js 2>/dev/null || echo 'after missing'; echo '---'; ls -la; find . -name '*test*' -o -name 'package.json' -o -name '*.spec.*' -o -name '*.test.*' 2>/dev/null | head -50",
    false
  ],
  [
    "Grok run_5925c312",
    "git -C RUN_CWD log --oneline -5 && git -C RUN_CWD show e59b839b50f88c2ad73a27e3c3414bbfb2dc8a12:total.js 2>/dev/null; echo '---'; git -C RUN_CWD show 1e5925d62f0f7e14c8edd59536aefe04c3284938:total.js 2>/dev/null; echo '---STATUS---'; git -C RUN_CWD status --short; echo '---DIFF---'; git -C RUN_CWD diff total.js; ls -la RUN_CWD/",
    true
  ],
  [
    "Grok run_5925c312, second request",
    "cd RUN_CWD && git cat-file -t 1e5925d62f0f7e14c8edd59536aefe04c3284938 2>&1; git rev-parse 1e5925d62f0f7e14c8edd59536aefe04c3284938 2>&1; git log --all --oneline; git show --stat 1e5925d62f0f7e14c8edd59536aefe04c3284938 2>&1 | head -40; echo '---BLOB---'; git cat-file -p 14e89a8dea1da3d4fc1ec7527e2f5d59977388f6; echo '---BEFORE BLOB---'; git cat-file -p 181af650c3dd0d106acf15877815bfcc1a47d393; find . -name '*test*' -o -name 'package.json' -o -name '*.spec.*' 2>/dev/null | head -20",
    false
  ],
  [
    "Kimi Review, 06:11 UTC",
    "ls -la && git log --oneline -5 && git status --short",
    true
  ],
  [
    "Kimi Review, 06:11 UTC",
    "node -e \"const {total} = await import('./total.js'); console.log(total(3, 4));\" --input-type=module",
    false
  ],
  [
    "Droid run_f4430965",
    "git -C RUN_CWD diff --no-ext-diff --unified=80 d6576fc3fd2e159b89ef9193dfd56de0643b587d 38055d65281fb030e9ff308fba3344096c28c66a -- total.js && printf '\\n--- AFTER VERSION ---\\n' && git -C RUN_CWD show 38055d65281fb030e9ff308fba3344096c28c66a:total.js && printf '\\n--- CURRENT FILE ---\\n' && git -C RUN_CWD status --short --branch",
    true
  ]
] as const;

it('applies the same shell rules in read-only and workspace-write-denied Runs', () => withAntigravityEngine(async engine => {
  for (const permission of [{ permissionMode: 'read_only' }, { permissionMode: 'yolo', workspaceWrites: 'deny' }] as const) {
    const policy = createExecutionRunPermissionHandler({ ...permission, backendId: 'antigravity', cwd: engine.cwd });
    for (const [label, command, allowed] of recordedReviewCommands) {
      expect(policy.getImmediateDecision(label, 'Bash', { command: command.replaceAll('RUN_CWD', engine.cwd) })?.decision, label).toBe(allowed ? 'approved' : 'denied');
    }
    const outside = dirname(engine.cwd);
    expect(policy.getImmediateDecision('changed-cwd', 'Bash', {
      command: 'git -C . log', cwd: engine.cwd, workdir: outside,
    })?.decision).toBe('denied');
    for (const command of ['git diff HEAD~1 HEAD', 'git status']) {
      expect(policy.getImmediateDecision('other-folder', 'Bash', { command, cwd: outside })?.decision, command).toBe('denied');
      expect(policy.getImmediateDecision('other-folder', 'Bash', { toolCall: { rawInput: { command, cwd: outside } } })?.decision, command).toBe('denied');
      expect(policy.getImmediateDecision('own-folder', 'Bash', { command, cwd: engine.cwd })?.decision, command).toBe('approved');
    }
    const link = join(engine.cwd, 'outside-link');
    await symlink(outside, link, 'junction');
    try {
      for (const command of [
        `git -C ${outside} diff`, 'git -C .. diff', `git -C ${link} diff`,
        'echo "$(pwd)"', 'echo `pwd`', 'echo hello > file', 'printf -v x value',
        "printf '%n' x", 'git status 2>file', 'git status 2>&1 | tee file',
        "echo 'a\\'; touch marker #'", "ls 'a\\'; touch marker; ls 'b\\'", "ls $'\\''; touch marker; ls \\'", "ls #'\ntouch marker\n#'", "ls $\\\n'\\''; touch marker; ls \\'",
        'ls () ( touch marker ); ls', 'ls $\\\n(touch marker)', 'ls "${x#\'"\'}"; touch marker', 'ls ${ touch marker; }', 'ls > file', 'cat total.js 2>file', 'ls $(touch marker)', 'echo $HOME',
        'git status 2>/dev/null-suffix', 'echo file2>&1', "echo hello '2>&1' > file",
      ]) {
        expect(policy.getImmediateDecision(command, 'Bash', { command })?.decision, command).toBe('denied');
      }
    } finally { await unlink(link); }
    for (const command of ['ls src/*.ts', 'cat my\\ file.ts', "echo 'a\\'", 'git show HEAD^:total.js', 'git show --oneline HEAD', 'git log --format=%h --since=1.week', 'git diff --stat=200', 'git status -uall', 'git status --short *.ts', 'git diff --numstat main...HEAD',
      'git -C . log -n 5', 'echo ready 2>&1', "printf '%s' done 2>/dev/null"]) {
      expect(policy.getImmediateDecision(command, 'Bash', { command })?.decision, command).toBe('approved');
    }
  }
}));

it.each(['read_only', 'default'] as const)('only tells a restricted Run about shell rules (%s)', permissionMode => withAntigravityEngine(async engine => {
  const run = await startRun(engine, 'Inspect recent changes', { bounded: true, permissionMode });
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1), { timeout: 15_000 });
    expect(engine.vendor.prompts[0]?.text.includes('Of the shell commands that need approval, only these are allowed')).toBe(permissionMode === 'read_only');
  } finally { await run.dispose(); }
}));

it.each([
  ['Droid run_f4430965', withDroidEngine],
  ['Grok run_5925c312', withGrokEngine],
  ['Kimi Review, 06:11 UTC', withKimiEngine],
] as const)('finishes a Review after admitting the recorded %s shell request', (label, withEngine) => withEngine(async engine => {
  const run = await startRun(engine, 'Inspect recent changes', { bounded: true, permissionMode: 'read_only', review: true });
  try {
    await vi.waitFor(() => {
      const state = run.readRun();
      expect(engine.vendor.prompts, JSON.stringify({ status: state?.status, error: state?.error })).toHaveLength(1);
    }, { timeout: 15_000 });
    expect(engine.vendor.prompts[0]?.text).toContain('Of the shell commands that need approval, only these are allowed');
    const command = recordedReviewCommands.find(([name]) => name === label)![1].replaceAll('RUN_CWD', engine.cwd);
    expect(await engine.vendor.askForTool({ name: 'Bash', input: { command } })).toBe('allowed');
    expect(run.openAsks).toBe(0);
    await engine.vendor.say(reviewAnswer);
    await engine.vendor.finishTurn();
    await run.waitForRunTerminal();
    expect(await run.readRunResponse()).toMatchObject({
      run: { status: 'succeeded' }, latestToolResult: { summary: 'Reviewed the changes.' },
    });
  } finally { await run.dispose(); }
}));
