import { realpathSync } from 'node:fs';
import { readWorkspacePathSpellingV1 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';

import { sessionProcessEnvironment, sessionWorkingDirectory } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { expandHomeDirPath } from '@/utils/path/expandHomeDirPath';

export const SESSION_REQUESTED_DIRECTORY_ENV = 'HAPPIER_SESSION_REQUESTED_DIRECTORY' as const;
export const SESSION_MACHINE_WORKSPACE_PATH_ENV = 'HAPPIER_SESSION_MACHINE_WORKSPACE_PATH' as const;
export const SESSION_DIRECTORY_KIND_ENV = 'HAPPIER_SESSION_DIRECTORY_KIND' as const;
export const STACK_INVOKED_CWD_ENV = 'HAPPIER_STACK_INVOKED_CWD' as const;

function resolveLogicalPwd(params: Readonly<{
    env: NodeJS.ProcessEnv;
    cwd: string;
}>): string | null {
    const pwd = readWorkspacePathSpellingV1(params.env.PWD);
    if (!pwd) {
        return null;
    }

    try {
        if (realpathSync(pwd) === realpathSync(params.cwd)) {
            return pwd;
        }
    } catch {
        return null;
    }

    return null;
}

export function consumeRequestedSessionDirectoryFromEnvironment(
    env: NodeJS.ProcessEnv = sessionProcessEnvironment(),
): string | null {
    const requestedDirectory = readWorkspacePathSpellingV1(env[SESSION_REQUESTED_DIRECTORY_ENV]);
    delete env[SESSION_REQUESTED_DIRECTORY_ENV];
    return requestedDirectory;
}

type RequestedSessionDirectoryInput = Readonly<{
    requestedDirectory?: string | null;
    env?: NodeJS.ProcessEnv;
    cwd?: string;
}>;

/** The selected launcher expands home intent in its own execution identity. */
export function resolveRequestedSessionDirectoryIntent(params?: RequestedSessionDirectoryInput): string {
    const env = params?.env ?? sessionProcessEnvironment();
    const explicitDirectory = readWorkspacePathSpellingV1(params?.requestedDirectory);
    if (explicitDirectory) {
        return explicitDirectory;
    }

    const cwd = params?.cwd ?? sessionWorkingDirectory();
    const requestedDirectory = consumeRequestedSessionDirectoryFromEnvironment(env);
    if (requestedDirectory) {
        return requestedDirectory;
    }

    const stackInvokedCwd = readWorkspacePathSpellingV1(env[STACK_INVOKED_CWD_ENV]);
    if (stackInvokedCwd) {
        return stackInvokedCwd;
    }

    return resolveLogicalPwd({ env, cwd }) ?? cwd;
}

export function resolveRequestedSessionDirectory(params?: RequestedSessionDirectoryInput): string {
    const env = params?.env ?? sessionProcessEnvironment();
    return expandHomeDirPath(resolveRequestedSessionDirectoryIntent({ ...params, env }), env);
}
