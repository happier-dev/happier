import { chmod, mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { delimiter, join } from 'node:path';

import { createEnvKeyScope } from '@/testkit/env/envScope';

/** Real Oh My Pi journal format behind the environment's vendor executable boundary. */
export async function installOhMyPiNativeImportFixture(directory: string) {
  const vendorDirectory = await realpath(directory);
  const bin = join(vendorDirectory, 'bin');
  const agentDir = join(vendorDirectory, 'agent');
  await mkdir(bin);
  await mkdir(agentDir);
  const nativeTemplate = await readFile(new URL(
    '../../../../../packages/plugins/ohmypi/src/agent/surfaces/sessions/external/__fixtures__/ohmypi-19.4.9-initial.jsonl',
    import.meta.url,
  ));
  await writeFile(join(agentDir, 'import-fixture-template.jsonl'), nativeTemplate);
  const source = String.raw`
    import { randomUUID } from 'node:crypto';
    import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
    import { join } from 'node:path';

    const [group, verb, sourceFile, option, checkout] = process.argv.slice(2);
    if (group !== 'session' || verb !== 'import-claude' || option !== '--cwd' || checkout !== process.cwd()) {
      process.exit(1);
    }
    const sourceTurn = JSON.parse(readFileSync(sourceFile, 'utf8').trim());
    const id = randomUUID();
    const timestamp = '2026-12-10T00:00:00.000Z';
    const root = join(process.env.PI_CODING_AGENT_DIR, 'sessions', '-import-fixture');
    const path = join(root, '2026-12-10T00-00-00-000Z_' + id + '.jsonl');
    mkdirSync(root, { recursive: true });
    const template = readFileSync(join(process.env.PI_CODING_AGENT_DIR, 'import-fixture-template.jsonl'), 'utf8');
    const journal = template.trim().split('\n').map(line => JSON.parse(line));
    const header = journal.find(record => record.type === 'session');
    Object.assign(header, { id, cwd: checkout });
    const firstMessage = journal.find(record => record.type === 'message' && record.message.role === 'user');
    firstMessage.message.content = [{ type: 'text', text: sourceTurn.message.content }];
    writeFileSync(path, journal.map(record => JSON.stringify(record) + '\n').join(''));
    if (sourceTurn.fixtureNativeImportReply === 'failed_exit') {
      process.stderr.write('fixture-only-private-diagnostic\n');
      process.exit(1);
    }
    process.stdout.write((sourceTurn.fixtureNativeImportReply === 'missing_identity' ? 'fixture-only-invalid-id' : path) + '\n');
  `;
  const program = join(bin, 'fixture-omp.mjs');
  const executable = join(bin, process.platform === 'win32' ? 'omp.cmd' : 'omp');
  // Substitute the vendor executable. The Action, registry, receipt, Link and readback run normally.
  if (process.platform === 'win32') {
    await writeFile(program, source);
    await writeFile(executable, `@echo off\r\n"${process.execPath}" "${program}" %*\r\n`);
  } else {
    await writeFile(executable, `#!${process.execPath}\n${source}`);
    await chmod(executable, 0o755);
  }
  const environment = createEnvKeyScope(['PATH', 'PI_CODING_AGENT_DIR']);
  environment.patch({
    PATH: [bin, process.env.PATH].filter(Boolean).join(delimiter),
    PI_CODING_AGENT_DIR: agentDir,
  });
  return { journalRoot: join(agentDir, 'sessions', '-import-fixture'), restore: environment.restore };
}
