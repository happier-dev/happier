import { fork } from 'node:child_process';
import { once } from 'node:events';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { BROKER_ENTRIES_PATH_V1, BROKER_JOBS_PATH_V1 } from '@happier-dev/protocol/broker/brokerJobV1';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import { expect, it } from 'vitest';

import {
    readServerPluginManifests, renderHostedBrokerPluginDeclarations, renderHostedBrokerPluginImports,
} from '../../../../scripts/runtime/generateHostedMachineProviderImports.mjs';

import { reserveAvailablePort } from '../../../../../../packages/tests/src/testkit/network/reserveAvailablePort';
import { createAccountTokenForTests } from '../../../../../ui/sources/dev/testkit/fixtures/accountToken';
import {
    prepareInstalledBrokerEntry, prepareInstalledBrokerOAuthEntry, prepareInstalledBrokerPress,
} from '../../../../../ui/sources/sync/ops/actions/actionAccountAutomationArming';
import { GITHUB_MANAGED_APP_BROKER_PLUGIN_ID } from '../../integrations/github/githubScopedAppActionIds';
import { createBrokerTestDatabase } from './privateBroker.testFixture';

const pluginId = 'test.bundled-broker';
const service = { pluginId, localId: 'fixture' };
const oauthProviderOrigin = 'https://bundled-provider.example.test';
const callbackUrl = 'https://broker.example.test/v1/broker/oauth/callback';
const appCallbackUrl = 'https://app.example.test/oauth/connected-account/callback';

const packageName = '@test/bundled-broker';
const repository = new URL('../../../../../../', import.meta.url);

async function writePackages(directory: string, count: number, entryFails: boolean) {
    const plugins = join(directory, 'plugins');
    const scope = join(directory, 'node_modules', '@test');
    const imports = join(directory, 'imports');
    await writeFile(imports, '');
    const selected = './hosted-broker';
    const dependencies: Record<string, string> = {};
    const fixtureEntry = 'export { hostedBrokerContribution } from '
        + JSON.stringify(new URL('./hostedBrokerLoading.testFixture.ts', import.meta.url).href) + ';';
    for (let index = 0; index < count; index++) {
        const name = index === 0 ? packageName : '@test/idle-' + index;
        const id = index === 0 ? pluginId : 'test.idle-' + index;
        const path = join(scope, name.slice('@test/'.length));
        const sourcePath = join(plugins, 'package#' + index);
        await mkdir(path, { recursive: true });
        await mkdir(sourcePath, { recursive: true });
        dependencies[name] = '*';
        const manifest = { name, type: 'module', exports: { [selected]: { 'happier-source': './entry.js', default: './entry.js' } },
            happier: { hostedBroker: { pluginId: id, entry: selected, actions: { describe: { effect: 'read', authenticationModeIds: { fixture: ['oauth', 'token'] } } }, oauth: { fixture: ['oauth'] } } } };
        const packageJson = JSON.stringify(manifest);
        await writeFile(join(sourcePath, 'package.json'), packageJson);
        // Discovery reads the package source. Load markers and failures belong to the runtime entry.
        await writeFile(join(sourcePath, 'entry.js'), index === 0
            ? fixtureEntry
            : 'export const hostedBrokerContribution = ' + JSON.stringify({ pluginId: id }) + ';');
        await writeFile(join(path, 'package.json'), packageJson);
        const source = index !== 0
            ? "throw new Error('Unselected plugin loaded');"
            : entryFails
                ? "throw Object.assign(new TypeError('Fixture module could not load (fixture-secret)'), { token: 'fixture-secret' });"
                : fixtureEntry;
        await writeFile(join(path, 'entry.js'), [
            "import { appendFileSync } from 'node:fs';",
            'appendFileSync(' + JSON.stringify(imports) + ', ' + JSON.stringify(id + '\n') + ');',
            source,
        ].join('\n'));
    }
    const serverManifest = join(directory, 'package.json');
    await writeFile(serverManifest, JSON.stringify({ dependencies }));
    const projection = join(directory, 'hostedBrokerPluginImports.mts');
    const manifests = readServerPluginManifests({ root: plugins, serverPackage: serverManifest });
    expect(manifests).toHaveLength(count);
    // The Broker extends the generated GitHub declaration at startup.
    const github = readServerPluginManifests().find(manifest =>
        manifest.happier?.hostedBroker?.pluginId === GITHUB_MANAGED_APP_BROKER_PLUGIN_ID);
    if (!github) throw new Error('Missing bundled GitHub Broker manifest');
    const packages = [...manifests, github];
    await writeFile(join(directory, 'hostedBrokerPluginDeclarations.mts'), renderHostedBrokerPluginDeclarations(packages));
    await writeFile(projection, renderHostedBrokerPluginImports(packages, './hostedBrokerPluginDeclarations.mts'));
    return { imports, projection };
}

async function startFixtureBroker(directory: string, projection: string, env: NodeJS.ProcessEnv) {
    const runner = join(directory, 'broker.mjs');
    const broker = new URL('./startPrivateDeploymentBroker.ts', import.meta.url);
    const originalTable = new URL('../../plugins/hostedBrokerPluginImports.ts', import.meta.url).href;
    await writeFile(runner, [
        "import { registerHooks } from 'node:module';",
        "import { tracingChannel } from 'node:diagnostics_channel';",
        "import { pathToFileURL } from 'node:url';",
        // Represent the server's build with the generated module from the disposable workspace.
        'registerHooks({ resolve(specifier, context, next) {',
        '    const target = next(specifier, context);',
        '    return target.url === ' + JSON.stringify(originalTable) + ' ? { ...target, url: pathToFileURL(process.argv[2]).href } : target;',
        '} });',
        "const channel = tracingChannel('net.server.listen');",
        'const subscription = { asyncEnd({ server }) {',
        '    if (server.address()?.port !== Number(process.env.HAPPIER_PRIVATE_DEPLOYMENT_BROKER_PORT)) return;',
        '    process.send("listening");',
        '    channel.unsubscribe(subscription);',
        '} };',
        'channel.subscribe(subscription);',
        'const { initiateShutdown } = await import(' + JSON.stringify(new URL('../../../utils/process/shutdown.ts', import.meta.url).href) + ');',
        'const { startPrivateDeploymentBroker } = await import(' + JSON.stringify(broker.href) + ');',
        'process.once("message", () => void initiateShutdown("fixture"));',
        'await startPrivateDeploymentBroker(process.env);',
        'process.disconnect();',
    ].join('\n'));
    const child = fork(runner, [projection], {
        env: { ...process.env, ...env, HAPPIER_SERVER_LOG_FORMAT: 'json', HAPPIER_SERVER_LOG_LEVEL: 'warn' },
        execArgv: ['--conditions=happier-source', '--import',
            fileURLToPath(new URL('packages/cli-common/registerSourceRuntime.mjs', repository))],
        stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
    });
    let logs = '';
    child.stderr!.setEncoding('utf8').on('data', chunk => { logs += chunk; });
    const closed = once(child, 'close');
    return {
        async ready() {
            await Promise.race([
                once(child, 'message').then(([message]) => expect(message).toBe('listening')),
                closed.then(() => { throw new Error('Broker exited before listening: ' + logs); }),
            ]);
        },
        async stop() {
            if (child.connected) child.send('close');
            const [exitCode] = await closed;
            expect(exitCode, logs).toBe(0);
            return logs;
        },
    };
}

it.each([
    { count: 1, first: 'action' },
    { count: 5, first: 'action' },
    { count: 5, first: 'oauth' },
    { count: 1, first: 'unavailable' },
])('starts cold with $count declarations and $first as the first use', async ({ count, first }) => {
    const store = await createBrokerTestDatabase();
    const directory = await mkdtemp(join(tmpdir(), 'happier-bundled-broker-'));
    const seed = randomBytes(32);
    let worker: Awaited<ReturnType<typeof startFixtureBroker>> | undefined;
    let logs = '';
    try {
        const keyFile = join(directory, 'wrapping');
        await writeFile(keyFile, encodeBase64(seed, 'base64url'), { mode: 0o600 });
        const wrapping = await createXWingDraft11Recipient(seed);
        wrapping.secretKey.fill(0);
        const wrappingKey = { keyId: 'fixture-key', publicKey: encodeBase64(wrapping.publicKey, 'base64url') };
        const { imports, projection } = await writePackages(directory, count, first === 'unavailable');
        const port = await reserveAvailablePort();
        const brokerId = 'fixture-broker';
        const homeId = 'fixture-home';
        const accountId = 'fixture-account';
        const token = randomBytes(32).toString('base64url');
        const proofLifetimeMs = 55_000;
        const authority = { homeId, accountId, isCurrent: () => true,
            credentials: { token: createAccountTokenForTests(accountId, { currentAccount: true }),
                secret: encodeBase64(randomBytes(32), 'base64url') } };
        worker = await startFixtureBroker(directory, projection, {
            HAPPIER_PRIVATE_DEPLOYMENT_BROKER_DB_URL: store.url,
            HAPPIER_PRIVATE_DEPLOYMENT_BROKER_PORT: String(port),
            HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ID: brokerId,
            HAPPIER_PRIVATE_DEPLOYMENT_BROKER_KEY_ID: wrappingKey.keyId,
            HAPPIER_PRIVATE_DEPLOYMENT_BROKER_KEY_FILE: keyFile,
            HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ACCEPT_TOKENS: homeId + '=' + token,
            HAPPIER_PRIVATE_DEPLOYMENT_BROKER_PROOF_LIFETIME_MS: String(proofLifetimeMs),
            HAPPIER_PRIVATE_BROKER_OAUTH_CALLBACK_URL: callbackUrl,
            HAPPIER_PRIVATE_BROKER_OAUTH_APP_CALLBACK_URL: appCallbackUrl,
        });
        await worker.ready();
        expect(await readFile(imports, 'utf8')).toBe('');
        const request = (path: string, payload?: object) => fetch('http://127.0.0.1:' + port + path, {
            redirect: 'manual', headers: { connection: 'close', authorization: 'Bearer ' + token, 'content-type': 'application/json' },
            ...(payload ? { method: 'POST',
                body: JSON.stringify(payload) } : {}),
        });
        const entryFields = { entryVersion: 1, destination: null, settings: {}, ref: { service, accountId: 'fixture-ref' } };
        if (first !== 'oauth') {
            const entry = await prepareInstalledBrokerEntry(authority, {
                brokerId, wrappingKey, entry: { ...entryFields, entryId: randomUUID(), authenticationModeId: 'token' },
                secret: { credentialValues: { label: 'selected token' }, configurationValues: {} },
            });
            if (!entry) throw new Error('Expected App enrollment');
            expect((await request(BROKER_ENTRIES_PATH_V1, entry.enrollment)).status).toBe(201);
            const job = await prepareInstalledBrokerPress(authority, {
                brokerId, proofLifetimeMs, entries: [entry], actionId: formatQualifiedPluginActionId({ pluginId, localId: 'describe' }), input: 'approved',
            });
            if (!job) throw new Error('Expected App press');
            const result = await request(BROKER_JOBS_PATH_V1, job);
            expect(result.status).toBe(first === 'unavailable' ? 403 : 200);
            expect(await result.json()).toMatchObject(first === 'unavailable'
                ? { ok: false, errorCode: 'broker_operation_unavailable' }
                : { ok: true, result: { grant: 'selected token' } });
            expect(await readFile(imports, 'utf8')).toBe(pluginId + '\n');
            if (first === 'action') return;
        }
        const oauth = await prepareInstalledBrokerOAuthEntry(authority, {
            brokerId, callbackUrl, appCallbackUrl, wrappingKey, authorizeOrigin: oauthProviderOrigin,
            entry: { ...entryFields, entryId: randomUUID(), authenticationModeId: 'oauth' }, configurationValues: {},
        });
        if (!oauth) throw new Error('Expected App sign-in');
        try {
            const started = await request(BROKER_ENTRIES_PATH_V1, oauth.enrollment);
            if (first === 'unavailable') {
                expect(started.status).toBe(403);
                expect(await started.json()).toMatchObject({ ok: false, errorCode: 'broker_operation_unavailable' });
            } else {
                expect(started.status).toBe(201);
                const authorization = await oauth.openUrl(await started.json());
                if (!authorization) throw new Error('Expected provider authorization');
                const callback = new URL(callbackUrl);
                callback.searchParams.set('state', new URL(authorization).searchParams.get('state')!);
                callback.searchParams.set('code', 'provider grant');
                const returned = await request(callback.pathname + callback.search);
                expect(returned.status).toBe(303);
                const activation = oauth.prepareActivation(returned.headers.get('location') ?? '');
                if (!activation) throw new Error('Expected App sign-in activation');
                const activated = await request(BROKER_ENTRIES_PATH_V1, activation);
                expect(activated.status).toBe(201);
                expect(oauth.readCompletion(await activated.json())).not.toBeNull();
            }
            expect(await readFile(imports, 'utf8')).toBe(pluginId + '\n');
        } finally {
            oauth.close();
        }
    } finally {
        try {
            logs = await worker?.stop() ?? '';
        } finally {
            seed.fill(0);
            await Promise.all([store.close(), rm(directory, { recursive: true, force: true })]);
        }
    }
    if (first === 'unavailable') {
        const failures = logs.split('\n').filter(line => line.includes('"' + pluginId + '"')).map(line => JSON.parse(line));
        expect(failures).toHaveLength(1);
        expect(failures[0]).toMatchObject({ pluginId, errorClass: 'TypeError',
            errorMessage: 'Fixture module could not load ([redacted])' });
        expect(logs).not.toContain('fixture-secret');
    }
});

it('checks every bundled Action and OAuth mode against its hosted implementation', async () => {
    const { hostedBrokerPluginImports } = await import('@/app/plugins/hostedBrokerPluginImports');
    for (const [pluginId, declaration] of Object.entries(hostedBrokerPluginImports)) {
        const module = await declaration.load();
        const hostedBrokerContribution = 'hostedBrokerContribution' in module
            ? module.hostedBrokerContribution
            : module.createHostedBrokerContribution('operatorApp' in declaration
                ? { clientId: 'fixture-client', clientSecret: 'fixture-secret' }
                : {}, {
                oauthRequest: () => { throw new Error('Unexpected OAuth request'); },
                openWebSocket: async () => { throw new Error('Unexpected WebSocket'); },
                reportUnavailable() {},
            });
        expect(hostedBrokerContribution.pluginId).toBe(pluginId);
        expect(hostedBrokerContribution.operations.map(({ actionId, effect }) => [actionId, effect]).sort()).toEqual(
            Object.entries(declaration.actions).map(([localId, { effect }]) =>
                [formatQualifiedPluginActionId({ pluginId, localId }), effect]).sort(),
        );
        for (const [service, modes] of Object.entries(declaration.oauth)) {
            for (const mode of modes) {
                expect(hostedBrokerContribution.readOAuth?.(service, mode)).toBeDefined();
            }
        }
        expect(hostedBrokerContribution.oauthAuthenticationModeIds ?? {}).toEqual(declaration.oauth);
    }
});
