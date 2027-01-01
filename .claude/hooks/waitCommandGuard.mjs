import { commandWords } from './shellCommands.mjs';

const looking = new Set([
  'sleep', 'cat', 'tail', 'head', 'grep', 'egrep', 'rg', 'sed', 'awk', 'cut', 'tr', 'sort', 'uniq', 'wc', 'ls',
  'date', 'ps', 'pgrep', 'echo', 'printf', 'cd', 'test', '[', 'true', 'stat', 'jq', 'free', 'df', 'seq', 'export',
]);
const lookingGit = new Set(['log', 'status', 'show', 'diff', 'rev-parse', 'rev-list']);
const unitSeconds = { '': 1, s: 1, m: 60, h: 3600 };

// A pause of a second or two before reading is not a wait worth a second turn.
const SHORT_PAUSE_SECONDS = 3;

const sleepSeconds = (words) => words.slice(1).reduce((sum, word) => {
  const match = /^(\d+(?:\.\d+)?)([smh]?)$/.exec(word);
  return match ? sum + Number(match[1]) * unitSeconds[match[2]] : sum;
}, 0);

const onlyLooks = (words) => {
  const [executable, ...args] = words;
  if (executable === undefined) return true;
  if (executable === 'git') return lookingGit.has(args[0]);
  if (executable === 'sed' && args.some((arg) => /^-[a-zA-Z]*i/.test(arg))) return false;
  return looking.has(executable);
};

/** Each such command rereads the whole conversation only to look again; one background command wakes the agent once. */
export function evaluateWaitCommandGuard(event, command, commands) {
  if (event.tool_input?.run_in_background === true) return '';
  // A note written in the same command would have to be written out again.
  if (command.includes('<<')) return '';
  const words = commands.map(({ args }) => commandWords(args));
  const seconds = words.reduce((sum, item) => item[0] === 'sleep' ? sum + sleepSeconds(item) : sum, 0);
  if (seconds < SHORT_PAUSE_SECONDS || !words.every(onlyLooks)) return '';
  // A loop that checks a condition is one wait. A loop that only sleeps is a sleep.
  const loops = command.match(/\b(?:while|until|for)\b[\s\S]*?\bdone\b/g) ?? [];
  if (loops.some((loop) => /\bsleep\b/.test(loop) && !/\bdo\s+sleep\s+\S+\s*;?\s*done\b/.test(loop))) return '';
  if (loops.some((loop) => /^(?:while|until)\b/.test(loop) && !/^while\s+(?:true|:)\s*;/.test(loop))) return '';
  return `BLOCKED: this command only waits and looks again. Every look rereads the whole conversation.

Wait once instead:
  - the command you wait for: start it with run_in_background; you are woken when it ends;
  - a file or state: one command with run_in_background, for example
      until grep -q '^EXIT' run.log; do sleep 5; done; tail -5 run.log
  - Codex runs: one wait-runs.py with all run ids, with run_in_background.
Go on with other work, or end your turn. Don't look in between.
`;
}
