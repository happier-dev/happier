import { expect, it, onTestFinished, vi } from 'vitest';

import { startSessionCommandHome } from './session/run/sessionCommandHome.testkit';

const { mockIo } = vi.hoisted(() => ({ mockIo: vi.fn() }));
vi.mock('socket.io-client', () => ({ io: mockIo }));

it('reports an accepted background resume while its Session is still offline', async () => {
  const sessionId = 'sess_background_resume_accepted';
  const serverId = 'srv_command_home';
  const machineName = 'Workshop computer';
  const home = await startSessionCommandHome(mockIo, {
    sessionId,
    mode: 'plain',
    machineName,
    answerPlainMachineAction: async () => ({
      ok: true,
      result: { status: 'opened', sessionId, serverId, address: { sessionId, serverId } },
    }),
    answer: () => { throw new Error('The plain Home carries the Machine Action'); },
  });
  onTestFinished(() => home.stop());

  const stdout = vi.spyOn(console, 'log').mockImplementation(() => {});
  const exit = vi.spyOn(process, 'exit').mockImplementation((code) => { throw new Error(`exit:${code}`); });
  onTestFinished(() => { stdout.mockRestore(); exit.mockRestore(); });

  const { handleResumeCliCommand } = await import('./resume');
  const args = ['resume', sessionId, '--background'];
  await handleResumeCliCommand({ args, rawArgv: ['happier', ...args], terminalRuntime: null }, {
    readCredentialsFn: async () => ({ credentialProvenance: 'stored_session', encryption: null, token: home.token }),
  });

  expect(home.active).toBe(false);
  expect(exit).not.toHaveBeenCalled();
  expect(process.exitCode ?? 0).toBe(0);
  const output = stdout.mock.calls.flat().join('\n');
  expect(output).toMatch(/resume requested.*Workshop computer/iu);
  expect(output).toContain(`http://127.0.0.1:3000/session/${sessionId}`);
});
