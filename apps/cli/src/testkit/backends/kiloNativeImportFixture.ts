import { chmod, mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export async function installKiloNativeImportFixture(directory: string, sourcePath: string, sourceId: string) {
  await mkdir(directory);
  const root = await realpath(directory);
  const databasePath = join(root, 'migration-target.sqlite');
  const capture = await readFile(new URL(
    '../../../../../packages/plugins/kilo/src/agent/externalSessions/__fixtures__/kilo-sqlite-7.8.40-initial.sql',
    import.meta.url,
  ), 'utf8');
  const receiptPath = join(root, 'receipt.json');
  const stagePath = join(root, 'stages.log');
  const source = `
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { DatabaseSync } from 'node:sqlite';

const args = process.argv.slice(2);
if (args.includes('--version')) {
  process.stdout.write('7.8.40\\n');
} else {
  const path = ${JSON.stringify(sourcePath)};
  const id = ${JSON.stringify(sourceId)};
  const format = 'claude';
  const migrate = '/kilocode/migrate/sessions';
  const port = Number(args[args.indexOf('--port') + 1]);
  const stage = name => appendFileSync(${JSON.stringify(stagePath)}, name + '\\n');
  stage('launch');
  if (args[0] !== 'serve' || !port || process.env.KILO_DB !== ${JSON.stringify(databasePath)}) {
    stage('invalid-launch');
    process.exit(1);
  }
  createServer(async (req, res) => {
    const respond = (status, payload) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(payload));
    const url = new URL(req.url, 'http://127.0.0.1');
    if (req.method === 'GET' && url.pathname === '/global/health') {
      stage('health');
      return respond(200, { healthy: true, version: '7.8.40' });
    }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (req.method !== 'POST' || body.cwd !== process.cwd() || body.formats?.length !== 1 || body.formats[0] !== format) {
      stage('invalid-request');
      return respond(400, {});
    }
    if (url.pathname === migrate + '/discover') {
      stage('discover');
      return respond(200, { sessions: [{ id, format, path }] });
    }
    if (url.pathname !== migrate || body.ids?.length !== 1 || body.ids[0] !== id) return respond(400, {});
    stage('migrate');
    const db = new DatabaseSync(process.env.KILO_DB);
    let sessionID;
    try {
      db.exec(${JSON.stringify(capture)});
      sessionID = db.prepare('SELECT id FROM session').get().id;
      db.prepare('UPDATE session SET directory = ?').run(process.cwd());
      const input = JSON.parse(readFileSync(path, 'utf8'));
      const row = db.prepare("SELECT id, data FROM part WHERE json_extract(data, '$.type') = 'text' ORDER BY id LIMIT 1").get();
      db.prepare('UPDATE part SET data = ? WHERE id = ?').run(JSON.stringify({
        ...JSON.parse(row.data), text: input.message.content,
      }), row.id);
    } finally {
      db.close();
    }
    const receipt = { id, format, sessionID, skipped: false };
    writeFileSync(${JSON.stringify(receiptPath)}, JSON.stringify(receipt));
    return respond(200, { sessions: [receipt] });
  }).listen(port, '127.0.0.1');
}
`;
  const executable = join(root, process.platform === 'win32' ? 'kilo.cmd' : 'kilo');
  if (process.platform === 'win32') {
    const program = join(root, 'fixture-kilo.mjs');
    await writeFile(program, source);
    await writeFile(executable, `@echo off\r\n"${process.execPath}" "${program}" %*\r\n`);
  } else {
    await writeFile(executable, `#!${process.execPath}\n${source}`);
    await chmod(executable, 0o755);
  }
  return {
    databasePath, executable,
    async readNativeId(actionFailureCode: string | null): Promise<string> {
      const content = await readFile(receiptPath, 'utf8').catch(async (error: unknown) => {
        if (!(error instanceof Error) || !('code' in error) || error.code !== 'ENOENT') throw error;
        const stages = await readFile(stagePath, 'utf8').catch(() => 'no process launch');
        throw new Error(`Missing Kilo native test receipt. Import result: ${actionFailureCode ?? 'none'}. Vendor stages: ${stages.trim()}`);
      });
      const receipt: unknown = JSON.parse(content);
      if (!receipt || typeof receipt !== 'object' || !('sessionID' in receipt) || typeof receipt.sessionID !== 'string') {
        throw new Error('Missing Kilo native test receipt');
      }
      return receipt.sessionID;
    },
  };
}
