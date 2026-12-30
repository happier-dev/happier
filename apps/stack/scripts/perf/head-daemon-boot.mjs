import { spawn } from 'node:child_process';
import { describeRuntimeImportFailure, isPublicRuntimeImportDiagnostic } from '../utils/proc/runtimeImportProbe.mjs';

export const HEAD_DAEMON_BOOT_READY = 'HEAD daemon route wiring ready';

export async function launchHeadDaemon({ entrypoint, env, cwd }) {
  const child = spawn(process.execPath, [entrypoint, 'daemon', 'start-sync'], {
    env, cwd, stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true,
  });
  let stderr = '';
  let stopping = false;
  child.stderr.on('data', chunk => { stderr += String(chunk); });
  const completion = new Promise((resolve, reject) => {
    child.once('error', () => reject(new Error('HEAD daemon process could not start')));
    child.once('close', code => {
      if (stopping || code === 0) { resolve(); return; }
      const diagnostic = describeRuntimeImportFailure(stderr, entrypoint);
      const message = `${diagnostic.loadError.name}: ${diagnostic.loadError.message.split('\n')[0]}; file=${diagnostic.firstFailingModule}`;
      reject(new Error(isPublicRuntimeImportDiagnostic(message) ? message : `HEAD daemon boot failed (exit=${code}); private diagnostic withheld`));
    });
  });
  void completion.catch(() => {});
  if (!child.pid) { await completion; throw new Error('HEAD daemon has no process identity'); }
  const stop = () => { stopping = true; child.kill('SIGTERM'); };
  // Cancellation reaches only the native child this probe started and recorded.
  process.once('SIGTERM', stop);
  const removeSignalListener = () => process.removeListener('SIGTERM', stop);
  void completion.then(removeSignalListener, removeSignalListener);
  return { pid: child.pid, completion, stop };
}
