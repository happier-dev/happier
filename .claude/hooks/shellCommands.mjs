import { basename } from 'node:path';

const redirectPattern = /^(?:&>>|&>|<<<|<<-|<<|>>|<>|>\||>&|<&|>|<)/;
const outputRedirects = new Set(['>', '>>', '>|', '&>', '&>>']);
const heredocOperators = new Set(['<<', '<<-']);
const assignments = /^[A-Za-z_]\w*=/;
const gitValueOptions = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--config-env', '--super-prefix', '--attr-source']);

// This is a lexical inspection of literal Bash commands. Input is never evaluated.
export function shellCommands(source) {
  const commands = [];
  let index = 0;

  function readExpression(scope, closing) {
    while (index < source.length && !source.startsWith(closing, index)) {
      if (source[index] === '(') {
        index++;
        readExpression(scope, ')');
      } else if (/[\s;&|()<>]/.test(source[index])) {
        index++;
      } else {
        readWord(scope, false, closing[0]);
        // A single closing character can be data when a pair is required.
        if (source[index] === closing[0] && !source.startsWith(closing, index)) index++;
      }
    }
    if (source.startsWith(closing, index)) index += closing.length;
  }

  function readWord(scope, delimiter = false, terminator = '') {
    let value = '';
    let quote = '';
    let quoted = false;
    while (index < source.length) {
      const char = source[index];
      if (!quote && (char === terminator || /[\s;&|()<>]/.test(char))) break;
      if (char === quote) {
        quote = '';
        index++;
      } else if (!quote && (char === "'" || char === '"')) {
        quote = char;
        quoted = true;
        index++;
      } else if (char === '\\' && quote !== "'" &&
          (!quote || /[$`"\\\n]/.test(source[index + 1] ?? ''))) {
        const escaped = source[++index];
        if (escaped === undefined) break;
        if (escaped !== '\n') {
          quoted = true;
          value += escaped;
        }
        index++;
      } else if (!delimiter && quote !== "'" && source.startsWith('$((', index)) {
        const start = index;
        index += 3;
        readExpression(scope, '))');
        value += source.slice(start, index);
      } else if (!delimiter && quote !== "'" && source.startsWith('$(', index)) {
        const start = index;
        index += 2;
        readList(')', scope);
        value += source.slice(start, index);
      } else if (!delimiter && quote !== "'" && char === '`') {
        const start = index++;
        readList('`', scope);
        value += source.slice(start, index);
      } else {
        value += char;
        index++;
      }
    }
    return { value, quoted };
  }

  function readHeredocs(pending, scope) {
    for (const redirect of pending.splice(0)) {
      const lines = [];
      while (index < source.length) {
        const newline = source.indexOf('\n', index);
        const end = newline < 0 ? source.length : newline;
        const line = source.slice(index, end);
        const content = redirect.operator === '<<-' ? line.replace(/^\t+/, '') : line;
        if (content === redirect.target) {
          index = newline < 0 ? end : end + 1;
          break;
        }
        lines.push(content);
        if (!redirect.quoted) {
          // Unquoted heredocs expand substitutions, even inside apparent quotes.
          while (index < end) {
            if (source[index] === '\\') index += 2;
            else if (source.startsWith('$((', index)) {
              index += 3;
              readExpression(scope, '))');
            } else if (source.startsWith('$(', index)) {
              index += 2;
              readList(')', scope);
            } else if (source[index] === '`') {
              index++;
              readList('`', scope);
            } else index++;
          }
        }
        if (index <= end) index = newline < 0 ? end : end + 1;
      }
      redirect.body = lines.join('\n');
    }
  }

  function readList(terminator, parent = null) {
    const scope = { parent };
    const pending = [];
    let words = [];
    let redirects = [];
    let precedingOperator = '';
    const flush = (operator) => {
      if (words.length || redirects.length) {
        let start = 0;
        while (!words[start]?.quoted && ['if', 'then', 'elif', 'else', 'while', 'until', 'do', '{', '!', 'time'].includes(words[start]?.value)) start++;
        const args = words.slice(start).map(({ value }) => value);
        if (!['for', 'select', 'function', 'case', 'esac', 'fi', 'done', '}'].includes(args[0])) {
          commands.push({ args, redirects, scope, precedingOperator });
        }
      }
      words = [];
      redirects = [];
      precedingOperator = operator;
    };

    while (index < source.length) {
      const char = source[index];
      if (char === terminator) {
        flush(char);
        index++;
        return;
      }
      if (source.startsWith('\\\n', index)) {
        index += 2;
        continue;
      }
      if (char === '#') {
        const newline = source.indexOf('\n', index);
        index = newline < 0 ? source.length : newline;
        continue;
      }
      if (char === '\n') {
        flush(char);
        index++;
        readHeredocs(pending, scope);
      } else if (/\s/.test(char)) {
        index++;
      } else if (words.length === 0 && /^\[\[(?=\s)/.test(source.slice(index))) {
        index += 2;
        readExpression(scope, ']]');
      } else if (source.startsWith('((', index)) {
        index += 2;
        readExpression(scope, '))');
      } else if (char === '(' && /^[A-Za-z_]\w*\+?=$/.test(words.at(-1)?.value ?? '') &&
          !words.at(-1).quoted && !/\s/.test(source[index - 1])) {
        index++;
        readExpression(scope, ')');
      } else if (char === '(' || /^\d*[<>]\(/.test(source.slice(index))) {
        const processSubstitution = char !== '(';
        if (!processSubstitution) flush(char);
        index = source.indexOf('(', index) + 1;
        readList(')', scope);
        if (processSubstitution) words.push({ value: '\0', quoted: false });
      } else {
        const tail = source.slice(index);
        const fd = /^\d+(?=[<>])/.exec(tail)?.[0] ?? '';
        const operator = redirectPattern.exec(tail.slice(fd.length))?.[0];
        if (operator) {
          index += fd.length + operator.length;
          while (source[index] === ' ' || source[index] === '\t') index++;
          const heredoc = heredocOperators.has(operator);
          const { value: target, quoted } = readWord(scope, heredoc, terminator);
          const redirect = { operator, target, quoted, writesFile: outputRedirects.has(operator) };
          redirects.push(redirect);
          if (heredoc) pending.push(redirect);
        } else if (/[;&|)]/.test(char)) {
          const separator = /^(?:&&|\|\||\|&|;;|;&|;;&|[;&|)])/.exec(tail)[0];
          flush(separator);
          index += separator.length;
        } else {
          words.push(readWord(scope, false, terminator));
        }
      }
    }
    flush('');
  }

  readList('');
  return commands;
}

// Scope-local state lets directory changes or pipeline provenance inside a
// substitution stay inside it, while inheriting the surrounding directory.
export function shellScopeState(create) {
  const states = new Map();
  function get(scope) {
    if (!states.has(scope)) states.set(scope, create(scope.parent ? get(scope.parent) : undefined));
    return states.get(scope);
  }
  return get;
}

export function commandWords(words) {
  let index = 0;
  while (assignments.test(words[index] ?? '')) index++;
  while (index < words.length) {
    const executable = basename(words[index]);
    if (executable === 'command') {
      index++;
      if (words[index] === '-p') index++;
      if (words[index] === '--') index++;
    } else if (executable === 'env') {
      index++;
      while (index < words.length) {
        const arg = words[index];
        if (arg === '--') { index++; break; }
        if (arg === '-u' || arg === '--unset' || arg === '-C' || arg === '--chdir') index += 2;
        else if (assignments.test(arg) || ['-', '-i', '--ignore-environment'].includes(arg) ||
            /^(?:--unset|--chdir)=/.test(arg)) index++;
        else break;
      }
    } else break;
  }
  return words.slice(index);
}

export function gitCommand(words) {
  const [executable = '', ...args] = commandWords(words);
  if (basename(executable) !== 'git') return undefined;
  const directories = [];
  let index = 0;
  while (args[index]?.startsWith('-')) {
    const option = args[index++];
    if (option === '--') break;
    if (['--help', '-h', '--version', '-v', '--exec-path'].includes(option)) return undefined;
    if (gitValueOptions.has(option)) {
      if (option === '-C' && args[index] !== undefined) directories.push(args[index]);
      index++;
    }
  }
  return { action: args[index], operands: args.slice(index + 1), directories };
}

export function destructiveGitCommand(commands) {
  const destructive = new Set(['reset', 'restore', 'clean', 'checkout', 'switch', 'stash']);
  for (const { args } of commands) {
    const git = gitCommand(args);
    if (!destructive.has(git?.action)) continue;
    if (git.action === 'stash' && ['list', 'show'].includes(git.operands[0])) continue;
    if (git.operands.length === 1 && git.operands[0] === '-h') continue;
    if (git.action === 'clean') {
      const separator = git.operands.indexOf('--');
      const options = separator < 0 ? git.operands : git.operands.slice(0, separator);
      if (options.some((option) => option === '--dry-run' || /^-[dfinqxX]*n[dfinqxX]*$/.test(option))) continue;
    }
    return 'git ' + git.action;
  }
  return '';
}
