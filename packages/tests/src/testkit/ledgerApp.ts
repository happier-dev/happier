import { execFile } from 'node:child_process';
import { copyFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { serveLedger } from '../../fixtures/ledger-app/ledger';

const exec = promisify(execFile);

export async function startLedgerApp(options: Readonly<{ saveButton?: 'renamed' | 'duplicate' }> = {}) {
  const projectDir = await mkdtemp(join(tmpdir(), 'happier-ledger-project-'));
  const git = async (...args: string[]) => (await exec('git', [
    '-c', 'user.name=Ledger Fixture', '-c', 'user.email=ledger@example.test', '-c', 'commit.gpgSign=false',
    ...args,
  ], { cwd: projectDir })).stdout.trim();
  const dataPath = join(projectDir, 'ledger.json');
  const invoices = [{ name: 'Northwind', status: 'open' }, { name: 'Lakeside', status: 'paid' }];
  const writeData = (fields: object) => writeFile(dataPath, JSON.stringify({ invoices, ...fields }, null, 2) + '\n');

  try {
    await copyFile(fileURLToPath(new URL('../../fixtures/ledger-app/ledger.ts', import.meta.url)), join(projectDir, 'ledger.ts'));
    await git('init', '--quiet');
    await writeData({});
    await git('add', 'ledger.ts', 'ledger.json');
    await git('commit', '--quiet', '-m', 'Add Ledger');
    const baseCommit = await git('rev-parse', 'HEAD');
    const baseData = await readFile(dataPath);
    await writeData({ fault: 'filter-lost-on-reload', ...(options.saveButton && { saveButton: options.saveButton }) });
    await git('commit', '--quiet', '-am', 'Introduce filter reload regression');
    const headCommit = await git('rev-parse', 'HEAD');
    const app = await serveLedger(dataPath);

    return {
      projectDir, baseCommit, baseData, headCommit, url: app.url,
      editSaveButtonOffset: (saveButtonOffset: number) => writeData({ fault: 'filter-lost-on-reload',
        ...(options.saveButton && { saveButton: options.saveButton }), saveButtonOffset }),
      stop: async () => {
        try { await app.stop(); }
        finally { await rm(projectDir, { recursive: true, force: true }); }
      },
    };
  } catch (error) {
    await rm(projectDir, { recursive: true, force: true });
    throw error;
  }
}
