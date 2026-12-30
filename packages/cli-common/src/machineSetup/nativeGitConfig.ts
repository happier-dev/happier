import { resolveExecutableCommand } from '../process/resolveExecutableCommand.js';
import { globalGitConfigCommand } from './globalGitConfig.js';

/** Global Git config can run without access to the daemon's working directory. */
export function isGitConfigProgramAvailable(): boolean {
    return resolveExecutableCommand('git', { cwd: '/' }) !== null;
}

export function isRunAsGlobalGitConfigCommand(command: Readonly<{ executable: string; args: readonly string[] }>): boolean {
    const expected = globalGitConfigCommand(command.args[1] ?? '', []);
    return command.executable === expected.executable && expected.args.every((arg, index) => arg === command.args[index]);
}
