import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

import { commandWords, gitCommand, shellCommands, shellScopeState } from './shellCommands.mjs';

export function evaluateRefWriteGuard(commands) {
  const head = (ref) => ref === 'HEAD' || ref?.startsWith('refs/heads/');
  const stateFor = shellScopeState(() => ({ previous: [] }));
  for (const { args: words, redirects, scope, precedingOperator } of commands) {
    const state = stateFor(scope);
    const previous = state.previous;
    state.previous = commandWords(words);
    const git = gitCommand(words);
    if (!git || !['update-ref', 'symbolic-ref'].includes(git.action)) continue;
    const { action, operands: args } = git;
    const positional = [];
    let stdin = false;
    let deletion = false;
    for (let i = 0; i < args.length; i++) {
      if (args[i] === '-m') { i++; continue; }
      if (args[i] === '--stdin') stdin = true;
      else if (args[i] === '-d' || args[i] === '--delete') deletion = true;
      else if (!args[i].startsWith('-')) positional.push(args[i]);
    }
    let blocked;
    if (action === 'symbolic-ref') {
      blocked = positional[0] === 'HEAD' && (deletion || positional.length > 1);
    } else if (stdin) {
      // Streamed head writes bypass positional CAS enforcement. Literal tag/other
      // streams remain usable; opaque stdin is refused because its target is unknown.
      const input = redirects.find(({ operator }) => ['<', '<<', '<<-', '<<<', '<&'].includes(operator));
      const stream = input
        ? input.body ?? (input.operator === '<<<' ? input.target : '')
        : (['|', '|&'].includes(precedingOperator) && ['printf', 'echo'].includes(previous[0]) ? previous.slice(1).join(' ') : '');
      const targets = [...stream.matchAll(/(?:^|\\[n0]|[\s\0'"])(?:update|create|delete|verify|symref-(?:update|create|delete|verify))\s+(?:"([^"]+)"|([^\s\\'"]+))/g)]
        .map((match) => match[1] ?? match[2]);
      blocked = targets.length === 0 || targets.some(head);
    } else {
      blocked = head(positional[0]) && positional.length < (deletion ? 2 : 3);
    }
    if (blocked) {
      return `git ${action} (HEAD/branch writes require an old value; streamed head writes are forbidden)`;
    }
  }
  return '';
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.stdout.write(evaluateRefWriteGuard(shellCommands(readFileSync(0, 'utf8'))));
}
