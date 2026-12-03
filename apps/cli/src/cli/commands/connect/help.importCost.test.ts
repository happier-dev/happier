import { Session } from 'node:inspector';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { captureConsoleText } from '@/testkit/logger/captureOutput';

const forbiddenModules = [
  new URL('../../../plugins/projection/registry/builtIn/manifestFile.ts', import.meta.url).href,
  new URL('../../../plugins/manifest/ingest.ts', import.meta.url).href,
];

it('renders connect help without loading plugin manifest ingestion or Zod schema modules', async () => {
  const homeDir = await mkdtemp(join(tmpdir(), 'happier-connect-help-cost-'));
  const session = new Session();
  const scripts: string[] = [];
  session.connect();
  session.on('Debugger.scriptParsed', ({ params }) => scripts.push(params.url.split('?')[0]));
  const output = captureConsoleText();
  try {
    await new Promise<void>((resolve, reject) => {
      session.post('Debugger.enable', (error) => (error ? reject(error) : resolve()));
    });
    scripts.length = 0;
    const { printConnectHelp } = await import('./help');
    await printConnectHelp(homeDir);
    expect(scripts.filter((url) => forbiddenModules.includes(url))).toEqual([]);
    const rendered = output.text();
    expect(rendered).toContain('happier connect');
    expect(rendered).toContain('happier connect status');
  } finally {
    output.restore();
    session.disconnect();
    await rm(homeDir, { recursive: true, force: true });
  }
});
