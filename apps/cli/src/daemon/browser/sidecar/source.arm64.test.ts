import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const configurationState = vi.hoisted(() => ({ happyHomeDir: '' }));
const downloadMock = vi.hoisted(() => vi.fn());
vi.mock('@happier-dev/cli-common/agents', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@happier-dev/cli-common/agents')>();
    return { ...actual, downloadGitHubReleaseAsset: downloadMock };
});
// Environment is the boundary; installed-artifact validation stays real.
vi.mock('@/configuration', () => ({ configuration: {
    get happyHomeDir() { return configurationState.happyHomeDir; },
    get logsDir() { return join(configurationState.happyHomeDir, 'logs'); },
} }));
import { resolveManagedBrowserSidecarCandidate } from './source';
import { installChromiumForTesting, resolveInstalledChromiumForTestingExecutable } from '@/packagedRuntime/installables/sourceAdapters/chromiumForTesting';

beforeEach(async () => { configurationState.happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-sidecar-source-')); });
afterEach(async () => { await rm(configurationState.happyHomeDir, { recursive: true, force: true }); });

const version = '159.0.8154.59';
const archiveUrl = `https://storage.googleapis.com/chrome-for-testing-public/${version}/linux-arm64/chrome-linux-arm64.zip`;
const integrityDigest = `sha256:${createHash('sha256').update(executableZip()).digest('hex')}`;

describe('managed Linux ARM64 browser source', () => {
    it('launches the integrity-checked executable with provenance for the actual Stable release', async () => {
        vi.stubGlobal('fetch', async () => Response.json({
            channels: { Stable: { version, downloads: { chrome: [{ platform: 'linux-arm64', url: archiveUrl }] } } },
        }));
        downloadMock.mockImplementation(async (params: {
            destinationPath: string;
            url: string;
            onArchiveSha256: (digest: string) => void;
        }) => {
            expect(params.url).toBe(archiveUrl);
            await writeFile(params.destinationPath, executableZip());
            params.onArchiveSha256(integrityDigest);
        });
        try {
            const result = await installChromiumForTesting({ platform: 'linux', arch: 'arm64' });
            expect(result).toMatchObject({ ok: true, pinnedVersion: version, integrityDigest });
            if (!result.ok) throw new Error(result.errorMessage);
            const target = { platform: 'linux', arch: 'arm64' };
            expect(await resolveInstalledChromiumForTestingExecutable(target)).toBe(result.executablePath);
            expect(await resolveManagedBrowserSidecarCandidate(target)).toMatchObject({
                available: true, executablePath: result.executablePath, provenance: { pinnedVersion: version, integrityDigest },
            });
            await writeFile(result.executablePath, 'bytes changed after promotion');
            expect(await resolveManagedBrowserSidecarCandidate(target)).toMatchObject({ available: false });
        } finally { vi.unstubAllGlobals(); }
    });
});

// Stored ZIP fixture mirrors release-runtime's archiveExtraction tests.
function executableZip(): Buffer {
    const name = Buffer.from('chrome-linux-arm64/chrome');
    const bytes = Buffer.from('#!/bin/sh\necho fixture');
    let crc = 0xffffffff;
    for (const byte of bytes) {
        crc ^= byte;
        for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
    const checksum = (crc ^ 0xffffffff) >>> 0;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt32LE(checksum, 14);
    local.writeUInt32LE(bytes.length, 18);
    local.writeUInt32LE(bytes.length, 22);
    local.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt32LE(checksum, 16);
    central.writeUInt32LE(bytes.length, 20);
    central.writeUInt32LE(bytes.length, 24);
    central.writeUInt16LE(name.length, 28);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(1, 8);
    end.writeUInt16LE(1, 10);
    end.writeUInt32LE(central.length + name.length, 12);
    end.writeUInt32LE(local.length + name.length + bytes.length, 16);
    return Buffer.concat([local, name, bytes, central, name, end]);
}
