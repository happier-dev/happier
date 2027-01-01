import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { installRemoteFirstPartyComponentPayload } from './remoteFirstPartyPayloadInstaller.js';
import { resolveRemoteSelfDownloadFirstPartyInstallPlan } from '../ssh/remoteSelfDownloadFirstPartyInstallCommand.js';

describe('W28-H remote provisioning & cloud sandbox RTT overlap contracts', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it('overlaps remote SSH release-target probe with Home /v1/features identity fetch', async () => {
    vi.stubEnv('HAPPIER_FIRST_PARTY_REMOTE_CLI_PAYLOAD_ROOT', '');
    const archive = Buffer.from('synthetic-cli-archive');
    const sha256 = createHash('sha256').update(archive).digest('hex');

    let inFlight = 0;
    let maxInFlight = 0;
    let releaseProbe!: () => void;
    let featuresStarted = false;
    const probeGate = new Promise<void>((resolve) => {
      releaseProbe = resolve;
    });
    const fallbackTimer = setTimeout(() => releaseProbe(), 60);

    vi.stubGlobal('fetch', async (url: string | URL | Request) => {
      const href = String(url);
      if (href.endsWith('/v1/features')) {
        featuresStarted = true;
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        releaseProbe();
        try {
          return Response.json({
            capabilities: {
              guestCli: {
                source: 'home-payload',
                line: '0.3',
                channel: 'stable',
                payloads: [{ target: { os: 'linux', arch: 'x64' }, sha256, url: '/archive.tar.gz' }],
              },
            },
          });
        } finally {
          inFlight -= 1;
        }
      }
      return new Response(archive);
    });

    try {
      const result = await installRemoteFirstPartyComponentPayload(
        {
          componentId: 'happier-cli',
          homeUrl: 'https://home.example.test',
          requireHomePayload: true,
        },
        {
          resolveRemoteReleaseTarget: async () => {
            inFlight += 1;
            maxInFlight = Math.max(maxInFlight, inFlight);
            try {
              if (!featuresStarted) {
                await probeGate;
              }
              return { os: 'linux', arch: 'x64' } as const;
            } finally {
              inFlight -= 1;
            }
          },
          runRemoteText: async ({ remoteCommand }) => ({
            status: 0,
            stderr: '',
            stdout: remoteCommand.includes('mktemp -d') && !remoteCommand.includes('tar -xf') ? '/guest/upload\n' : '',
          }),
          copyLocalDirectoryToRemote: async () => undefined,
          transferHomeArchive: async ({ chunks }) => {
            for await (const _chunk of chunks) {
              // drain
            }
          },
        },
      );
      expect(result.versionId).toBe(`local-${sha256}`);
      expect(maxInFlight).toBe(2);
    } finally {
      clearTimeout(fallbackTimer);
    }
  });

  it('overlaps checksums and minisign signature downloads when readReleaseTextAsset is supplied', async () => {
    const checksumsText = `${'a'.repeat(64)}  happier-v1.2.3-linux-x64.tar.gz\n`;
    const checksumsSig = 'trusted-minisign-payload';

    let inFlight = 0;
    let maxInFlight = 0;
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const fallbackTimer = setTimeout(() => releaseFirst(), 60);

    try {
      const plan = await resolveRemoteSelfDownloadFirstPartyInstallPlan({
        componentId: 'happier-cli',
        channel: 'stable',
        os: 'linux',
        arch: 'x64',
        fetchImpl: async () =>
          Response.json({
            assets: [
              { name: 'checksums-happier-v1.2.3.txt', browser_download_url: 'https://downloads.example/checksums.txt' },
              { name: 'checksums-happier-v1.2.3.txt.minisig2', browser_download_url: 'https://downloads.example/checksums.txt.minisig2' },
              { name: 'happier-v1.2.3-linux-x64.tar.gz', browser_download_url: 'https://downloads.example/happier.tar.gz' },
            ],
          }),
        verifyMinisign: () => true,
        readReleaseTextAsset: async (url) => {
          inFlight += 1;
          maxInFlight = Math.max(maxInFlight, inFlight);
          try {
            if (url.endsWith('.minisig2')) {
              releaseFirst();
              return checksumsSig;
            }
            if (maxInFlight < 2) {
              await firstGate;
            }
            return checksumsText;
          } finally {
            inFlight -= 1;
          }
        },
      });
      expect(plan.versionId).toBe('1.2.3');
      expect(maxInFlight).toBe(2);
    } finally {
      clearTimeout(fallbackTimer);
    }
  });
});
