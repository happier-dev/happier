import { describe, expect, it, vi } from 'vitest';
import { ActionIdSchema } from '@happier-dev/protocol/actions/actionIds';
import {
    ChangeConfidenceSchema,
    ChangeEvidenceSourceSchema,
    FileChangeKindSchema,
    RepositoryCheckpointTurnMetadataSchema,
} from '@happier-dev/protocol/sessions/changes/schemas';

import { normalizeToolCallV2, normalizeToolResultV2 } from './index';
import { withUnrepresentedRaw } from './rawRetention';
import * as redactModule from '../redaction/redact';
import { derivePendingNormalizedToolChange } from '../diff/derivePendingNormalizedToolChange';

describe('W52-E Pillar 2 cost contracts: tool normalization, action observation, raw retention & diff extraction', () => {
    it('avoids ActionIdSchema.safeParse on non-Happier tool calls (Bash, Read, Edit, Write, Grep, Glob)', () => {
        const safeParseSpy = vi.spyOn(ActionIdSchema, 'safeParse');
        try {
            const source = { protocol: 'acp' as const, agent: { pluginId: 'happier.claude', localId: 'claude' } };
            for (let i = 0; i < 20; i += 1) {
                normalizeToolCallV2({ source, toolName: 'Bash', rawInput: { command: `echo ${i}` }, callId: `b-${i}` });
                normalizeToolCallV2({ source, toolName: 'Read', rawInput: { file_path: `/tmp/f${i}.ts` }, callId: `r-${i}` });
                normalizeToolCallV2({ source, toolName: 'Edit', rawInput: { file_path: `/tmp/f${i}.ts`, old_string: 'a', new_string: 'b' }, callId: `e-${i}` });
                normalizeToolCallV2({ source, toolName: 'Grep', rawInput: { pattern: 'foo' }, callId: `g-${i}` });
            }
            expect(safeParseSpy).toHaveBeenCalledTimes(0);
        } finally {
            safeParseSpy.mockRestore();
        }
    });

    it('avoids eager truncateDeep full-object clone when raw fields are already represented in canonical', () => {
        const truncateSpy = vi.spyOn(redactModule, 'truncateDeep');
        try {
            const bigStdout = 'line output\n'.repeat(500);
            const raw = {
                stdout: bigStdout,
                stderr: '',
                exit_code: 0,
                nested: { a: 1, b: 'two', list: ['x', 'y'] },
            };
            const canonical = {
                stdout: bigStdout,
                stderr: '',
                exit_code: 0,
                nested: { a: 1, b: 'two', list: ['x', 'y'] },
                _happier: { v: 3 },
            };

            const res = withUnrepresentedRaw(canonical, raw);
            expect(res).toBe(canonical);
            expect(truncateSpy).toHaveBeenCalledTimes(0);

            // Also works for primitive raw matching canonical slot
            const resStr = withUnrepresentedRaw({ stdout: bigStdout, _happier: { v: 3 } }, bigStdout);
            expect(resStr).not.toHaveProperty('_raw');
            expect(truncateSpy).toHaveBeenCalledTimes(0);
        } finally {
            truncateSpy.mockRestore();
        }
    });

    it('preserves exact _raw retention semantics on residual keys, truncation bounds, and deep arrays', () => {
        const longStr = 'x'.repeat(3_000);
        const withResidual = withUnrepresentedRaw(
            { stdout: longStr, _happier: { v: 3 } },
            { stdout: longStr, extra: 'y'.repeat(2_500) },
        );
        expect(withResidual._raw).toEqual({
            extra: `${'y'.repeat(2_000)}…(truncated 500 chars)`,
        });

        const diffArr = withUnrepresentedRaw(
            { items: [1, 2, 3], _happier: { v: 3 } },
            { items: [1, 2, 4] },
        );
        expect(diffArr._raw).toEqual({ items: [1, 2, 4] });

        const sameArr = withUnrepresentedRaw(
            { items: [1, 2, 3], _happier: { v: 3 } },
            { items: [1, 2, 3] },
        );
        expect(sameArr).not.toHaveProperty('_raw');
    });

    it('avoids Zod safeParse/parse calls per file in derivePendingNormalizedToolChange(Diff)', () => {
        const spies = [
            vi.spyOn(FileChangeKindSchema, 'safeParse'),
            vi.spyOn(FileChangeKindSchema, 'parse'),
            vi.spyOn(ChangeEvidenceSourceSchema, 'safeParse'),
            vi.spyOn(ChangeEvidenceSourceSchema, 'parse'),
            vi.spyOn(ChangeConfidenceSchema, 'safeParse'),
            vi.spyOn(ChangeConfidenceSchema, 'parse'),
            vi.spyOn(RepositoryCheckpointTurnMetadataSchema, 'safeParse'),
        ];
        try {
            const result = derivePendingNormalizedToolChange('Diff', {
                files: [
                    { file_path: 'src/a.ts', change_kind: 'modified', source: 'provider_tool', confidence: 'exact', unified_diff: '+a' },
                    { file_path: 'src/b.ts', change_kind: 'invalid_kind', source: 'bogus', confidence: 'nope', unified_diff: '+b' },
                ],
                _happier: { sessionId: 's1', turnId: 't1', provider: 'claude' },
            });
            expect(result).toMatchObject({
                kind: 'canonical-diff',
                files: [
                    { filePath: 'src/a.ts', changeKind: 'modified', source: 'provider_tool', confidence: 'exact' },
                    { filePath: 'src/b.ts', changeKind: undefined, source: undefined, confidence: undefined },
                ],
            });
            for (const spy of spies) {
                expect(spy).toHaveBeenCalledTimes(0);
            }
        } finally {
            for (const spy of spies) spy.mockRestore();
        }
    });

    it('preserves Bash tagged return-code extraction while fast-pathing untagged output', () => {
        const source = { protocol: 'acp' as const, agent: { pluginId: 'happier.claude', localId: 'claude' } };
        const plain = normalizeToolResultV2({
            source,
            rawToolName: 'Bash',
            canonicalToolName: 'Bash',
            rawOutput: { stdout: 'ok <not-a-closing-tag', exit_code: 0 },
        }) as Record<string, unknown>;
        expect(plain.stdout).toBe('ok <not-a-closing-tag');
        expect(plain.exit_code).toBe(0);

        const tagged = normalizeToolResultV2({
            source,
            rawToolName: 'Bash',
            canonicalToolName: 'Bash',
            rawOutput: '<return-code>2</return-code><output>\nboom\n</output>',
        }) as Record<string, unknown>;
        expect(tagged.exit_code).toBe(2);
        expect(tagged.stdout).toBe('boom');
    });
});
