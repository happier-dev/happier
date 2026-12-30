import { fileURLToPath } from 'node:url';
import { spawn } from 'node-pty';
import { expect, it, vi } from 'vitest';
import stringWidth from 'string-width';

import { createTerminalScreen, loadTerminalScreenModel } from '@/terminal/pty/terminalScreen';

it('keeps the marked Session visible through paging and resize, then selects it', async () => {
  const screen = createTerminalScreen(await loadTerminalScreenModel(), { cols: 80, rows: 24 });
  const child = spawn(process.execPath, [
    '--conditions=happier-source',
    '--import', '../../packages/cli-common/registerSourceRuntime.mjs',
    '--input-type=module', '-e', `
      import { runSessionActionSelector } from './src/ui/ink/runSessionActionSelector.tsx';
      const result = await runSessionActionSelector({
        title: 'Resume a Session',
        actionVerb: 'resume',
        rows: Array.from({ length: 18 }, (_, index) => ({
          sessionId: 'session-' + (index + 1),
          title: index === 1 ? '東京のセッションです' : 'Session ' + (index + 1),
          path: index === 1 ? '/a/👩‍💻/🧑‍🍳/' + '長'.repeat(18) + '/repo' : '/repo',
          agentId: 'codex',
          updatedAt: Date.now(),
          annotation: 'Retained on this computer with the working directory available',
          ...(index === 16 ? { disabled: true, disabledReason: 'Its files are gone' } : {}),
        })),
      });
      console.log('Selection: ' + result.sessionId);
    `,
  ], {
    cwd: fileURLToPath(new URL('../../../', import.meta.url)),
    // Ink buffers frames in CI mode, but this test drives a live terminal.
    env: { ...process.env, CI: 'false', CONTINUOUS_INTEGRATION: 'false' },
    name: 'xterm-256color',
    cols: 80,
    rows: 24,
  });
  const data = child.onData(chunk => screen.write(chunk));
  let exited = false;
  const exit = new Promise<number>(resolve => child.onExit(({ exitCode }) => {
    exited = true;
    resolve(exitCode);
  }));
  const read = async () => (await screen.capture()).text;
  const waitFor = async (pattern: RegExp) => {
    await vi.waitFor(async () => expect(await read()).toMatch(pattern), { timeout: 30_000 });
    return await read();
  };
  try {
    const first = await waitFor(/Use ↑\/↓ to select/);
    expect.soft(first).toMatch(/› Session 1\s/);
    const unicodeRow = first.split('\n').find(line => line.includes('東京の'));
    const firstRow = first.split('\n').find(line => line.includes('› Session 1'));
    expect(unicodeRow).toContain('🧑‍🍳');
    expect(stringWidth(unicodeRow?.split('codex')[0] ?? '')).toBe(stringWidth(firstRow?.split('codex')[0] ?? ''));

    // Up from the first row wraps to the last row, which requires a different page.
    child.write('\x1b[A');
    const last = await waitFor(/› Session 18\s/);
    expect.soft(last).toMatch(/Use ↑\/↓ to select/);

    screen.resize(48, 16);
    child.resize(48, 16);
    const resized = await waitFor(/Resume a Session[\s\S]*Use ↑\/↓ to select[\s\S]*Showing \d+-18 of 18/);
    expect.soft(resized).toMatch(/› Session 18\s/);
    expect.soft(resized).not.toContain('Updated');

    screen.resize(48, 30);
    child.resize(48, 30);
    const taller = await waitFor(/Cannot resume[\s\S]*Session 17[\s\S]*› Session 18\s/);
    expect.soft(taller).toMatch(/^── Cannot resume ─+\s*$/m);
    expect.soft(taller).not.toMatch(/^─+\s*$/m);

    child.write('\r');
    expect(await exit).toBe(0);
    await waitFor(/Selection: session-18/);
  } finally {
    if (!exited) {
      child.kill();
      await exit;
    }
    data.dispose();
    screen.dispose();
  }
}, 120_000);
