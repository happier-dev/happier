import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { availableParallelism, homedir } from 'node:os';
import { join } from 'node:path';

import { REDIS_MEMORY_SERVER_VERSION } from './resolveRedisAdapterValidationRedisUrl';

/**
 * redis-memory-server compiles Redis on first use. Inside a test that takes longer than the test may last,
 * and the next file starts over, so a machine without a finished build never gets one. Build it once here,
 * before any worker starts, and hand the workers the finished binary.
 */
export default async function prepareIntegrationRedis(): Promise<void> {
    if (process.env.REDIS_URL?.trim() || process.env.REDISMS_SYSTEM_BINARY) return;
    const namedFiles = process.argv.filter(argument => /\.(?:spec|test)\.ts$/.test(argument) && existsSync(argument));
    if (namedFiles.length > 0 && !namedFiles.some(file => /redis/i.test(readFileSync(file, 'utf8')))) return;

    const makeFlags = process.env.MAKEFLAGS;
    process.env.MAKEFLAGS = makeFlags ?? `-j${availableParallelism()}`;
    try {
        const { default: RedisBinary } = createRequire(import.meta.url)('redis-memory-server/lib/util/RedisBinary.js') as {
            default: { getPath: (options: { version: string; downloadDir: string }) => Promise<string> };
        };
        process.env.REDISMS_SYSTEM_BINARY = await RedisBinary.getPath({
            version: REDIS_MEMORY_SERVER_VERSION,
            downloadDir: join(homedir(), '.cache', 'redis-binaries'),
        });
    } catch (error) {
        // Files that don't need Redis still run; the ones that do report the missing binary themselves.
        console.warn('Redis for the integration tests could not be prepared:', error);
    } finally {
        if (makeFlags === undefined) delete process.env.MAKEFLAGS;
    }
}
