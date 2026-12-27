import { dirname, isAbsolute, join, parse, sep } from 'node:path';

import { safeBashSingleQuote } from '../ssh/shellQuote.js';

export function resolveNpmGlobalPackageLocation(path: string | null, windowsLayout = process.platform === 'win32') {
    if (!path || !isAbsolute(path)) return null;
    const { root } = parse(path);
    const segments = path.slice(root.length).split(sep);
    const nodeModules = segments.lastIndexOf('node_modules');
    const prefixEnd = windowsLayout ? nodeModules : nodeModules - 1;
    if (nodeModules < 0 || (!windowsLayout && segments[prefixEnd] !== 'lib')) return null;

    const scopeOrName = segments[nodeModules + 1];
    if (!scopeOrName) return null;
    const packageEnd = nodeModules + (scopeOrName.startsWith('@') ? 3 : 2);
    const packageName = segments.slice(nodeModules + 1, packageEnd).join('/');
    if (!/^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/u.test(packageName)) return null;
    return {
        packageName,
        packageRoot: join(root, ...segments.slice(0, packageEnd)),
        prefix: join(root, ...segments.slice(0, prefixEnd)),
    };
}

/** npm's Windows shims point to the package entry relative to the shim directory. */
export function resolveWindowsNpmShimTarget(shim: string, script: string): string | null {
    const target = /(?:%dp0%|\$basedir)[\\/](node_modules[\\/][^"'\r\n]+)/iu.exec(script)?.[1];
    return target ? join(dirname(shim), ...target.split(/[\\/]/u)) : null;
}

export function formatNpmGlobalCommand(cmd: string, args: readonly string[]): string {
    const windows = process.platform === 'win32';
    const plainToken = windows ? /^[\w/@.+:\\-]+$/u : /^[\w/@.+:-]+$/u;
    const quote = (arg: string) => plainToken.test(arg)
        ? arg
        : windows ? `'${arg.replace(/'/gu, "''")}'` : safeBashSingleQuote(arg);
    const executable = quote(cmd);
    return [windows && executable !== cmd ? `& ${executable}` : executable, ...args.map(quote)].join(' ');
}
