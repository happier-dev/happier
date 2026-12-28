import { expect, it } from 'vitest';
import { createNativeComposeGenerationProof } from './nativeComposeGeneration';

it.each([
    { state: { Status: 'exited', ExitCode: 0 }, what: 'finished' },
    { state: { Status: 'running', ExitCode: 0 }, what: 'still running' },
])('leaves a $what `compose run` container of the same service out of the deployed app', async ({ state }) => {
    const row = (id: string, oneoff: string, State: object) => ({ Id: id.repeat(64), RestartCount: 0, Image: `sha256:${'c'.repeat(64)}`,
        Config: { Labels: { 'com.docker.compose.project': 'shop', 'com.docker.compose.service': 'web', 'com.docker.compose.oneoff': oneoff } },
        State });
    const rows = [row('a', 'False', { Status: 'running' }), row('b', 'True', state)];
    // The Docker CLI is the boundary: `ps` lists the project, `inspect` returns its rows.
    const proof = createNativeComposeGenerationProof({ projectName: 'shop',
        run: async args => ({ stdout: args[0] === 'ps' ? rows.map(container => container.Id).join('\n') : JSON.stringify(rows) }),
        pin: service => ({ service, platform: 'linux/amd64', configDigest: `sha256:${'d'.repeat(64)}`, manifestDigest: `sha256:${'e'.repeat(64)}` }) });
    const generation = await proof.inspect({ services: ['web'], healthServices: [], model: { services: { web: {} } }, proveImage: async () => {} });
    expect(generation.serviceNativeIds.get('web')).toEqual(['a'.repeat(64)]);
});

const pinned = (service: string) => ({ service, platform: 'linux/amd64', configDigest: `sha256:${'d'.repeat(64)}`, manifestDigest: `sha256:${'e'.repeat(64)}` });

// Only a service on the restored volume decides about the restore. One that connects to it is named when it doesn't come up.
it.each([
    { what: 'names a client Docker started again until its database answered', client: { Status: 'running' }, clientRestarts: 3, databaseRestarts: 0, notStarted: ['client'] },
    { what: 'names a client that is between two starts', client: { Status: 'restarting', ExitCode: 1, Health: { Status: 'healthy' } }, clientRestarts: 1, databaseRestarts: 0, notStarted: ['client'] },
    { what: 'names a client that ended and is not started again', client: { Status: 'exited', ExitCode: 1 }, clientRestarts: 0, databaseRestarts: 0, notStarted: ['client'] },
    { what: 'names a client whose own health check says no', client: { Status: 'running', Health: { Status: 'unhealthy' } }, clientRestarts: 0, databaseRestarts: 0, notStarted: ['client'] },
    { what: 'names nobody when everything came up', client: { Status: 'running' }, clientRestarts: 0, databaseRestarts: 0, notStarted: [] },
    { what: 'refuses when the service on the restored data restarted', client: { Status: 'running' }, clientRestarts: 0, databaseRestarts: 1, notStarted: null },
])('$what', async ({ client, clientRestarts, databaseRestarts, notStarted }) => {
    const row = (id: string, service: string, State: object, RestartCount: number, Mounts: object[]) => ({ Id: id.repeat(64), RestartCount,
        Image: `sha256:${'c'.repeat(64)}`, State, Mounts,
        Config: { Labels: { 'com.docker.compose.project': 'shop', 'com.docker.compose.service': service, 'com.docker.compose.oneoff': 'False' } } });
    const rows = [row('a', 'db', { Status: 'running' }, databaseRestarts, [{ Type: 'volume', Name: 'restored', Destination: '/data/db' }]),
        row('b', 'client', client, clientRestarts, [])];
    const proof = createNativeComposeGenerationProof({ projectName: 'shop', pin: pinned,
        run: async args => ({ stdout: args[0] === 'ps' ? rows.map(container => container.Id).join('\n') : JSON.stringify(rows) }) });
    // The baseline is taken before anything starts; both containers are new to it.
    const before = await proof.snapshot();
    rows.length = 0;
    await proof.captureBaseline();
    const services = ['db', 'client'];
    const inspected = proof.inspect({ services, healthServices: services, model: { services: { db: {}, client: {} } }, proveImage: async () => {},
        stoppedServices: [], reboundVolume: { physicalName: 'restored', targetsByService: new Map([['db', ['/data/db']]]) }, snapshot: before });
    if (notStarted) expect(await inspected).toMatchObject({ health: 'unverified', notStarted });
    else await expect(inspected).rejects.toMatchObject({ details: { reason: 'deployment_activation_failed' } });
});

// 'healthy' lets a restore remove older copies, so the service on the restored data has to say it itself.
it.each([
    { what: 'stays stopped', holder: { Status: 'created' }, stoppedServices: ['db'], healthServices: ['client'] },
    { what: 'is left out of the health policy and reads unhealthy', holder: { Status: 'running', Health: { Status: 'unhealthy' } }, stoppedServices: [], healthServices: ['client'] },
])('does not call restored data healthy when its service $what', async ({ holder, stoppedServices, healthServices }) => {
    const row = (id: string, service: string, State: object, Mounts: object[]) => ({ Id: id.repeat(64), RestartCount: 0, Image: `sha256:${'c'.repeat(64)}`, State, Mounts,
        Config: { Labels: { 'com.docker.compose.project': 'shop', 'com.docker.compose.service': service, 'com.docker.compose.oneoff': 'False' } } });
    const rows = [row('a', 'db', holder, [{ Type: 'volume', Name: 'restored', Destination: '/data/db' }]),
        row('b', 'client', { Status: 'running', Health: { Status: 'healthy' } }, [])];
    const proof = createNativeComposeGenerationProof({ projectName: 'shop', pin: pinned,
        run: async args => ({ stdout: args[0] === 'ps' ? rows.map(container => container.Id).join('\n') : JSON.stringify(rows) }) });
    expect(await proof.inspect({ services: ['db', 'client'], healthServices, model: { services: { db: {}, client: {} } }, proveImage: async () => {},
        stoppedServices, reboundVolume: { physicalName: 'restored', targetsByService: new Map([['db', ['/data/db']]]) } }))
        .toMatchObject({ health: 'unverified', notStarted: [] });
});

it('does not take the counter Docker resets on a fresh start for a crash', async () => {
    let restarts = 3;
    const rows = () => [{ Id: 'a'.repeat(64), RestartCount: restarts, Image: `sha256:${'c'.repeat(64)}`, State: { Status: 'running' },
        Config: { Labels: { 'com.docker.compose.project': 'shop', 'com.docker.compose.service': 'web', 'com.docker.compose.oneoff': 'False' } } }];
    const proof = createNativeComposeGenerationProof({ projectName: 'shop', pin: pinned,
        run: async args => ({ stdout: args[0] === 'ps' ? 'a'.repeat(64) : JSON.stringify(rows()) }) });
    const inspect = () => proof.inspect({ services: ['web'], healthServices: ['web'], model: { services: { web: {} } }, proveImage: async () => {} });
    await proof.captureBaseline();
    restarts = 0;
    expect(await inspect()).toMatchObject({ health: 'unverified' });
    for (const crashed of [1, 4]) {
        restarts = crashed;
        await expect(inspect()).rejects.toMatchObject({ details: { reason: 'deployment_activation_failed' } });
    }
});
