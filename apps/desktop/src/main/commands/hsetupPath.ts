import { constants, createReadStream, createWriteStream } from 'node:fs';
import { access, chmod, copyFile, mkdir, mkdtemp, open, realpath, rename, rm, stat } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { createGunzip } from 'node:zlib';

import { REPO_APPS_ROOT } from '../paths';

export type HsetupPathOptions = Readonly<{
    explicitPath?: string | null;
    resourcesPath?: string | null;
    appPath?: string | null;
    cacheDir: string;
    platform?: NodeJS.Platform;
    arch?: string;
}>;

function platformFilename(platform: NodeJS.Platform): string {
    return platform === 'win32' ? 'hsetup.exe' : 'hsetup';
}

function targetFilename(platform: NodeJS.Platform, arch: string): string | null {
    const cpu = arch === 'arm64' ? 'aarch64' : arch === 'x64' ? 'x86_64' : null;
    if (cpu === null) return null;
    if (platform === 'darwin') return `hsetup-${cpu}-apple-darwin`;
    if (platform === 'linux') return `hsetup-${cpu}-unknown-linux-gnu`;
    if (platform === 'win32') return `hsetup-${cpu}-pc-windows-msvc.exe`;
    return null;
}

function isGzip(bytes: Buffer): boolean {
    return bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
}

async function readHeader(path: string): Promise<Buffer> {
    const file = await open(path, 'r');
    try {
        const bytes = Buffer.alloc(4);
        const { bytesRead } = await file.read(bytes, 0, bytes.length, 0);
        return bytes.subarray(0, bytesRead);
    } finally {
        await file.close();
    }
}

function matchesPlatformExecutable(bytes: Buffer, platform: NodeJS.Platform): boolean {
    if (platform === 'linux') {
        return bytes.length >= 4
            && bytes[0] === 0x7f
            && bytes[1] === 0x45
            && bytes[2] === 0x4c
            && bytes[3] === 0x46;
    }
    if (platform === 'win32') {
        return bytes.length >= 2 && bytes[0] === 0x4d && bytes[1] === 0x5a;
    }
    if (platform === 'darwin' && bytes.length >= 4) {
        const magic = bytes.subarray(0, 4).toString('hex');
        return new Set(['feedface', 'cefaedfe', 'feedfacf', 'cffaedfe', 'cafebabe', 'bebafeca']).has(magic);
    }
    return false;
}

async function statFile(path: string) {
    try {
        const info = await stat(path);
        return info.isFile() ? info : null;
    } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code === 'ENOENT' || code === 'ENOTDIR') return null;
        throw error;
    }
}

async function canExecute(path: string, platform: NodeJS.Platform): Promise<boolean> {
    if (platform === 'win32') return true;
    try {
        await access(path, constants.X_OK);
        return true;
    } catch {
        return false;
    }
}

async function resolveCandidate(
    candidate: string,
    cacheDir: string,
    platform: NodeJS.Platform,
    explicit: boolean,
): Promise<string | null> {
    const info = await statFile(candidate);
    if (!info) return null;
    const sourceHeader = await readHeader(candidate);
    const compressed = isGzip(sourceHeader);
    if (!compressed) {
        if (!explicit && !matchesPlatformExecutable(sourceHeader, platform)) return null;
        if (await canExecute(candidate, platform)) return realpath(candidate);
    }

    const outputPath = join(cacheDir, `${platformFilename(platform)}-${info.size}-${Math.floor(info.mtimeMs)}`);
    if (await statFile(outputPath) && (explicit || matchesPlatformExecutable(await readHeader(outputPath), platform))) {
        return realpath(outputPath);
    }

    // Publish only after the stream has completed and the executable has been
    // validated. An interrupted inflate must never be reused as a cache hit.
    await mkdir(cacheDir, { recursive: true });
    const stagingDir = await mkdtemp(join(cacheDir, 'hsetup-'));
    const stagedPath = join(stagingDir, platformFilename(platform));
    try {
        if (compressed) {
            try {
                await pipeline(createReadStream(candidate), createGunzip(), createWriteStream(stagedPath));
            } catch (error) {
                const code = (error as NodeJS.ErrnoException).code;
                if (!explicit && (code === 'Z_DATA_ERROR' || code === 'Z_BUF_ERROR')) return null;
                throw error;
            }
            if (!explicit && !matchesPlatformExecutable(await readHeader(stagedPath), platform)) return null;
        } else {
            await copyFile(candidate, stagedPath);
        }
        if (platform !== 'win32') await chmod(stagedPath, 0o755);
        await rename(stagedPath, outputPath);
        return realpath(outputPath);
    } finally {
        await rm(stagingDir, { recursive: true, force: true });
    }
}

export async function resolveHsetupPath(options: HsetupPathOptions): Promise<string> {
    const platform = options.platform ?? process.platform;
    const arch = options.arch ?? process.arch;
    const baseName = platformFilename(platform);
    const targetName = targetFilename(platform, arch);
    const explicitPath = options.explicitPath?.trim();
    if (explicitPath) {
        const candidate = resolve(explicitPath);
        const resolved = await resolveCandidate(candidate, options.cacheDir, platform, true);
        if (resolved) return resolved;
        throw new Error(`Configured hsetup executor does not exist: ${candidate}`);
    }

    const roots = [options.resourcesPath, options.appPath].filter((value): value is string => Boolean(value));
    const candidates: string[] = [];
    for (const root of roots) {
        for (const name of [targetName, baseName].filter((value): value is string => value !== null)) {
            candidates.push(join(root, name), join(root, 'binaries', name));
        }
    }
    for (const name of [targetName, baseName].filter((value): value is string => value !== null)) {
        candidates.push(join(REPO_APPS_ROOT, 'ui', 'src-tauri', 'binaries', name));
    }

    for (const candidate of candidates) {
        for (const variant of [candidate, `${candidate}.gz`]) {
            const resolved = await resolveCandidate(variant, options.cacheDir, platform, false);
            if (resolved) return resolved;
        }
    }
    throw new Error(`Unable to resolve bundled ${basename(baseName)} executor. Checked: ${candidates.join(', ')}`);
}
