import { expect, it, vi } from 'vitest';

import { resolveZellijSocketDir } from '@/integrations/zellij/socketDir';

import { runZellijAttach } from './zellijAttach';

it.each([
  { socketDirV1: '/tmp/project-zellij-sock' },
  { socketDirV1: undefined },
])('focuses and attaches on the saved Zellij socket or the managed default ($socketDirV1)', async ({ socketDirV1 }) => {
  const happyHomeDir = '/tmp/happier-home';
  const socketDir = socketDirV1 ?? resolveZellijSocketDir(happyHomeDir);
  const focusPane = vi.fn(async () => {});
  const attachForeground = vi.fn(async () => ({ exitCode: 0, stdout: '', stderr: '' }));
  const prepareSocketDirFn = vi.fn(async () => {});

  await expect(runZellijAttach({
    sessionId: 'session-1',
    terminal: { mode: 'zellij', requested: 'zellij', zellij: {
      sessionName: 'work', paneId: '9', ...(socketDirV1 === undefined ? {} : { socketDirV1 }),
    } },
  }, {
    resolveZellijBinaryFn: async () => '/opt/zellij',
    actions: { focusPane, attachForeground },
    happyHomeDir,
    prepareSocketDirFn,
  })).resolves.toBe(0);

  expect(focusPane).toHaveBeenCalledWith(expect.objectContaining({
    env: { ZELLIJ_SOCKET_DIR: socketDir, ZELLIJ_SESSION_NAME: 'work' },
    paneId: '9',
  }));
  expect(attachForeground).toHaveBeenCalledWith(expect.objectContaining({
    env: { ZELLIJ_SOCKET_DIR: socketDir },
    sessionName: 'work',
  }));
  if (socketDirV1 === undefined) {
    expect(prepareSocketDirFn).toHaveBeenCalledWith(socketDir);
  } else {
    expect(prepareSocketDirFn).not.toHaveBeenCalled();
  }
});
