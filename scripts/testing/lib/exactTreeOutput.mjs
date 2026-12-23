import { mkdtempSync, openSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// One open descriptor per service, including RED, GREEN and baseline. The
// historical scratch reclaimer recognizes happier-* and skips open files.
let fd;
let failure;
const tails = new Map();
const markers = ['[exact-tree] ', '[preferred-execution] ', 'ssh: '];

export function exactOutputError() {
  return failure ? { code: 'exact-tree-output-unavailable', cause: failure } : undefined;
}

export function outputDiagnostic() {
  const error = exactOutputError();
  return error ? ` outputError=${error.code} cause=${error.cause}` : '';
}

export function recordExactOutput({ stream, data }) {
  if (!failure) {
    try {
      if (fd === undefined) {
        const path = join(mkdtempSync(join(tmpdir(), 'happier-exact-tree-')), 'payload.log');
        fd = openSync(path, 'wx', 0o600);
        console.log(`[exact-tree] unitLog=${path}`);
      }
      writeFileSync(fd, data);
    } catch (error) {
      // Continue draining and acknowledging frames even when scratch is full.
      failure = error.code ?? error.name;
      console.error(`[exact-tree]${outputDiagnostic()}`);
    }
  }
  // Keep the original bytes above, including unterminated and binary output.
  // Only retain a partial line when it can still be a runner diagnostic.
  const lines = ((tails.get(stream) ?? '') + data.toString('latin1')).split('\n');
  const last = lines.pop();
  tails.set(stream, markers.some(m => last.startsWith(m) || m.startsWith(last)) ? last : ' ');
  for (const line of lines) {
    if (markers.some(m => line.startsWith(m))) {
      process[stream].write(Buffer.from(line, 'latin1').toString() + outputDiagnostic() + '\n');
    }
  }
}

// The legacy SSH client replaces the controller with bash to shed its heap.
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  for await (const data of process.stdin) recordExactOutput({ stream: 'stdout', data });
}
