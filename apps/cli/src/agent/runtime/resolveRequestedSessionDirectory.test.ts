import { describe, expect, it } from 'vitest';

import { runAddedHostedSession } from './lifecycle/hostedSessionScope';
import {
    consumeRequestedSessionDirectoryFromEnvironment,
    resolveRequestedSessionDirectory,
    SESSION_REQUESTED_DIRECTORY_ENV,
} from './resolveRequestedSessionDirectory';

describe('resolveRequestedSessionDirectory', () => {
    it.each(['seed', 'workingDirectory', 'explicitHome'] as const)(
        'resolves each hosted Session from its own %s', async source => {
            const ambientSeed = process.env[SESSION_REQUESTED_DIRECTORY_ENV];
            const observations = await Promise.all(['first', 'second'].map((name) => {
                const home = `/home/${name}`;
                const workingDirectory = `/work/${name}`;
                const environment: NodeJS.ProcessEnv = {
                    HOME: home,
                    ...(source === 'seed' ? { [SESSION_REQUESTED_DIRECTORY_ENV]: `/requested/${name}` } : {}),
                };
                return runAddedHostedSession({ environment, workingDirectory, end: () => undefined }, async () => {
                    await Promise.resolve();
                    const directory = resolveRequestedSessionDirectory(source === 'explicitHome'
                        ? { requestedDirectory: '~/project' } : undefined);
                    const expected = source === 'seed' ? `/requested/${name}`
                        : source === 'explicitHome' ? `${home}/project` : workingDirectory;
                    expect(directory).toBe(expected);
                    expect(environment[SESSION_REQUESTED_DIRECTORY_ENV]).toBeUndefined();
                    return directory;
                });
            }));
            expect(observations[0]).not.toBe(observations[1]);
            expect(process.env[SESSION_REQUESTED_DIRECTORY_ENV]).toBe(ambientSeed);
        },
    );

    it('preserves the literal selected POSIX folder in launch metadata', () => {
        const path = '/tmp/selected ';
        expect(resolveRequestedSessionDirectory({ requestedDirectory: path, env: {} })).toBe(path);
        expect(resolveRequestedSessionDirectory({ env: { [SESSION_REQUESTED_DIRECTORY_ENV]: path } })).toBe(path);
    });

    it('prefers the explicit requested directory', () => {
        expect(resolveRequestedSessionDirectory({
            requestedDirectory: '/tmp/explicit-session-directory',
            env: {},
            cwd: '/private/tmp/explicit-session-directory',
        })).toBe('/tmp/explicit-session-directory');
    });

    it('expands ~ in the explicit requested directory', () => {
        expect(resolveRequestedSessionDirectory({
            requestedDirectory: '~/workspace',
            env: { HOME: '/Users/tester' },
            cwd: '/private/tmp/explicit-session-directory',
        })).toBe('/Users/tester/workspace');
    });

    it('consumes the daemon-seeded requested directory from the environment', () => {
        const env: NodeJS.ProcessEnv = {
            [SESSION_REQUESTED_DIRECTORY_ENV]: '/tmp/seeded-session-directory',
            PWD: '/private/tmp/seeded-session-directory',
        };

        expect(resolveRequestedSessionDirectory({
            env,
            cwd: '/private/tmp/seeded-session-directory',
        })).toBe('/tmp/seeded-session-directory');
        expect(env[SESSION_REQUESTED_DIRECTORY_ENV]).toBeUndefined();
    });

    it('expands ~ in the daemon-seeded requested directory from the environment', () => {
        const env: NodeJS.ProcessEnv = {
            HOME: '/Users/tester',
            [SESSION_REQUESTED_DIRECTORY_ENV]: '~/seeded-session-directory',
        };

        expect(resolveRequestedSessionDirectory({
            env,
            cwd: '/private/tmp/seeded-session-directory',
        })).toBe('/Users/tester/seeded-session-directory');
        expect(env[SESSION_REQUESTED_DIRECTORY_ENV]).toBeUndefined();
    });

    it('uses a logical PWD when it resolves to the same directory', () => {
        const cwd = process.cwd();
        const env: NodeJS.ProcessEnv = { PWD: cwd };

        expect(resolveRequestedSessionDirectory({ env, cwd })).toBe(cwd);
    });

    it('prefers the stack-invoked cwd when present', () => {
        const env: NodeJS.ProcessEnv = {
            HAPPIER_STACK_INVOKED_CWD: '/tmp/happier-stack-invoked-cwd',
            PWD: '/tmp/happier-wrapper-cwd',
        };

        expect(resolveRequestedSessionDirectory({
            env,
            cwd: '/tmp/happier-wrapper-cwd',
        })).toBe('/tmp/happier-stack-invoked-cwd');
    });

    it('expands ~ in the stack-invoked cwd when present', () => {
        const env: NodeJS.ProcessEnv = {
            HOME: '/Users/tester',
            HAPPIER_STACK_INVOKED_CWD: '~/stack-invoked-cwd',
            PWD: '/tmp/happier-wrapper-cwd',
        };

        expect(resolveRequestedSessionDirectory({
            env,
            cwd: '/tmp/happier-wrapper-cwd',
        })).toBe('/Users/tester/stack-invoked-cwd');
    });

    it('returns null when the requested directory env seed is blank', () => {
        const env: NodeJS.ProcessEnv = { [SESSION_REQUESTED_DIRECTORY_ENV]: '   ' };

        expect(consumeRequestedSessionDirectoryFromEnvironment(env)).toBeNull();
        expect(env[SESSION_REQUESTED_DIRECTORY_ENV]).toBeUndefined();
    });
});
