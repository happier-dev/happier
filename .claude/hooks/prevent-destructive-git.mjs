import { readFileSync } from 'node:fs';
import { destructiveGitCommand, shellCommands } from './shellCommands.mjs';

const event = JSON.parse(readFileSync(0, 'utf8') || '{}');
const tool = event.tool_name ?? event.tool;
const command = event.tool_input?.command ?? event.args?.command;
const override = process.env.ALLOW_DESTRUCTIVE_GIT;

if (tool === 'Bash' && typeof command === 'string' && (!override || override === '0')) {
  const matched = destructiveGitCommand(shellCommands(command));
  if (matched) {
    process.stderr.write(`BLOCKED: destructive git command detected

Command:
  ${command}

Matched:
  ${matched}

Repo policy: do not discard, revert, or clean unrelated/uncommitted work unless the user explicitly asked for that exact destructive action.

After approval, the user must start the agent with ALLOW_DESTRUCTIVE_GIT=1 in its environment.

Prefer inspection commands when possible:
  git status --porcelain
  git diff
`);
    process.exitCode = 2;
  }
}
