import { describe, expect, it, vi } from 'vitest';
import { buildMachineServiceLogIndex, recordMachineServiceLogPageChunk } from './machineServiceLogIndex';

const project = `happier-${'2465b043f150a6ed'.repeat(4)}`;

function page(text: string) {
    return { kind: 'page' as const, page: { sourceRevision: 'source', text, nextCursor: null, truncated: false } };
}

describe('buildMachineServiceLogIndex', () => {
    it('names Compose resources by their service, volume or network, not by Happier\'s project identifier', () => {
        const projection = buildMachineServiceLogIndex({
            sourceKey: 'deployment-step',
            first: page([
                ` Volume ${project}_postgres-data Creating`,
                ` Network ${project}_default Created`,
                ` Container ${project}-database-1 Started`,
                `${project}-web-1  | listening on :8080`,
            ].join('\n')),
        });
        if (projection.kind !== 'index') throw new Error(`expected an index, got ${projection.kind}`);
        expect(projection.index.lines.map((line) => line.plainText)).toEqual([
            ' Volume postgres-data Creating',
            ' Network default Created',
            ' Container database-1 Started',
            'web-1  | listening on :8080',
        ]);
    });

    it('keeps every other identifier as the program wrote it', () => {
        const digest = 'postgres:17@sha256:6f7593c161689b6b02c78668b314af7da8811b592c5519108c0123456789abcd';
        const projection = buildMachineServiceLogIndex({ sourceKey: 'service', first: page(`pulled ${digest}\nhappier-cli 0.3.0`) });
        if (projection.kind !== 'index') throw new Error(`expected an index, got ${projection.kind}`);
        expect(projection.index.lines.map((line) => line.plainText)).toEqual([`pulled ${digest}`, 'happier-cli 0.3.0']);
    });

    it('strips Compose prefixes incrementally in O(delta) without rescanning prior chunks, including split boundary prefixes', () => {
        const prefix = `${project}-`;
        const splitAt = 25;
        const firstText = Array.from({ length: 200 }, (_, i) => `${prefix}web-1 | boot line ${i}\n`).join('') + prefix.slice(0, splitAt);
        const firstPage = { kind: 'page' as const, page: { sourceRevision: 'stream', text: firstText, nextCursor: { sourceRevision: 'stream', token: '1' }, truncated: false } };
        const initial = buildMachineServiceLogIndex({ sourceKey: 'stream-step', first: firstPage });
        if (initial.kind !== 'index') throw new Error(`expected an index, got ${initial.kind}`);

        const delta = `${prefix.slice(splitAt)}api-1 | ready\n`;
        const followedPage = { kind: 'page' as const, page: { sourceRevision: 'stream', text: delta, nextCursor: { sourceRevision: 'stream', token: '2' }, truncated: false } };
        const replaceSpy = vi.spyOn(String.prototype, 'replace');
        try {
            const next = buildMachineServiceLogIndex({
                sourceKey: 'stream-step',
                first: firstPage,
                followed: followedPage,
                baseline: initial.index,
                continues: true,
            });
            if (next.kind !== 'index') throw new Error(`expected an index, got ${next.kind}`);
            expect(next.index.lines.at(-1)?.plainText).toBe('api-1 | ready');
            expect(next.index.lines).toHaveLength(201);
            // Incremental strip must not pass the full accumulated buffer to String.prototype.replace.
            const maxReplacedLength = replaceSpy.mock.instances.reduce<number>(
                (max, instance) => Math.max(max, String(instance).length),
                0,
            );
            expect(maxReplacedLength).toBeLessThanOrEqual(delta.length + 72);
        } finally {
            replaceSpy.mockRestore();
        }
    });

    it('streams recorded resource chunks incrementally without rescanning earlier chunks', () => {
        const prefix = `${project}-`;
        let currentPage = { sourceRevision: 'live', text: `${prefix}web-1 | line 0\n`, nextCursor: null, truncated: false };
        recordMachineServiceLogPageChunk(currentPage, undefined, currentPage.text);
        let projection = buildMachineServiceLogIndex({ sourceKey: 'live-step', first: { kind: 'page', page: currentPage } });
        if (projection.kind !== 'index') throw new Error(`expected an index, got ${projection.kind}`);

        for (let i = 1; i <= 50; i++) {
            const chunk = `${prefix}web-1 | line ${i}\n`;
            const nextPage = { ...currentPage, text: currentPage.text + chunk };
            recordMachineServiceLogPageChunk(nextPage, currentPage, chunk);
            currentPage = nextPage;
            const next = buildMachineServiceLogIndex({
                sourceKey: 'live-step',
                first: { kind: 'page', page: currentPage },
                baseline: projection.index,
            });
            if (next.kind !== 'index') throw new Error(`expected an index, got ${next.kind}`);
            projection = next;
        }
        const finalChunk = `${prefix}web-1 | final\n`;
        const finalPage = { ...currentPage, text: currentPage.text + finalChunk };
        recordMachineServiceLogPageChunk(finalPage, currentPage, finalChunk);
        const replaceSpy = vi.spyOn(String.prototype, 'replace');
        try {
            const final = buildMachineServiceLogIndex({
                sourceKey: 'live-step',
                first: { kind: 'page', page: finalPage },
                baseline: projection.index,
            });
            if (final.kind !== 'index') throw new Error(`expected an index, got ${final.kind}`);
            expect(final.index.lines).toHaveLength(52);
            expect(final.index.lines.at(-1)?.plainText).toBe('web-1 | final');
            const maxReplacedLength = replaceSpy.mock.instances.reduce<number>(
                (max, instance) => Math.max(max, String(instance).length),
                0,
            );
            expect(maxReplacedLength).toBeLessThanOrEqual(finalChunk.length + 72);
        } finally {
            replaceSpy.mockRestore();
        }
    });
});
