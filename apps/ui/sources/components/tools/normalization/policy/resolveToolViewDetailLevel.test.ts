import { describe, expect, it } from 'vitest';
import { resolveToolViewDetailLevel } from './resolveToolViewDetailLevel';

describe('resolveToolViewDetailLevel', () => {
    it('prefers per-tool overrides when present', () => {
        const level = resolveToolViewDetailLevel({
            toolName: 'Bash',
            toolInput: {},
            detailLevelDefault: 'summary',
            detailLevelDefaultLocalControl: 'title',
            detailLevelByToolName: { Bash: 'full' },
        });

        expect(level).toBe('full');
    });

    it('supports compact per-tool overrides', () => {
        const level = resolveToolViewDetailLevel({
            toolName: 'Bash',
            toolInput: {},
            detailLevelDefault: 'summary',
            detailLevelDefaultLocalControl: 'title',
            detailLevelByToolName: { Bash: 'compact' as any },
        });

        expect(level).toBe('compact');
    });

    it('ignores invalid per-tool overrides and falls back to defaults', () => {
        const level = resolveToolViewDetailLevel({
            toolName: 'Bash',
            toolInput: {},
            detailLevelDefault: 'summary',
            detailLevelDefaultLocalControl: 'title',
            detailLevelByToolName: { Bash: 'invalid' as never },
        });

        expect(level).toBe('summary');
    });

    it('falls back to the local-control default when sessionMode=local_control', () => {
        const level = resolveToolViewDetailLevel({
            toolName: 'Read',
            toolInput: { _happier: { sessionMode: 'local_control' } },
            detailLevelDefault: 'summary',
            detailLevelDefaultLocalControl: 'compact' as any,
            detailLevelByToolName: {},
        });

        expect(level).toBe('compact');
    });

    it('treats legacy V2 _happy.sessionMode as local-control', () => {
        const level = resolveToolViewDetailLevel({
            toolName: 'Read',
            toolInput: { _happy: { sessionMode: 'local_control' } },
            detailLevelDefault: 'summary',
            detailLevelDefaultLocalControl: 'compact' as any,
            detailLevelByToolName: {},
        });

        expect(level).toBe('compact');
    });

    it('prefers _happier.sessionMode over legacy _happy.sessionMode when both are present', () => {
        const level = resolveToolViewDetailLevel({
            toolName: 'Read',
            toolInput: {
                _happier: { sessionMode: 'assistant_control' },
                _happy: { sessionMode: 'local_control' },
            },
            detailLevelDefault: 'summary',
            detailLevelDefaultLocalControl: 'title',
            detailLevelByToolName: {},
        });

        expect(level).toBe('summary');
    });

    it('falls back to the global default otherwise', () => {
        const level = resolveToolViewDetailLevel({
            toolName: 'Edit',
            toolInput: {},
            detailLevelDefault: 'summary',
            detailLevelDefaultLocalControl: 'title',
            detailLevelByToolName: {},
        });

        expect(level).toBe('summary');
    });

    it('keeps the output of a shell command the user ran visible unless Bash is overridden', () => {
        const resolve = (detailLevelDefault: 'compact' | 'full', override?: 'title') => resolveToolViewDetailLevel({
            toolName: 'Bash',
            toolInput: { _happier: { userShell: true } },
            detailLevelDefault,
            detailLevelDefaultLocalControl: 'title',
            detailLevelByToolName: override ? { Bash: override } : {},
        });

        expect(resolve('compact')).toBe('summary');
        expect(resolve('full')).toBe('full');
        expect(resolve('compact', 'title')).toBe('title');
    });
});
