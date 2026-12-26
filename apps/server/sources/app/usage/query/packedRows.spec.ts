import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { PackedRows } from './packedRows';

describe('PackedRows', () => {
    it('replays wide rows within the memory of their fields', () => {
        setFlagsFromString('--expose_gc');
        const collect = runInNewContext('gc') as () => void;
        const fields = Array.from({ length: 42 }, (_, index) => `field-${index}`);
        const row = (index: number) => Object.fromEntries(fields.map((field, at) => [field, at + index]));
        const packed = new PackedRows<ReturnType<typeof row>>();
        for (let index = 0; index < 20_000; index++) packed.add(row(index));
        collect();
        const before = process.memoryUsage().heapUsed;
        const replay = Array.from({ length: packed.length }, (_, index) => packed.read(index));
        collect();
        const bytesPerRow = (process.memoryUsage().heapUsed - before) / replay.length;
        expect(replay[19_999]).toEqual(row(19_999));
        expect(bytesPerRow).toBeLessThan(650);
    });

    it('shares one stored shape across independently varying Session and native conversation identities', () => {
        const rows = Array.from({ length: 64 }, (_, index) => ({
            id: `row-${index}`,
            sessionId: `session-${index % 8}`,
            accountingEvidence: {
                subject: { nativeSessionKey: `native-${Math.floor(index / 8)}`, linkedSessionId: `session-${index % 8}`, sourceRootKey: 'root' },
                accounting: { nativeSessionId: `agent-session-${Math.floor(index / 8)}`, path: 'native' },
            },
            metadata: { usageSum: { records: 6, replyKeys: `replies-${index}` } },
        }));
        const packed = new PackedRows<(typeof rows)[number]>();
        for (const row of rows) packed.add(row);

        expect(packed['shapeIndex'].size).toBe(1);
        expect(Array.from({ length: packed.length }, (_, index) => packed.read(index))).toEqual(rows);
    });
});
