import { posix, win32 } from 'node:path';
import { resolveWindowsSystemToolPath } from '@happier-dev/cli-common/process';

/** Native tools and the member's own bin directory, never an inherited daemon PATH. */
export function buildMemberAgentExecutionPath(environment: NodeJS.ProcessEnv): string {
  const home = environment.HOME || environment.USERPROFILE;
  let executionPath: string;
  if (process.platform === 'win32') {
    const systemTool = resolveWindowsSystemToolPath('taskkill.exe', environment);
    const powerShell = resolveWindowsSystemToolPath('powershell.exe', environment);
    executionPath = [home ? win32.join(home, '.local', 'bin') : undefined,
      systemTool ? win32.dirname(systemTool) : undefined,
      systemTool ? win32.dirname(win32.dirname(systemTool)) : undefined,
      powerShell ? win32.dirname(powerShell) : undefined].filter(Boolean).join(';');
  } else {
    executionPath = [home ? posix.join(home, '.local', 'bin') : undefined,
      '/usr/local/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin'].filter(Boolean).join(':');
  }
  return executionPath;
}
