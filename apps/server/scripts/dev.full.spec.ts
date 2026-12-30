import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { copyFile, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, it } from 'vitest';

function startFixture(source: string, args: string[] = []) {
    const child = spawn(process.execPath, ['-e', source, ...args], {
        stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
    });
    const exited = once(child, 'exit');
    return { child, exited };
}

async function receive(child: ChildProcess) {
    return await Promise.race([
        once(child, 'message').then(([message]) => message),
        once(child, 'exit').then(([code, signal]) => {
            throw new Error(`Fixture exited before replying (${code ?? signal})`);
        }),
    ]);
}

async function prepareDevFullFixture(dir: string) {
    await writeFile(join(dir, 'package.json'), JSON.stringify({ type: 'module' }));
    await mkdir(join(dir, 'scripts'));
    await mkdir(join(dir, 'sources'));
    await symlink(resolve(__dirname, '../node_modules'), join(dir, 'node_modules'), 'junction');
    for (const name of ['dev.full.ts', 'dev.fullArgs.ts']) {
        await copyFile(join(__dirname, name), join(dir, 'scripts', name));
    }
    await writeFile(join(dir, 'sources', 'main.ts'), 'process.stdout.write(String(process.env.PORT));\n');
}

it.each([
    { env: {}, args: [], filePort: '4101', port: '4101' },
    { env: { PORT: '4102' }, args: [], filePort: '4101', port: '4102' },
    { env: { PORT: '4102' }, args: ['--port=4103'], filePort: '4101', port: '4103' },
    { env: {}, args: ['--port=4104'], filePort: 'invalid', port: '4104' },
])('passes port $port to server startup', async ({ env, args, filePort, port }) => {
    const dir = await mkdtemp(join(tmpdir(), 'happier-server-dev-full-'));
    try {
        await prepareDevFullFixture(dir);
        await writeFile(join(dir, '.env.dev'), `PORT=${filePort}\n`);
        const result = spawnSync(process.execPath, [
            '--import', import.meta.resolve('tsx'), './scripts/dev.full.ts', ...args,
        ], {
            cwd: dir,
            env: { PATH: process.env.PATH, HOME: dir, ...env },
            encoding: 'utf8',
        });
        expect(result.status, result.stderr).toBe(0);
        expect(result.stdout).toBe(port);
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

it('stops its port listener while the connected client stays alive', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'happier-server-dev-full-'));
    const listener = startFixture(`
        require('node:net').createServer().listen(0, '127.0.0.1', function () {
            process.send(this.address().port);
        });
    `);
    let client: ReturnType<typeof startFixture> | undefined;
    try {
        const port = await receive(listener.child);
        expect(typeof port).toBe('number');
        client = startFixture(`
            require('node:net').connect(Number(process.argv[1]), '127.0.0.1')
                .on('connect', () => process.send('connected'));
            process.on('message', () => process.send('alive'));
        `, [String(port)]);
        expect(await receive(client.child)).toBe('connected');

        await prepareDevFullFixture(dir);
        // The lsof boundary returns only the PIDs created by this test.
        await writeFile(join(dir, 'lsof'), `#!/bin/sh
[ "$2" = "tcp:${port}" ] || exit 1
echo "${listener.child.pid}"
[ "$3" = "-sTCP:LISTEN" ] || echo "${client.child.pid}"
`, { mode: 0o755 });

        const result = spawnSync(process.execPath, [
            '--import', import.meta.resolve('tsx'), './scripts/dev.full.ts', '--kill-port', `--port=${port}`,
        ], {
            cwd: dir,
            env: { PATH: `${dir}:${process.env.PATH ?? ''}`, HOME: dir },
            encoding: 'utf8',
        });
        expect(result.status, result.stderr).toBe(0);
        expect(result.stdout).toBe(String(port));
        expect(await listener.exited).toEqual([null, 'SIGKILL']);

        expect(client.child.exitCode).toBeNull();
        expect(client.child.signalCode).toBeNull();
        const reply = receive(client.child);
        if (client.child.connected) client.child.send('ping');
        expect(await reply).toBe('alive');
    } finally {
        const fixtures = client ? [listener, client] : [listener];
        for (const { child } of fixtures) {
            if (child.exitCode === null && child.signalCode === null) child.kill();
        }
        await Promise.all(fixtures.map(({ exited }) => exited));
        await rm(dir, { recursive: true, force: true });
    }
});
