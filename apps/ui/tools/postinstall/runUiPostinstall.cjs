'use strict';

const childProcess = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const nodeModulesPathPattern = /(^|[\\/])node_modules([\\/]|$)/i;
const nodeExecutablePattern = /^node(\.exe)?$/i;

function splitScriptTokens(script) {
    const tokens = [];
    let current = '';
    let quote = null;
    for (const char of String(script).trim()) {
        if (quote) {
            if (char === quote) quote = null;
            else current += char;
            continue;
        }
        if (char === '"' || char === "'") {
            quote = char;
            continue;
        }
        if (/\s/.test(char)) {
            if (current) {
                tokens.push(current);
                current = '';
            }
            continue;
        }
        current += char;
    }
    if (quote) return null;
    if (current) tokens.push(current);
    return tokens;
}

/**
 * Resolve the committed `postinstall:real` script from package.json so the
 * package-manager-free fallback cannot drift from the declared script or its
 * arguments. Missing package.json is outside the monorepo workspace context.
 */
function resolvePostinstallReal({ physicalCwd, readFileSync = fs.readFileSync }) {
    const packageJsonPath = path.resolve(physicalCwd, 'package.json');
    let packageJson;
    try {
        packageJson = JSON.parse(readFileSync(packageJsonPath, 'utf8'));
    } catch {
        return { kind: 'absent' };
    }
    const script = typeof packageJson?.scripts?.['postinstall:real'] === 'string'
        ? packageJson.scripts['postinstall:real'].trim()
        : '';
    if (!script) return { kind: 'invalid', reason: 'apps/ui package.json has no postinstall:real script' };
    const tokens = splitScriptTokens(script);
    if (!tokens || tokens.length < 2 || !nodeExecutablePattern.test(tokens[0])) {
        return { kind: 'invalid', reason: `postinstall:real must start with node: ${script}` };
    }
    const scriptPath = path.resolve(physicalCwd, tokens[1]);
    return { kind: 'ok', scriptPath, args: tokens.slice(2) };
}

function resolvePhysicalWorkingDirectory({ cwd, realpathSync = fs.realpathSync }) {
    try {
        return realpathSync(cwd);
    } catch {
        return cwd;
    }
}

function isInstalledPackageContext({ cwd, realpathSync = fs.realpathSync }) {
    const physicalCwd = resolvePhysicalWorkingDirectory({ cwd, realpathSync });
    return nodeModulesPathPattern.test(physicalCwd);
}

function runUiPostinstall({
    cwd = process.cwd(),
    env = process.env,
    execPath = process.execPath,
    realpathSync = fs.realpathSync,
    spawnSync = childProcess.spawnSync,
} = {}) {
    if (isInstalledPackageContext({ cwd, realpathSync })) return 0;

    const physicalCwd = resolvePhysicalWorkingDirectory({ cwd, realpathSync });
    const gatePath = path.resolve(physicalCwd, '../../scripts/postinstall/shouldRunPostinstall.cjs');
    try {
        const gate = require(gatePath);
        if (!gate.shouldRunPostinstall({ workspace: 'ui', scope: env.HAPPIER_INSTALL_SCOPE || '' })) return 0;
    } catch {
        // The repository gate is absent when the app package is consumed outside this monorepo.
    }

    const invocation = resolvePostinstallReal({ physicalCwd });
    if (invocation.kind === 'absent') return 0;
    if (invocation.kind === 'invalid') {
        console.error(invocation.reason);
        return 1;
    }
    if (!fs.existsSync(invocation.scriptPath)) return 0;

    const run = (command, args) => spawnSync(command, args, {
        cwd: physicalCwd,
        env,
        stdio: 'inherit',
    });
    const npmExecPath = env.npm_execpath;
    let result;
    if (npmExecPath) {
        result = run(execPath, [npmExecPath, 'run', '-s', 'postinstall:real']);
    } else {
        // A checkout install can run without npm/yarn on PATH (for example a
        // minimal CI image or a direct `node tools/postinstall/runUiPostinstall.cjs`).
        // Resolve the same committed Node script and arguments from package.json
        // instead of requiring a global package manager or duplicating the command.
        result = run(execPath, [invocation.scriptPath, ...invocation.args]);
    }

    if (result.error) {
        console.error(result.error.message);
        return 1;
    }
    return result.status ?? 1;
}

if (require.main === module) {
    process.exitCode = runUiPostinstall();
}

module.exports = {
    isInstalledPackageContext,
    resolvePostinstallReal,
    runUiPostinstall,
};
