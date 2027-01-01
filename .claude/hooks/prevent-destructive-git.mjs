import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { destructiveGitCommand, shellCommands } from './shellCommands.mjs';
import { evaluateDependencyPatchGuard } from './dependencyPatchGuard.mjs';
import { evaluateRefWriteGuard } from './refWriteGuard.mjs';
import { evaluateAddFileOverwrite, evaluateStaleWriteGuard } from './staleWriteGuard.mjs';
import { evaluateSearchCommandGuard } from './searchCommandGuard.mjs';
import { evaluateWaitCommandGuard } from './waitCommandGuard.mjs';

// Preserve Bash command substitution: only string fields are used, and trailing
// newlines and NUL bytes do not survive the original shell envelope adapter.
const field = (value) => typeof value === 'string' ? value.replaceAll('\0', '').replace(/\n+$/, '') : '';

export function evaluateGitGuard(event) {
  const tool = field(event.tool_name) || field(event.tool);
  const command = field(event.tool_input?.command) || field(event.args?.command);
  const commands = tool === 'Bash' && command ? shellCommands(command) : [];
  const dependencyRefusal = evaluateDependencyPatchGuard(event, commands);
  // PreToolUse hooks block only on exit 2 with the reason on stderr.
  if (dependencyRefusal) return { status: 2, stdout: '', stderr: dependencyRefusal };
  const overwriteRefusal = tool === 'apply_patch' ? evaluateAddFileOverwrite(event) : '';
  if (overwriteRefusal) return { status: 2, stdout: '', stderr: overwriteRefusal };
  const waitRefusal = evaluateWaitCommandGuard(event, command, commands);
  if (waitRefusal) return { status: 2, stdout: '', stderr: waitRefusal };
  if (!commands.length || (process.env.ALLOW_DESTRUCTIVE_GIT && process.env.ALLOW_DESTRUCTIVE_GIT !== '0')) {
    return { status: 0, stdout: '', stderr: '' };
  }

  const matched = destructiveGitCommand(commands)
    || evaluateRefWriteGuard(commands)
    || evaluateStaleWriteGuard(commands)
    || evaluateSearchCommandGuard(commands);
  if (!matched) return { status: 0, stdout: '', stderr: '' };

  return { status: 2, stdout: '', stderr: `
BLOCKED: destructive git command detected

Command:
  ${command}

Matched:
  ${matched}

Repo policy: do not discard, revert, or clean unrelated/uncommitted work unless the user explicitly asked for that exact destructive action.

Stale-write policy: never restore older bytes over shared source; test an older commit with
  apps/stack/bin/hstack-exec --base=<commit> -- <test>
The shared index is not source authority.

Search policy: controller-wide searches are blocked to protect the shared checkout. Use:
  ./apps/stack/bin/hstack-exec -- rg <pattern> <narrow path>

If this destructive operation is truly required, ask for explicit approval first. After approval, the user must start the agent with ALLOW_DESTRUCTIVE_GIT=1 set in its environment (an export inside the agent's own shell does not reach this hook).

Prefer inspection commands when possible:
  git status --porcelain
  git diff

` };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const event = JSON.parse(readFileSync(0, 'utf8').replaceAll('\0', '') || '{}');
  const result = evaluateGitGuard(event);
  process.stdout.write(result.stdout);
  process.stderr.write(result.stderr);
  process.exitCode = result.status;
}
