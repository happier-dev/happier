import { fileURLToPath } from 'node:url';
import { spawn } from 'node-pty';
import { expect, it, vi } from 'vitest';

import { createTerminalScreen, loadTerminalScreenModel } from '@/terminal/pty/terminalScreen';

it('preserves a joined emoji when a log message wraps', async () => {
  const screen = createTerminalScreen(await loadTerminalScreenModel(), { cols: 80, rows: 24 });
  const child = spawn(process.execPath, [
    '--conditions=happier-source',
    '--import', '../../packages/cli-common/registerSourceRuntime.mjs',
    '--input-type=module', '-e', `
      import React from 'react';
      import { render } from 'ink';
      import { AgentLogShell } from './src/ui/ink/AgentLogShell.tsx';
      import { MessageBuffer } from './src/ui/ink/messageBuffer.ts';
      const messageBuffer = new MessageBuffer();
      messageBuffer.addMessage('a'.repeat(69) + '👩‍💻' + 'b'.repeat(24) + 'END');
      await render(React.createElement(AgentLogShell, { messageBuffer, title: 'Log' }), {
        interactive: true,
        exitOnCtrlC: false,
      }).waitUntilExit();
    `,
  ], {
    cwd: fileURLToPath(new URL('../../../', import.meta.url)),
    name: 'xterm-256color', cols: 80, rows: 24,
  });
  const data = child.onData(chunk => screen.write(chunk));
  let exited = false;
  const exit = new Promise<void>(resolve => child.onExit(() => {
    exited = true;
    resolve();
  }));
  try {
    await vi.waitFor(async () => expect((await screen.capture()).text).toContain('END'), { timeout: 30_000 });
    const frame = (await screen.capture()).text;
    expect(frame).toContain('👩‍💻');
    expect(frame).not.toContain('�');
  } finally {
    if (!exited) {
      child.kill();
      await exit;
    }
    data.dispose();
    screen.dispose();
  }
}, 120_000);
