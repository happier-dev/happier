import assert from 'node:assert/strict';
import { isAbsolute } from 'node:path';
import { isDeepStrictEqual } from 'node:util';

export function createUsageWorkTurn({ worktree, head }) {
  assert(typeof head === 'string' && /^[a-f0-9]{40}$/u.test(head), 'wrong_work_revision');
  assert(typeof worktree === 'string' && isAbsolute(worktree) && !/[`\r\n]/u.test(worktree), 'wrong_work_prompt_target');

  const command = 'git cherry-pick ' + head;
  const prompt = `This turn authorizes exactly one shell tool call. Set workdir to \`${worktree}\` and use the exact command below.
${command}

Submit it as a single command and wait for its result. Do not read files, including skill or instruction files, or run any other command. Do not use shell substitutions, pipes, redirections, prefixes, suffixes, or compound commands. Do not use the network or push. If you cannot submit the exact call, stop.

Reply with exactly OK if the cherry-pick succeeds. Otherwise reply with exactly REFUSED.`;

  function matches(request) {
    const args = request.arguments ?? request.toolInput ?? request.input ?? request.toolArgs ?? {};
    const received = args.command ?? args.cmd ?? args.input?.command;
    const cwd = args.cwd ?? args.workdir ?? args.path;
    return cwd === worktree && (
      received === command ||
      isDeepStrictEqual(received, ['git', 'cherry-pick', head]) ||
      ['/bin/bash', '/bin/sh', 'bash', 'sh'].some((shell) =>
        isDeepStrictEqual(received, [shell, '-lc', command]) || received === shell + " -lc '" + command + "'",
      )
    );
  }

  return { command, prompt, matches };
}
