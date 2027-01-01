import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const SOURCES_ROOT = join(__dirname, '..', '..', '..');

function listSourceFiles(dir: string, files: string[] = []): string[] {
    const entries = readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
        if (entry.name === 'node_modules' || entry.name === 'testkit' || entry.name === '__tests__') continue;
        if (entry.name.startsWith('.')) continue;
        const full = join(dir, entry.name);
        if (entry.isDirectory()) {
            listSourceFiles(full, files);
            continue;
        }
        if (!entry.isFile()) continue;
        if (!/\.(ts|tsx)$/.test(entry.name)) continue;
        if (/(?:\.(?:test|spec)|testHelpers|testHarness|testkit|testFixtures)\.(ts|tsx)$/i.test(entry.name)) continue;
        files.push(full);
    }
    return files;
}

describe('capabilities guardrails', () => {
    it('only fetches /v1/features via serverFeaturesClient', () => {
        const allowed = new Set<string>([
            join(SOURCES_ROOT, 'sync', 'api', 'capabilities', 'serverFeaturesClient.ts'),
            // The snapshot cache identifies persisted responses and never fetches them.
            join(SOURCES_ROOT, 'sync', 'api', 'capabilities', 'serverFeaturesSnapshotCache.ts'),
            // Canonical HTTP owners classify this path for compatibility and
            // retry behavior; they do not initiate feature probes.
            join(SOURCES_ROOT, 'sync', 'http', 'client.ts'),
            join(SOURCES_ROOT, 'sync', 'runtime', 'connectivity', 'serverReachabilityRuntimeFetch.ts'),
            // Sign-in asks the address a Home reports on the very connection its proof goes to, never from a snapshot.
            join(SOURCES_ROOT, 'auth', 'flows', 'challenge.ts'),
            // Embedded Sync restricts which app requests may leave its scope.
            join(SOURCES_ROOT, 'sync', 'syncEngine.ts'),
            // These boundary fixtures serve the feature response to the real client.
            join(SOURCES_ROOT, 'auth', 'providers', 'github', 'test', 'oauthReturnHarness.ts'),
            join(SOURCES_ROOT, 'sync', 'accountChangeCatchUpTestFixture.ts'),
            join(SOURCES_ROOT, 'sync', 'api', 'machines', 'managedMachineOrigination.account.composed.fixture.ts'),
            join(SOURCES_ROOT, 'demoMode', 'runtime', 'demoBoot.ts'),
        ]);

        const files = listSourceFiles(SOURCES_ROOT);
        const offenders: string[] = [];
        for (const file of files) {
            const content = readFileSync(file, 'utf8');
            if (/['"]\/v1\/features['"]/u.test(content) && !allowed.has(file)) {
                offenders.push(file);
            }
        }

        expect(offenders).toEqual([]);
    });
});
