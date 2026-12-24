import { resolveConfiguredPublicServerUrl } from '@/app/serverUrls/effectiveServerUrls';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, posix } from 'node:path';
import { resolveLightDataDir, resolveLightFilesDir, resolveLightPublicUrl } from './env';

/**
 * Lightweight file storage for happier-server "light" flavor.
 *
 * In production (full flavor), happier-server uses S3/Minio for public files.
 * In light flavor, we store files on disk and serve them via `GET /files/*`.
 */

// The public-files root uses the same canonical current-vs-legacy precedence and
// default derivation as the light data owner; it must not resolve a second root.
export function resolveLightPublicFilesDir(env: NodeJS.ProcessEnv): string {
    return resolveLightFilesDir(env, resolveLightDataDir(env));
}

export async function ensureLightFilesDir(env: NodeJS.ProcessEnv): Promise<void> {
    await mkdir(resolveLightPublicFilesDir(env), { recursive: true });
}

export function getLightPublicBaseUrl(env: NodeJS.ProcessEnv): string {
    return resolveConfiguredPublicServerUrl(env) ?? resolveLightPublicUrl(env);
}

export function normalizePublicPath(path: string): string {
    if (path.includes('\0')) {
        throw new Error('Invalid path');
    }

    const raw = path.replace(/\\/g, '/');
    const rawParts = raw.split('/').filter(Boolean);
    if (raw.startsWith('/')) {
        throw new Error('Invalid path');
    }
    if (rawParts.some((part) => part === '..')) {
        throw new Error('Invalid path');
    }
    const normalized = posix.normalize(raw).replace(/^\/+/, '');
    const parts = normalized.split('/').filter(Boolean);
    if (parts.some((part: string) => part === '..')) {
        throw new Error('Invalid path');
    }
    if (normalized.includes(':') || normalized.startsWith('/')) {
        throw new Error('Invalid path');
    }
    if (parts.length === 0) {
        throw new Error('Invalid path');
    }
    return parts.join('/');
}

export function getLightPublicUrl(env: NodeJS.ProcessEnv, path: string): string {
    const safe = normalizePublicPath(path);
    const encoded = safe.split('/').map(encodeURIComponent).join('/');
    return `${getLightPublicBaseUrl(env)}/files/${encoded}`;
}

export async function writeLightPublicFile(env: NodeJS.ProcessEnv, path: string, data: Uint8Array): Promise<void> {
    const safe = normalizePublicPath(path);
    const abs = join(resolveLightPublicFilesDir(env), safe);
    await mkdir(dirname(abs), { recursive: true });
    await writeFile(abs, data);
}

export async function readLightPublicFile(env: NodeJS.ProcessEnv, path: string): Promise<Uint8Array> {
    const safe = normalizePublicPath(path);
    const abs = join(resolveLightPublicFilesDir(env), safe);
    return await readFile(abs);
}
export async function deleteLightPublicFile(env: NodeJS.ProcessEnv, path: string): Promise<void> {
    const safe = normalizePublicPath(path);
    await rm(join(resolveLightPublicFilesDir(env), safe), { force: true });
}
