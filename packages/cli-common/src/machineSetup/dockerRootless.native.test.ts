import { expect, it } from 'vitest';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createDockerRootlessSteps } from './dockerRootless.js';
import { applyMachineSetupEffectPlan, checkMachineSetupEffectPlan } from './index.js';
import { createMachineSetupNativeBackend, runMachineSetupNativeCommand } from './nativeBackend.js';

it.skipIf(process.platform !== 'linux').each(['disabled', 'enabled-runtime'])('persistently enables an already running user Docker service (%s)', async initialState => {
    const root = await mkdtemp(join(tmpdir(), 'happier-rootless-enable-'));
    try {
        const bin = join(root, 'bin');
        await mkdir(bin);
        const executable = async (name: string, body: string) =>
            writeFile(join(bin, name), `#!/bin/sh\nset -eu\n${body}\n`, { mode: 0o755 });
        await writeFile(join(root, 'unit-state'), initialState);
        await executable('id', 'case "$1" in -u) echo 1000;; *) echo root;; esac');
        await executable('runuser', 'shift 3; exec "$@"');
        await executable('cat', 'echo 0');
        await executable('docker', 'case " $* " in *" info "*) echo name=rootless;; " context use rootless ") exit 0;; *) exit 88;; esac');
        await executable('systemctl', `test "$1" = --user
case "$2" in
is-enabled)
    test "$3" = docker.service
    state=$(/bin/cat "$HOME/unit-state")
    printf '%s\n' "$state"
    test "$state" != disabled
    ;;
enable)
    test "$3 $4" = "--now docker.service"
    printf enabled > "$HOME/unit-state"
    echo enabled >> "$HOME/effects"
    ;;
*) exit 89;;
esac`);
        await executable('curl', 'echo reinstall >> "$HOME/effects"; exit 91');
        const declarations = createDockerRootlessSteps('happier');
        const file = declarations.find(step => step.kind === 'file');
        const install = declarations.find(step => step.kind === 'script');
        if (!file || file.content.kind !== 'literal' || !install) throw new Error('Missing rootless launcher or step');
        const launcher = join(root, 'launcher');
        await writeFile(launcher, file.content.value, { mode: 0o755 });
        const steps = [{ ...install, body: install.body.replaceAll(file.path, launcher),
            check: { ...install.check, body: install.check.body.replaceAll(file.path, launcher) } }];
        const backend = createMachineSetupNativeBackend({ platform: 'linux', readNativeInit: async () => 'systemd\n',
            run: command => runMachineSetupNativeCommand({ ...command, env: { ...command.env, HOME: root, PATH: `${bin}:${process.env.PATH}` } }) });
        const check = () => checkMachineSetupEffectPlan({ basis: { kind: 'setup', machineId: 'rootless', desiredRevision: 0 }, steps, backend });

        const plan = await check();
        expect(plan.nativeFacts).toMatchObject([{ status: 'drifted' }]);
        expect(await applyMachineSetupEffectPlan({ plan, backend })).toMatchObject({ status: 'applied', completedStepIds: [install.id] });
        const verified = await check();
        expect(verified.nativeFacts).toMatchObject([{ status: 'satisfied' }]);
        expect(await applyMachineSetupEffectPlan({ plan: verified, backend })).toMatchObject({ status: 'applied', completedStepIds: [] });
        expect(await readFile(join(root, 'effects'), 'utf8')).toBe('enabled\n');
    } finally { await rm(root, { recursive: true, force: true }); }
});

it.skipIf(process.platform !== 'linux').each([false, true])('finishes rootless setup with a distro tool whose Docker is colocated=%s', async colocated => {
    const root = await mkdtemp(join(tmpdir(), 'happier-rootless-layout-'));
    try {
        const commands = join(root, 'commands');
        const contrib = join(root, 'contrib');
        const home = join(root, 'home');
        await Promise.all([mkdir(commands), mkdir(contrib), mkdir(home)]);
        const executable = async (path: string, body: string) => writeFile(path, `#!/bin/sh\nset -eu\n${body}\n`, { mode: 0o755 });
        // OS identity, service management, Docker and its downloaded installer are
        // external process boundaries; the generated recipe shell runs unchanged.
        await executable(join(commands, 'id'), 'case "$1" in -u) echo 1000;; *) echo happier;; esac');
        await executable(join(commands, 'cat'), 'echo 0');
        await executable(join(commands, 'runuser'), 'shift 3; exec "$@"');
        await executable(join(commands, 'systemctl'), 'exit 0');
        await executable(join(contrib, 'dockerd-rootless.sh'), 'exit 0');
        await executable(join(contrib, 'dockerd-rootless-setuptool.sh'),
            'bin=$(dirname "$(command -v dockerd-rootless.sh)"); "$bin/docker" --version; touch "$HOME/rootless-context"');
        // --version must work before installation; other Docker calls require the
        // installer-created context, making an aborted installer observable.
        const dockerBody = 'if [ "$1" = --version ]; then exit 0; fi\ntest -f "$HOME/rootless-context"';
        await executable(join(commands, 'docker'), dockerBody);
        if (colocated) await executable(join(contrib, 'docker'), dockerBody);
        const installer = join(root, 'installer');
        await executable(installer, 'touch "$HOME/downloaded-installer" "$HOME/rootless-context"');
        await executable(join(commands, 'curl'), 'while [ "$1" != -o ]; do shift; done; cp "$HAPPIER_TEST_INSTALLER" "$2"');
        const launcher = createDockerRootlessSteps('happier').find(step => step.kind === 'file');
        if (!launcher || launcher.content.kind !== 'literal') throw new Error('Missing concrete rootless launcher');
        const result = await runMachineSetupNativeCommand({ executable: 'sh', args: [],
            inputBytes: Buffer.from(launcher.content.value), env: {
                HOME: home, PATH: `${contrib}:${commands}:${process.env.PATH}`, HAPPIER_TEST_INSTALLER: installer,
            } });
        expect(result, result.stderr).toMatchObject({ code: 0 });
        expect(await readFile(join(home, 'rootless-context'), 'utf8')).toBe('');
        expect(await readFile(join(home, 'downloaded-installer'), 'utf8').then(() => true, () => false)).toBe(!colocated);
    } finally { await rm(root, { recursive: true, force: true }); }
});
