import { randomUUID } from 'node:crypto';
import { chmod, mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

/** App Server boundary for an empty completion or one written native rollout. */
export async function installCodexNativeImportFixture(directory: string, sourcePath: string) {
  await mkdir(directory);
  const home = await realpath(directory);
  const imports = join(home, 'imports.jsonl');
  await writeFile(imports, '');
  const threadId = randomUUID();
  const source = `
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
const args = process.argv.slice(2);
if (args.includes('--version')) {
  process.stdout.write('codex-cli 0.177.1\\n');
} else if (args.includes('features')) {
  process.stdout.write('realtime_conversation experimental false\\n');
} else if (args.includes('app-server')) {
  const path = ${JSON.stringify(sourcePath)};
  const imports = ${JSON.stringify(imports)};
  const threadId = ${JSON.stringify(threadId)};
  const item = { itemType: 'SESSIONS', details: { sessions: [{ path, cwd: process.cwd() }] } };
  const send = value => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...value }) + '\\n');
  for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
    const { id, method, params } = JSON.parse(line);
    if (id === undefined) continue;
    if (method === 'initialize') {
      send({ id, result: { userAgent: 'codex-cli/0.177.1', codexHome: process.env.CODEX_HOME } });
    } else if (method === 'externalAgentConfig/detect' && params.migrationSource === 'claude-code') {
      send({ id, result: { items: [item] } });
    } else if (method === 'externalAgentConfig/import' && params.migrationSource === 'claude-code'
      && JSON.stringify(params.migrationItems) === JSON.stringify([item])) {
      appendFileSync(imports, JSON.stringify(path) + '\\n');
      const input = JSON.parse(readFileSync(path, 'utf8'));
      const successes = [];
      if (input.fixtureCodexImport) {
        const directory = join(process.env.CODEX_HOME, 'sessions', '2026', '12', '14');
        mkdirSync(directory, { recursive: true });
        writeFileSync(join(directory, 'rollout-2026-12-14T10-00-00-' + threadId + '.jsonl'), [
          { type: 'session_meta', timestamp: '2026-12-14T10:00:00Z',
            payload: { id: threadId, cwd: process.cwd(), timestamp: '2026-12-14T10:00:00Z' } },
          { type: 'response_item', timestamp: '2026-12-14T10:00:01Z',
            payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: input.message.content }] } },
        ].map(value => JSON.stringify(value) + '\\n').join(''));
        successes.push({ itemType: 'SESSIONS', source: path, target: threadId });
      }
      send({ id, result: { importId: threadId } });
      send({ method: 'externalAgentConfig/import/completed',
        params: { importId: threadId, itemTypeResults: [{ itemType: 'SESSIONS', successes, failures: [] }] },
      });
    } else {
      send({ id, error: { code: -32601, message: 'Unexpected vendor request' } });
    }
  }
} else {
  process.exitCode = 1;
}
`;
  const executable = join(home, process.platform === 'win32' ? 'codex.cmd' : 'codex');
  if (process.platform === 'win32') {
    const program = join(home, 'fixture-codex.mjs');
    await writeFile(program, source);
    await writeFile(executable, `@echo off\r\n"${process.execPath}" "${program}" %*\r\n`);
  } else {
    await writeFile(executable, `#!${process.execPath}\n${source}`);
    await chmod(executable, 0o755);
  }
  return { home, executable, threadId, async importCount() {
    return (await readFile(imports, 'utf8')).split('\n').filter(Boolean).length;
  } };
}
