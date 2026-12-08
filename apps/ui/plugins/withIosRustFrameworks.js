const { spawn } = require('node:child_process');
const path = require('node:path');
const { withDangerousMod } = require('@expo/config-plugins');

// Expo autolinking installs these local pods with `:path`, and CocoaPods never runs
// `prepare_command` for `:path` pods, so iOS prebuild owns their XCFramework build.
const IOS_RUST_FRAMEWORK_PACKAGES = ['@happier-dev/iroh-native', '@happier-dev/ssh-native'];

function resolveIosRustFrameworkBuilds({ projectRoot, excludedModules = [], requireResolve = require.resolve }) {
    return IOS_RUST_FRAMEWORK_PACKAGES.filter(packageName => !excludedModules.includes(packageName)).map(packageName => {
        const packageRoot = path.dirname(requireResolve(`${packageName}/package.json`, { paths: [projectRoot] }));
        return { packageName, command: 'bash', args: [path.join(packageRoot, 'scripts', 'build-rust-ios.sh')] };
    });
}

function runInherited(command, args, options) {
    return new Promise((resolve, reject) => {
        const child = spawn(command, args, { ...options, stdio: 'inherit' });
        child.once('error', reject);
        child.once('exit', (code, signal) => code === 0 ? resolve()
            : reject(new Error(`${command} ${args.join(' ')} failed (${signal ?? `exit ${code}`})`)));
    });
}

async function buildIosRustFrameworks({ projectRoot, excludedModules, requireResolve, run = runInherited }) {
    for (const build of resolveIosRustFrameworkBuilds({ projectRoot, excludedModules, requireResolve })) {
        await run(build.command, build.args, { cwd: path.dirname(path.dirname(build.args[0])), env: process.env });
    }
}

const withIosRustFrameworks = (config, { excludedModules = [] } = {}) => withDangerousMod(config, ['ios', async (mod) => {
    if (mod.modRequest.introspect) return mod;
    await buildIosRustFrameworks({ projectRoot: mod.modRequest.projectRoot ?? process.cwd(), excludedModules });
    return mod;
}]);

withIosRustFrameworks.resolveIosRustFrameworkBuilds = resolveIosRustFrameworkBuilds;
withIosRustFrameworks.buildIosRustFrameworks = buildIosRustFrameworks;

module.exports = withIosRustFrameworks;
