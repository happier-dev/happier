import { describe, expect, it, vi } from 'vitest';

import { parseSessionSlashCommand } from './parseSessionSlashCommand';

// Pass-through observer (not a stub): the real catalog answers every call. It counts how often
// the whole Action catalog is enumerated, which is the work this parser must not do for plain prompts.
const catalogReads = vi.hoisted(() => ({ count: 0 }));
vi.mock('@happier-dev/protocol/actions/actionSpecs', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@happier-dev/protocol/actions/actionSpecs')>();
    return { ...actual, listActionSpecs: () => { catalogReads.count += 1; return actual.listActionSpecs(); } };
});

describe('parseSessionSlashCommand', () => {
    it('reads no Action catalog for a prompt without a slash command', async () => {
        vi.resetModules();
        catalogReads.count = 0;
        const fresh = await import('./parseSessionSlashCommand');
        expect(fresh.parseSessionSlashCommand('Reply only READY.')).toBeNull();
        expect(fresh.parseSessionSlashCommand('   hello /h.runs')).toBeNull();
        expect(catalogReads.count).toBe(0);
        expect(fresh.parseSessionSlashCommand('/h.runs')).toEqual({ kind: 'action', actionId: 'execution.run.list', rest: '' });
        expect(fresh.parseSessionSlashCommand('/h.plan next')).toEqual({ kind: 'action', actionId: 'subagents.plan.start', rest: 'next' });
        expect(catalogReads.count).toBe(1);
    });

    it('returns null for non-slash input', () => {
        expect(parseSessionSlashCommand('hello')).toBeNull();
        expect(parseSessionSlashCommand('   hello')).toBeNull();
    });

    it('does not intercept /clear (it should be forwarded to the daemon as a normal message)', () => {
        expect(parseSessionSlashCommand('/clear')).toBeNull();
        expect(parseSessionSlashCommand(' /clear ')).toBeNull();
    });

    it('parses /h.plan and /h.delegate into their start actions when registered in the protocol action spec', () => {
        expect(parseSessionSlashCommand('/h.plan make a plan')).toEqual({
            kind: 'action',
            actionId: 'subagents.plan.start',
            rest: 'make a plan',
        });
        expect(parseSessionSlashCommand('/h.delegate do it')).toEqual({
            kind: 'action',
            actionId: 'subagents.delegate.start',
            rest: 'do it',
        });
    });

    it('returns null for unknown /h.* tokens', () => {
        expect(parseSessionSlashCommand('/h.unknown test')).toBeNull();
    });

    it('parses /h.voice.reset as a client-only voice reset action', () => {
        expect(parseSessionSlashCommand('/h.voice.reset')).toEqual({ kind: 'action', actionId: 'ui.voice_global.reset', rest: '' });
        expect(parseSessionSlashCommand(' /h.voice.reset  ')).toEqual({ kind: 'action', actionId: 'ui.voice_global.reset', rest: '' });
    });

    it('parses /h.runs as an execution run list action', () => {
        expect(parseSessionSlashCommand('/h.runs')).toEqual({ kind: 'action', actionId: 'execution.run.list', rest: '' });
        expect(parseSessionSlashCommand(' /h.runs ')).toEqual({ kind: 'action', actionId: 'execution.run.list', rest: '' });
    });

    it('parses /pet and /h.pet as pet chooser actions', () => {
        expect(parseSessionSlashCommand('/pet')).toEqual({ kind: 'action', actionId: 'ui.pet.choose', rest: '' });
        expect(parseSessionSlashCommand(' /h.pet  ')).toEqual({ kind: 'action', actionId: 'ui.pet.choose', rest: '' });
    });
});
