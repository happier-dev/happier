import { describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { curateToolTraceFixturesFromJsonlLines } from './curateToolTraceFixtures';
import { loadToolTraceFixture } from '../normalization/fixtures.v1.testkit';
import { mergeToolTraceFixturesV1 } from './mergeToolTraceFixtures';

function readAllowlistKeys(filePath: string): string[] {
    const text = readFileSync(filePath, 'utf8');
    return text
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter((l) => l.length > 0 && !l.startsWith('#'))
        .sort();
}

function loadFixtureKeys(fixturePath: string): string[] {
    return Object.keys(loadToolTraceFixture(fixturePath).examples).sort();
}

const cliRoot = new URL('../../../../', import.meta.url);
const allowlistPath = fileURLToPath(new URL('scripts/tool-trace-fixtures.v1.allowlist.txt', cliRoot));
const fixturePath = fileURLToPath(new URL('src/agent/tools/normalization/__fixtures__/tool-trace-fixtures.v1.json', cliRoot));
const freshRead = {
    v: 2, ts: 1, direction: 'outbound', sessionId: 'refresh-session',
    source: { protocol: 'acp', agent: { pluginId: 'happier.agent.auggie', localId: 'auggie' } },
    kind: 'tool-call', payload: { name: 'Read', input: { file_path: '/fixture/new.txt' } },
};

describe('tool trace fixture allowlist', () => {
    it('refreshes a bundled bucket from qualified events and retains a legacy-only bucket', () => {
        const allowlistKeys = new Set(readAllowlistKeys(allowlistPath));
        const existing = loadToolTraceFixture(fixturePath);
        const unrelatedRead = { ...freshRead, source: { ...freshRead.source, agent: { ...freshRead.source.agent, pluginId: 'example.agent.auggie' } } };
        const next = curateToolTraceFixturesFromJsonlLines([freshRead, unrelatedRead].map(event => JSON.stringify(event)), { allowlistKeys });
        const refreshed = mergeToolTraceFixturesV1({ existing, next, allowlistKeys });
        expect(refreshed.examples['acp/auggie/tool-call/Read']).toEqual([freshRead]);
        expect(refreshed.examples['acp/auggie/tool-call/Edit']?.[0]?.v).toBe(1);
    });

    it('checks the key coverage of a refreshed V2 fixture', () => {
        const dir = mkdtempSync(path.join(tmpdir(), 'tool-trace-fixture-'));
        try {
            const file = path.join(dir, 'fixture.json');
            const key = 'acp/auggie/tool-call/Read';
            writeFileSync(file, JSON.stringify({ v: 2, generatedAt: 1, examples: { [key]: [freshRead] } }));
            expect(loadFixtureKeys(file)).toEqual([key]);
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });

    it('stays in sync with the committed fixture keys', () => {
        // Keep the allowlist and committed fixture consistent so `yarn tool:trace:fixtures:v1 --write`
        // is a deterministic update that doesn't accidentally expand/shrink coverage.
        const allowlistKeys = readAllowlistKeys(allowlistPath);
        const fixtureKeys = loadFixtureKeys(fixturePath);

        expect(allowlistKeys).toEqual(fixtureKeys);
    });
});
