import { describe, expect, it } from 'vitest';

import { omitNewSessionPromptLinkParams, readNewSessionRouteParams, readPromptLinkOffer } from './promptLinkParams';

describe('prompt link payload', () => {
    it('clears a previous chooser value when its picker returns an explicit empty selection', () => {
        expect(readNewSessionRouteParams(
            { machineId: 'earlier', directory: '/earlier', prompt: 'retain this offer' },
            { machineId: undefined, directory: null, directoryKind: 'managed' },
        )).toEqual({ directoryKind: 'managed', prompt: 'retain this offer' });
    });

    it('retains the selected Preset from a chooser without accepting the retired route operand', () => {
        expect(readNewSessionRouteParams(
            { presetId: 'earlier', prompt: 'retain this offer' },
            { presetId: ['saved-preset'], profileId: 'stale-profile' },
        )).toEqual({ presetId: 'saved-preset', prompt: 'retain this offer' });
    });

    it('preserves prompt whitespace and joining characters with offsets in the normalized preview', () => {
        const prompt = ' 👩\u200d💻\u200bक्\u200cष\ufeff\u2060✌️é ';
        expect(readPromptLinkOffer({ prompt, permissionMode: 'yolo' }, 'session')).toEqual({
            text: ' 👩\u200d💻क्\u200cष\u2060✌️é ',
            removedOffsets: [6, 10],
        });
    });

    it('uses the canonical keys on alias disagreement and keeps permission and arbitrary fields out', () => {
        const raw = { prompt: ' Hello ', engine: 'codex', model: 'canonical', modelId: 'legacy',
            repo: 'org/project', pr: '42', machineId: ['machine'], permissionMode: 'yolo', execute: '1' };
        expect(readNewSessionRouteParams(raw)).toEqual({
            prompt: ' Hello ', engine: 'codex', model: 'canonical', project: 'org/project', pr: '42', machineId: 'machine',
        });
        expect(readPromptLinkOffer(raw, 'session')).toEqual({ text: ' Hello ', removedOffsets: [] });
    });

    it('rejects malformed or empty prompt data', () => {
        expect(readPromptLinkOffer({ prompt: { text: 'hello' } }, 'newSession')).toBeNull();
        expect(readPromptLinkOffer({ prompt: [''] }, 'session')).toBeNull();
    });

    it('carries the existing serialized backend target and keeps a canonical engine ahead of it', () => {
        const backendTarget = JSON.stringify({ kind: 'backend', backendId: 'codex', configuredBackendId: 'work' });
        expect(readPromptLinkOffer({ prompt: 'hello', backendTarget }, 'newSession')?.engine).toBe(backendTarget);
        expect(readPromptLinkOffer({ prompt: 'hello', backendTarget, engine: 'claude' }, 'newSession')?.engine).toBe('claude');
        expect(omitNewSessionPromptLinkParams(readNewSessionRouteParams({
            prompt: 'hello', backendTarget, backendTargetKey: 'advisory', agent: 'codex', agentType: 'codex', draftId: 'draft',
        }))).toEqual({ draftId: 'draft' });
    });
});
