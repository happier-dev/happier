import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  PLUGIN_UI_HOST_API_VERSION_V1,
  PluginHostedWebSecurityPolicyV1Schema,
  PluginUiArtifactsManifestV2Schema,
} from '@happier-dev/protocol/plugins/ui';
import { createSshTunnelSupervisor } from './ssh/tunnels/supervisor';
import { createHostedWebStaticAssetLifecycle } from './local/services/plugins/staticAssets/lifecycle';

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

describe('Daemon lifecycle & SSH tunnel supervisor W75 perf cost contract', () => {
  it('createSshTunnelSupervisor adopts persisted tunnels and stops all tunnels concurrently with single persist', async () => {
    let probeInFlight = 0;
    let maxProbeInFlight = 0;
    let closeInFlight = 0;
    let maxCloseInFlight = 0;
    let writes = 0;

    const entries = Array.from({ length: 5 }, (_, i) => ({
      tunnelKey: `tunnel-${i}`,
      localPort: 41000 + i,
      remoteHost: '127.0.0.1',
      remotePort: 3000 + i,
      purpose: 'test' as const,
      httpBaseUrl: `http://127.0.0.1:${41000 + i}`,
      wsBaseUrl: `ws://127.0.0.1:${41000 + i}`,
      controlPath: `/tmp/ctrl-${i}`,
      ownerPid: process.pid,
      sshTarget: `host-${i}`,
      createdAt: new Date().toISOString(),
      lastProbeAt: new Date().toISOString(),
    }));

    const supervisor = createSshTunnelSupervisor({
      ownerPid: process.pid,
      registry: {
        read: async () => entries as never,
        write: async () => {
          writes += 1;
        },
      } as never,
      controlPathExists: async () => true,
      probeUrl: async () => {
        probeInFlight += 1;
        if (probeInFlight > maxProbeInFlight) maxProbeInFlight = probeInFlight;
        await new Promise((r) => setTimeout(r, 15));
        probeInFlight -= 1;
        return { state: 'healthy', checkedAt: new Date().toISOString() };
      },
      closeForward: async () => {
        closeInFlight += 1;
        if (closeInFlight > maxCloseInFlight) maxCloseInFlight = closeInFlight;
        await new Promise((r) => setTimeout(r, 15));
        closeInFlight -= 1;
      },
    });

    await supervisor.adoptPersistedTunnels();
    expect(maxProbeInFlight).toBeGreaterThanOrEqual(4);
    expect(await supervisor.listTunnels()).toHaveLength(5);

    writes = 0;
    await supervisor.stopAllTunnels();
    expect(maxCloseInFlight).toBeGreaterThanOrEqual(4);
    expect(writes).toBe(1);
    expect(await supervisor.listTunnels()).toHaveLength(0);
  });

  it('createHostedWebStaticAssetLifecycle starts and stops multiple static asset servers concurrently', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-static-w75-'));
    dirs.push(root);
    const html = '<html>ok</html>';
    const digest = `sha256:${createHash('sha256').update(html).digest('hex')}`;
    const contributions = [];
    for (let i = 0; i < 5; i += 1) {
      const assetDir = join(root, `hosted-web/web-${i}`);
      await mkdir(assetDir, { recursive: true });
      await writeFile(join(assetDir, 'index.html'), html);
      contributions.push({
        pluginId: `acme.p${i}`,
        contributionId: `web-${i}`,
        sessionId: 'session-1',
        machineId: 'machine-1',
        title: `Web ${i}`,
        installedRoot: root,
        runtimeMode: { kind: 'installedStaticAssets' as const, artifactId: `web-${i}`, assetRootId: `hosted-web/web-${i}` },
        artifactManifest: PluginUiArtifactsManifestV2Schema.parse({
          version: 2,
          entries: [{
            artifactId: `web-${i}`,
            tier: 'hostedWeb',
            entry: `hosted-web/web-${i}/index.html`,
            files: [{ relativePath: `hosted-web/web-${i}/index.html`, digest, byteSize: Buffer.byteLength(html) }],
            digest: `sha256:${String(i).repeat(64).slice(0, 64)}`,
            builtWith: { staging: 'staticDirectory' },
            hostUiApiRange: `^${PLUGIN_UI_HOST_API_VERSION_V1}`,
          }],
        }),
        routeMode: 'pathFallback' as const,
        security: PluginHostedWebSecurityPolicyV1Schema.parse({}),
        sourceMaps: { enabled: false },
      });
    }

    let startInFlight = 0;
    let maxStart = 0;
    let stopInFlight = 0;
    let maxStop = 0;
    const lifecycle = createHostedWebStaticAssetLifecycle({
      verifyArtifact: () => ({ ok: true as const }),
      registerPreview: async () => {},
      unregisterPreview: async () => {},
      startServer: async (srvInput) => {
        startInFlight += 1;
        if (startInFlight > maxStart) maxStart = startInFlight;
        await new Promise((r) => setTimeout(r, 15));
        startInFlight -= 1;
        return {
          baseUrl: 'http://127.0.0.1:42000',
          previewResource: { previewId: `prev-${srvInput.preview.contributionId}` },
          stop: async () => {
            stopInFlight += 1;
            if (stopInFlight > maxStop) maxStop = stopInFlight;
            await new Promise((r) => setTimeout(r, 15));
            stopInFlight -= 1;
          },
        } as never;
      },
    });

    const synced = await lifecycle.sync(contributions);
    expect(synced.active).toHaveLength(5);
    expect(maxStart).toBeGreaterThanOrEqual(4);

    await lifecycle.stop();
    expect(maxStop).toBeGreaterThanOrEqual(4);
  });
});
