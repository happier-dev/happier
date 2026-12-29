import { resolve } from 'node:path';
import { expect, it, vi } from 'vitest';

const LONG_HOME = resolve('/homes/runneradmin');
const SHORT_HOME = resolve('/homes/RUNNER~1');

// Windows' own path lookup expands a short 8.3 folder name; Node's JavaScript version keeps it.
vi.mock('node:fs', async (importOriginal) => {
    const actual = await importOriginal<typeof import('node:fs')>();
    const isTestHome = (path: unknown): path is string =>
        typeof path === 'string' && (path.startsWith(LONG_HOME) || path.startsWith(SHORT_HOME));
    const realpathSync = Object.assign(
        (...args: Parameters<typeof actual.realpathSync>) => isTestHome(args[0]) ? args[0] : actual.realpathSync(...args),
        { native: (...args: Parameters<typeof actual.realpathSync.native>) =>
            isTestHome(args[0]) ? args[0].replace(SHORT_HOME, LONG_HOME) : actual.realpathSync.native(...args) },
    );
    return { ...actual, realpathSync };
});

const { createPluginActivationSourceResolver } = await import('./pluginActivationSource');
type Dependencies = Parameters<typeof createPluginActivationSourceResolver>[0];
type Target = Parameters<ReturnType<typeof createPluginActivationSourceResolver>>[0];

function resolveInstalled(generationHome: string, entryHome: string) {
    const generation = { immutableGenerationId: 'gen-one', rootPath: resolve(generationHome, 'gen-one'),
        installation: { trust: {}, source: { distribution: { kind: 'npm' } } },
        record: { files: [{ relativePath: 'daemon.js', byteLength: 1 }] } };
    // Only the admitted facts this selection reads.
    const committed = { generations: new Map([['acme.plugin', generation]]) } as unknown as Dependencies['committed'];
    const target = { pluginId: 'acme.plugin', daemonEntryPath: resolve(entryHome, 'gen-one', 'daemon.js') } as unknown as Target;
    return createPluginActivationSourceResolver({ committed, resolveBundledActivationSource: () => null })(target);
}

it.each([[SHORT_HOME, LONG_HOME], [LONG_HOME, SHORT_HOME]])(
    'starts an installed plugin when its folder %s is also spelled %s',
    (generationHome, entryHome) => {
        expect(resolveInstalled(generationHome, entryHome)).toMatchObject({
            kind: 'file_backed', entryPath: resolve(LONG_HOME, 'gen-one', 'daemon.js'),
        });
    },
);

it('still refuses an entry outside the installed generation', () => {
    expect(() => resolveInstalled(SHORT_HOME, resolve('/homes/runneradmin-other'))).toThrow('escapes immutable generation');
});
