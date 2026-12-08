import { describe, expect, it } from 'vitest';
import { PLUGIN_MANIFEST } from './manifest.js';
import { execFileSync, spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DeploymentTemplateV1Schema } from '@happier-dev/protocol/plugins/contributions/deploymentTemplates';
import { parseDeploymentComposeSourceV1 } from '@happier-dev/protocol/deployments/storedAppInputV1';
import { createPluginRegistrySourceDescriptorV1, createRegistryHostV1 } from '@happier-dev/protocol/registries';
import { resolveRemoteInstalledFirstPartyBinaryPath } from '@happier-dev/cli-common/systemTasks/kinds/remoteFirstPartyPayloadInstaller';

describe('bundled data-service registry source', () => {
  it('resolves Uptime Kuma from the packaged catalog as an immutable app with first-admin setup', async () => {
    const definition = PLUGIN_MANIFEST.contributes.registrySources?.find(entry => entry.id === 'data-services');
    if (!definition || !('packageContent' in definition)) throw new Error('Missing packaged data-service source');
    const source = createPluginRegistrySourceDescriptorV1({ pluginId: PLUGIN_MANIFEST.id, pluginVersion: PLUGIN_MANIFEST.version,
      occurrenceId: 'bundled-data-services', definition, suppliers: [] });
    const unexpectedHttp = async () => { throw new Error('Packaged source uses no HTTP'); };
    const registry = createRegistryHostV1({ host: 'node', readSources: async () => [source],
      http: { getJson: unexpectedHttp, getText: unexpectedHttp, getBytes: unexpectedHttp },
      packageContent: { read: async ({ packageContent }) => ({
        text: await readFile(new URL(`../${packageContent.path}`, import.meta.url), 'utf8'), fetchedAt: 1,
      }) },
    });
    const selected = await registry.fetchRequest({ op: 'read', sourceId: source.id, kind: 'app', itemId: 'uptime-kuma' });
    expect(selected).toMatchObject({ op: 'read', item: { payload: { kind: 'app', state: 'ready' } } });
    if (selected.op !== 'read' || selected.item.payload.kind !== 'app' || selected.item.payload.state !== 'ready') return;
    const { app, ref } = selected.item.payload;
    expect(ref).toMatchObject({ kind: 'packageContent', path: definition.packageContent.path });
    expect(app).toMatchObject({ firstRunSetup: true, variables: [], generatedSecrets: [],
      domains: [{ key: 'UPTIME_KUMA', service: 'uptime-kuma', containerPort: 3001, protocol: 'http', required: true }],
      volumes: [{ id: 'kuma-data', service: 'uptime-kuma', target: '/app/data', persistent: true }],
    });
    expect(app.loginFields).toBeUndefined();
    const compose = await parseDeploymentComposeSourceV1(app.compose.document);
    expect(compose.services).toEqual({ 'uptime-kuma': {
      image: 'louislam/uptime-kuma:2.5.13@sha256:d4cc60d8f4f2b103425ae4206ddbb2f2cc8f01b3280c7b9f9b4f1a5dc9eb279e',
      restart: 'unless-stopped', volumes: ['kuma-data:/app/data'],
    } });
  });

  it.each(['mysql', 'mariadb'])('declares the scoped %s backup database', async itemId => {
    const catalog = JSON.parse(await readFile(new URL('../resources/registry/apps.json', import.meta.url), 'utf8')) as {
      apps: { itemId: string; app: unknown }[];
    };
    const app = DeploymentTemplateV1Schema.parse(catalog.apps.find(entry => entry.itemId === itemId)?.app);
    expect(app.data?.logicalBackup).toEqual({ adapter: 'mysql-v1', database: app.data?.variables?.database });
  });
  it('declares the scoped mongodb backup database', async () => {
    const catalog = JSON.parse(await readFile(new URL('../resources/registry/apps.json', import.meta.url), 'utf8')) as {
      apps: { itemId: string; app: unknown }[];
    };
    const app = DeploymentTemplateV1Schema.parse(catalog.apps.find(entry => entry.itemId === 'mongodb')?.app);
    expect(app.data?.logicalBackup).toEqual({ adapter: 'mongo-v1', database: app.data?.variables?.database });
  });
  it('gives fresh MySQL storage time to initialize without accepting socket-only readiness', async () => {
    const catalog = JSON.parse(await readFile(new URL('../resources/registry/apps.json', import.meta.url), 'utf8')) as {
      apps: { itemId: string; app: unknown }[];
    };
    const app = DeploymentTemplateV1Schema.parse(catalog.apps.find(entry => entry.itemId === 'mysql')?.app);
    const compose = await parseDeploymentComposeSourceV1(app.compose.document);
    expect(compose.services).toMatchObject({ mysql: { healthcheck: {
      test: ['CMD-SHELL', expect.stringContaining('mysqladmin ping -h 127.0.0.1')],
      start_period: '1m', interval: '10s', retries: 5,
    } } });
  });
  it('offers a daemon collector with its whole persistent home and ordinary HTTP ingress', async () => {
    const catalog = JSON.parse(await readFile(new URL('../resources/registry/apps.json', import.meta.url), 'utf8')) as {
      apps: { itemId: string; app: unknown }[];
    };
    const selected = catalog.apps.find(entry => entry.itemId === 'telemetry-collector');
    expect(selected).toBeDefined();
    const app = DeploymentTemplateV1Schema.parse(selected?.app);
    const compose = JSON.parse(app.compose.document);
    expect(compose.services.collector).toMatchObject({ image: 'happierdev/dev-box:preview', environment: { HOME: '/home/happier',
        HAPPIER_HOME_DIR: '/home/happier/.happier', HAPPIER_DEPLOYED_TELEMETRY_PORT: '4318',
        HAPPIER_DAEMON_WAIT_FOR_AUTH: '1', HAPPIER_PUBLIC_RELEASE_CHANNEL: 'stable',
        HAPPIER_RELEASE_RING: 'stable' }, volumes: ['collector-home:/home/happier'] });
    expect(compose.services.collector.ports).toBeUndefined();
    expect(app.domains).toContainEqual(expect.objectContaining({ service: 'collector', containerPort: 4318, protocol: 'http' }));
    expect(app.volumes).toContainEqual(expect.objectContaining({ id: 'collector-home', service: 'collector',
      target: '/home/happier', persistent: true }));
    expect(app.variables).toContainEqual(expect.objectContaining({ key: 'HAPPIER_SERVER_URL', required: true,
      secret: false, sites: [{ service: 'collector', path: ['environment', 'HAPPIER_SERVER_URL'] }] }));
    expect(compose.services.collector.command.slice(-2)).toEqual(['daemon', 'start-sync']);
  });
  it.skipIf(process.platform === 'win32')('waits cleanly before enrollment without launching the image CLI and execs the paired Home binary after enrollment', async () => {
    const catalog = JSON.parse(await readFile(new URL('../resources/registry/apps.json', import.meta.url), 'utf8')) as {
      apps: { itemId: string; app: unknown }[];
    };
    const selected = catalog.apps.find(entry => entry.itemId === 'telemetry-collector');
    expect(selected).toBeDefined();
    const app = DeploymentTemplateV1Schema.parse(selected?.app);
    const command: string[] = JSON.parse(app.compose.document).services.collector.command;
    const root = await mkdtemp(join(tmpdir(), 'happier-collector-template-'));
    const home = join(root, 'home');
    const installedBinary = resolveRemoteInstalledFirstPartyBinaryPath({ componentId: 'happier-cli', channel: 'stable', remoteHomeDir: home });
    try {
      await mkdir(dirname(installedBinary), { recursive: true });
      await writeFile(join(root, 'happier'), '#!/bin/sh\nprintf \'image:%s\\n\' "$*"\nexit 1\n', { mode: 0o755 });
      // Native Compose unescapes $$ before the container shell receives this argv.
      const argv = command.slice(1).map(argument => argument.replaceAll('$$', '$'));
      const env = { ...process.env, PATH: `${root}:${process.env.PATH ?? '/usr/bin:/bin'}`, HAPPIER_HOME_DIR: home };
      const preEnrollment = await new Promise<{ code: number | null; signal: NodeJS.Signals | null; stdout: string; stderr: string }>((resolve, reject) => {
        const child = spawn('/bin/sh', argv, { env, stdio: ['ignore', 'pipe', 'pipe'] });
        let stdout = '';
        let stderr = '';
        child.stdout.on('data', chunk => { stdout += String(chunk); });
        child.stderr.on('data', chunk => { stderr += String(chunk); });
        child.once('error', reject);
        const timer = setTimeout(() => { child.kill('SIGTERM'); }, 150);
        child.once('exit', (code, signal) => {
          clearTimeout(timer);
          resolve({ code, signal, stdout, stderr });
        });
      });
      expect(preEnrollment).toEqual({ code: 0, signal: null, stdout: '', stderr: '' });
      await writeFile(installedBinary, '#!/bin/sh\nprintf \'paired:%s\\n\' "$*"\n', { mode: 0o755 });
      const pairedOutput = execFileSync('/bin/sh', argv, { env, encoding: 'utf8' }).trim();
      expect(pairedOutput).toBe('paired:daemon start-sync');
    } finally { await rm(root, { recursive: true, force: true }); }
  });
  it('declares the inert packaged data source through the shared registry', () => {
    expect(PLUGIN_MANIFEST.contributes?.registrySources).toContainEqual(expect.objectContaining({
      id: 'data-services', format: 'happier-catalog', kinds: ['app'],
      packageContent: { path: 'resources/registry/apps.json' },
    }));
  });
  it.each(['pgweb', 'adminer'])('offers %s through the ordinary catalog without publishing a port', async itemId => {
    const catalog = JSON.parse(await readFile(new URL('../resources/registry/apps.json', import.meta.url), 'utf8')) as {
      apps: { itemId: string; app: unknown }[];
    };
    const selected = catalog.apps.find(entry => entry.itemId === itemId);
    expect(selected, 'Private database consoles belong to the existing catalog').toBeDefined();
    const app = DeploymentTemplateV1Schema.parse(selected?.app);
    expect(app.compose.document).not.toMatch(/\n\s+ports:/u);
    expect(app.domains).toEqual([]);
    expect(Object.values(app.exports ?? {})).toEqual([
      expect.objectContaining({ defaultExposure: 'privateNetwork', scheme: 'http' }),
    ]);
  });
  it('declares PostgreSQL endpoint variables for ordinary private connection bindings', async () => {
    const catalog = JSON.parse(await readFile(new URL('../resources/registry/apps.json', import.meta.url), 'utf8')) as {
      apps: { itemId: string; app: unknown }[];
    };
    const app = DeploymentTemplateV1Schema.parse(catalog.apps.find(entry => entry.itemId === 'postgresql')?.app);
    expect(app.data?.variables).toMatchObject({ host: expect.any(String), port: expect.any(String) });
    const endpoints = Object.entries(app.data!.variables!).filter(([role]) => role === 'host' || role === 'port');
    expect(endpoints.map(([role, key]) => ({ role, variable: app.variables.find(variable => variable.key === key) })))
      .toEqual([
        { role: 'host', variable: expect.objectContaining({ default: app.data!.service, secret: false, valueKind: 'string' }) },
        { role: 'port', variable: expect.objectContaining({ default: String(app.data!.port), secret: false, valueKind: 'string' }) },
      ]);
  });
});
