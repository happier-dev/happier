import { describe, expect, it } from 'vitest';
import { sortItemsByBackendTargetKeyOrder, mergeBackendTargetKeyOrder } from './backendTargetOrdering';

describe('backend target ordering', () => {
    it('sorts listed keys first, ignoring duplicate and absent keys, without mutating inputs', () => {
        const items = ['agent:claude', 'agent:gemini', 'agent:codex', 'acpBackend:review'];
        expect(sortItemsByBackendTargetKeyOrder(items, ['agent:codex', 'agent:codex', 'agent:missing'], (key) => key))
            .toEqual(['agent:codex', 'agent:claude', 'agent:gemini', 'acpBackend:review']);
        expect(items[0]).toBe('agent:claude');
    });

    it('persists a dragged subset without losing hidden or configured backend keys', () => {
        expect(mergeBackendTargetKeyOrder(['agent:claude', 'acpBackend:review', 'agent:kiro', 'agent:codex'], ['agent:codex', 'agent:claude']))
            .toEqual(['agent:codex', 'acpBackend:review', 'agent:kiro', 'agent:claude']);
        expect(mergeBackendTargetKeyOrder([], ['agent:codex', 'agent:claude']))
            .toEqual(['agent:codex', 'agent:claude']);
    });
});
