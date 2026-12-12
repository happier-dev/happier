import { readFile } from 'node:fs/promises';
import { isAbsolute, relative, resolve, sep } from 'node:path';

// Workspace manifests use direct argv commands and sequential &&/; commands.
// This is intentionally not a general shell interpreter.
export function workspaceBuildSequence(script) {
  if (/[$`\\\r\n]/u.test(script)) return null;
  const commands = [[]];
  const operators = [];
  const sources = [];
  let commandStart = 0;
  const tokens = /"[^"\r\n]*"|'[^'\r\n]*'|&&|;|[^\s;&|<>`$"']+/gu;
  let end = 0;
  for (const match of script.matchAll(tokens)) {
    if (script.slice(end, match.index).trim()) return null;
    const token = match[0];
    end = match.index + token.length;
    if (token === '&&' || token === ';') {
      if (!commands.at(-1).length) return null;
      operators.push(match[0].trim());
      sources.push(script.slice(commandStart, match.index).trim());
      commandStart = end;
      commands.push([]);
    } else {
      commands.at(-1).push(token.startsWith('"') || token.startsWith("'") ? token.slice(1, -1) : token);
    }
  }
  if (script.slice(end).trim() || !commands.at(-1).length) return null;
  sources.push(script.slice(commandStart).trim());
  return { commands, operators, sources };
}

export function workspaceBuildCommands(script) {
  return workspaceBuildSequence(script)?.commands ?? null;
}

async function readShellCommandSource(commandArgs, { repoRoot, cwd }) {
  if (commandArgs.length === 3 && /^-[a-z]*c[a-z]*$/u.test(commandArgs[1])) {
    return commandArgs[2];
  }
  if (commandArgs.length >= 2 && !commandArgs[1].startsWith('-')) {
    const path = resolve(repoRoot, cwd, commandArgs[1]);
    const fromRoot = relative(repoRoot, path);
    if (fromRoot === '..' || fromRoot.startsWith(`..${sep}`) || isAbsolute(fromRoot)) return '';
    try { return await readFile(path, 'utf8'); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  return '';
}

// Inspect literal commands after opaque setup. Redirection and here-document
// contents are shell syntax, never compiler arguments or commands.
export async function readShellCommandLines(commandArgs, options) {
  const script = await readShellCommandSource(commandArgs, options);
  const commands = [];
  let hereDocument;
  for (const line of script.replace(/\\\r?\n/gu, '').split(/\r?\n/u)) {
    if (hereDocument) {
      if ((hereDocument.stripTabs ? line.replace(/^\t+/u, '') : line) === hereDocument.delimiter) hereDocument = undefined;
      continue;
    }
    const simple = !line.includes('#') && workspaceBuildCommands(line.trim());
    if (simple) {
      commands.push(...simple);
      continue;
    }
    const words = [];
    let redirected = false;
    for (const match of line.matchAll(/"([^"]*)"|'([^']*)'|<<-?|[<>;&|()\x60]|[^\s"'<>&;|()\x60]+/gu)) {
      const word = match[0];
      if (word.startsWith('#')) break;
      if (word.startsWith('<<')) {
        const delimiter = /^\s*(?:"([^"]+)"|'([^']+)'|([\w-]+))/u.exec(line.slice(match.index + word.length));
        if (delimiter) hereDocument = { delimiter: delimiter[1] ?? delimiter[2] ?? delimiter[3], stripTabs: word === '<<-' };
        break;
      }
      if (/^[;&|()\x60]/u.test(word)) break;
      // In `2>file`, the file descriptor is part of the redirection.
      if (/^[<>]/u.test(word) || (/^\d+$/u.test(word) && /^[<>]/u.test(line.slice(match.index + word.length)))) redirected = true;
      if (!redirected) words.push(match[1] ?? match[2] ?? word);
    }
    if (words.length) commands.push(words);
  }
  return commands;
}

// Read only the static prefix of an inline or repository-owned shell batch.
// Callers must stop at unknown commands before assigning placement demand.
export async function readShellCommandPrefix(commandArgs, options) {
  const script = await readShellCommandSource(commandArgs, options);
  const prefix = [];
  for (const line of script.split(/\r?\n/u)) {
    const source = line.trim();
    if (!source || source.startsWith('#') || /^set\s+-(?:[eu]+|[eu]*o\s+pipefail)\s*$/u.test(source)) continue;
    const commands = workspaceBuildCommands(source);
    if (!commands) break;
    prefix.push(...commands);
  }
  return prefix;
}
