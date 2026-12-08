import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';

import { resolveSessionTargetHolderExecutablePath } from '@happier-dev/iroh-native/node';
import type { ManagedGuestPlatform, SessionHolderArtifact } from '@happier-dev/cli-common/machines/managed';
import { PluginError } from '@happier-dev/plugin-sdk/errors';

import { resolveProcessCustodyTargetExecutable } from './processCustody';

type StatCachedArtifact = Readonly<{
    dev: number;
    ino: number;
    size: number;
    mtimeMs: number;
    ctimeMs: number;
    sha256: string;
    bytesRef: WeakRef<Buffer>;
}>;

const statArtifactCache = new Map<string, StatCachedArtifact>();

async function artifact(path: string): Promise<SessionHolderArtifact> {
    const info = await stat(path);
    const cached = statArtifactCache.get(path);
    if (
        cached
        && cached.dev === info.dev
        && cached.ino === info.ino
        && cached.size === info.size
        && cached.mtimeMs === info.mtimeMs
        && cached.ctimeMs === info.ctimeMs
    ) {
        const cachedBytes = cached.bytesRef.deref();
        if (cachedBytes !== undefined) {
            return { bytes: cachedBytes, sha256: cached.sha256 };
        }
    }
    const bytes = await readFile(path);
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    if (statArtifactCache.size >= 16) {
        for (const [key, entry] of statArtifactCache) {
            if (entry.bytesRef.deref() === undefined) statArtifactCache.delete(key);
        }
    }
    statArtifactCache.set(path, {
        dev: info.dev,
        ino: info.ino,
        size: info.size,
        mtimeMs: info.mtimeMs,
        ctimeMs: info.ctimeMs,
        sha256,
        bytesRef: new WeakRef(bytes),
    });
    return { bytes, sha256 };
}

/**
 * This build's static Linux target artifacts or its matching published Darwin
 * artifacts (`ensureManagedGuestSessionHolder`'s artifact source).
 * A build without them is the typed `session_holder_unavailable` refusal.
 */
export async function readSessionTargetHolderArtifacts(platform: ManagedGuestPlatform): Promise<Readonly<{ holder: SessionHolderArtifact; helper: SessionHolderArtifact }>> {
    const holderPath = resolveSessionTargetHolderExecutablePath({ arch: platform.arch, platform: platform.os });
    const helperPath = resolveProcessCustodyTargetExecutable(platform.arch, platform.os);
    if (!holderPath || !helperPath) {
        throw new PluginError({ code: 'session_holder_unavailable', retryable: false,
            message: `This Happier build has no Session holder for a ${platform.os}-${platform.arch} target` });
    }
    return { holder: await artifact(holderPath), helper: await artifact(helperPath) };
}
