import { describe, expect, it } from 'vitest';

import {
    normalizeConnectedServiceSelectionForRunStart,
    normalizeConnectedServiceSelectionInput,
} from './normalizeConnectedServiceSelectionInput.js';

const CODEX_SERVICE_KEY = 'happier.agent.codex/openai-codex';
const ANTHROPIC_SERVICE_KEY = 'happier.agent.claude/anthropic';
const EXTERNAL_SERVICE_KEY = 'com.acme.agent/novel-service';

describe('normalizeConnectedServiceSelectionInput', () => {
    it('treats undefined/empty array as no explicit selection (account default)', () => {
        expect(normalizeConnectedServiceSelectionInput(undefined)).toEqual({
            ok: true,
            bindings: undefined,
            defaultServiceIds: [],
        });
        expect(normalizeConnectedServiceSelectionInput([])).toEqual({
            ok: true,
            bindings: undefined,
            defaultServiceIds: [],
        });
    });

    it('normalizes the global "native" shorthand and canonical null to an explicit all-services opt-out', () => {
        expect(normalizeConnectedServiceSelectionInput('native')).toEqual({
            ok: true,
            bindings: null,
            defaultServiceIds: [],
        });
        expect(normalizeConnectedServiceSelectionInput(null)).toEqual({
            ok: true,
            bindings: null,
            defaultServiceIds: [],
        });
    });

    it('preserves explicit canonical empty bindings separately from omitted selection', () => {
        const native = { v: 2, bindingsByServiceId: {} };
        expect(normalizeConnectedServiceSelectionInput(native)).toEqual({ ok: true, bindings: native, defaultServiceIds: [] });
        expect(normalizeConnectedServiceSelectionForRunStart(native)).toEqual({ ok: true, bindings: native });
        expect(normalizeConnectedServiceSelectionInput(undefined)).toEqual({ ok: true, bindings: undefined, defaultServiceIds: [] });
    });

    it('represents a bare service id as an explicit per-service default (never dropped)', () => {
        // Root-cause fix (RO-F5): the bare token is the NAMED service asking for its account default —
        // it must be represented explicitly, not collapsed into whole-request absence.
        expect(normalizeConnectedServiceSelectionInput('openai-codex')).toEqual({
            ok: true,
            bindings: undefined,
            defaultServiceIds: [CODEX_SERVICE_KEY],
        });
    });

    it.each([
        { kind: 'profile', id: 'ops:west', field: 'profileId' },
        { kind: 'group', id: 'on-call', field: 'groupId' },
    ] as const)('normalizes a qualified CLI $kind through the Run and Review input reader', ({ kind, id, field }) => {
        expect(normalizeConnectedServiceSelectionInput(`cs:${CODEX_SERVICE_KEY}:${kind}:${id}`)).toEqual({
            ok: true, bindings: { v: 2, bindingsByServiceId: {
                [CODEX_SERVICE_KEY]: { source: 'connected', selection: kind, [field]: id },
            } }, defaultServiceIds: [],
        });
    });

    it('normalizes "<service>:<profileId>" to a profile binding', () => {
        const result = normalizeConnectedServiceSelectionInput('openai-codex:team');
        expect(result).toEqual({
            ok: true,
            bindings: {
                v: 2,
                bindingsByServiceId: {
                    [CODEX_SERVICE_KEY]: { source: 'connected', selection: 'profile', profileId: 'team' },
                },
            },
            defaultServiceIds: [],
        });
    });

    it('normalizes the explicit "<service>:profile:<profileId>" form', () => {
        const result = normalizeConnectedServiceSelectionInput('openai-codex:profile:team');
        expect(result.ok).toBe(true);
        expect(result.ok && result.bindings?.bindingsByServiceId[CODEX_SERVICE_KEY]).toEqual({
            source: 'connected',
            selection: 'profile',
            profileId: 'team',
        });
    });

    it('preserves colons inside a profile id for the explicit form (RO-F6)', () => {
        const result = normalizeConnectedServiceSelectionInput('openai-codex:profile:work:us');
        expect(result.ok).toBe(true);
        expect(result.ok && result.bindings?.bindingsByServiceId[CODEX_SERVICE_KEY]).toEqual({
            source: 'connected',
            selection: 'profile',
            profileId: 'work:us',
        });
    });

    it('preserves colons inside a profile id for the shorthand form (RO-F6)', () => {
        const result = normalizeConnectedServiceSelectionInput('openai-codex:work:us');
        expect(result.ok).toBe(true);
        expect(result.ok && result.bindings?.bindingsByServiceId[CODEX_SERVICE_KEY]).toEqual({
            source: 'connected',
            selection: 'profile',
            profileId: 'work:us',
        });
    });

    it('normalizes "<service>:group:<groupId>" to a group binding', () => {
        const result = normalizeConnectedServiceSelectionInput('openai-codex:group:happier');
        expect(result.ok).toBe(true);
        expect(result.ok && result.bindings?.bindingsByServiceId[CODEX_SERVICE_KEY]).toEqual({
            source: 'connected',
            selection: 'group',
            groupId: 'happier',
        });
    });

    it('keeps group ids strict — a colon in a group token is rejected (RO-F6)', () => {
        const result = normalizeConnectedServiceSelectionInput('openai-codex:group:bad:group');
        expect(result.ok).toBe(false);
        expect(result.ok === false && result.error).toMatch(/group id/i);
    });

    it('normalizes "<service>:native" to a native (opt-out) binding', () => {
        const result = normalizeConnectedServiceSelectionInput('openai-codex:native');
        expect(result.ok).toBe(true);
        expect(result.ok && result.bindings?.bindingsByServiceId[CODEX_SERVICE_KEY]).toEqual({ source: 'native' });
    });

    it('accepts an array of tokens across services', () => {
        const result = normalizeConnectedServiceSelectionInput(['openai-codex:group:happier', 'anthropic:work']);
        expect(result.ok).toBe(true);
        expect(result.ok && Object.keys(result.bindings?.bindingsByServiceId ?? {})).toEqual([CODEX_SERVICE_KEY, ANTHROPIC_SERVICE_KEY]);
        expect(result.ok && result.defaultServiceIds).toEqual([]);
    });

    it('represents a mixed bare + explicit selection without dropping the bare service (RO-F5)', () => {
        const result = normalizeConnectedServiceSelectionInput(['openai-codex', 'anthropic:work']);
        expect(result.ok).toBe(true);
        // anthropic is an explicit binding; openai-codex is represented as a per-service default.
        expect(result.ok && Object.keys(result.bindings?.bindingsByServiceId ?? {})).toEqual([ANTHROPIC_SERVICE_KEY]);
        expect(result.ok && result.defaultServiceIds).toEqual([CODEX_SERVICE_KEY]);
    });

    it('rejects a bare + explicit selection for the SAME service as a duplicate (RO-F5)', () => {
        const result = normalizeConnectedServiceSelectionInput(['openai-codex', 'openai-codex:group:happier']);
        expect(result.ok).toBe(false);
        expect(result.ok === false && result.error).toMatch(/Duplicate selection/);
    });

    it('accepts the full bindings object power form', () => {
        const input = {
            v: 1,
            bindingsByServiceId: {
                [CODEX_SERVICE_KEY]: { source: 'connected', selection: 'group', groupId: 'happier' },
            },
        };
        expect(normalizeConnectedServiceSelectionInput(input)).toEqual({
            ok: true,
            bindings: { ...input, v: 2 },
            defaultServiceIds: [],
        });
    });

    it('accepts a genuinely novel external qualified service without a bundled compatibility entry', () => {
        expect(normalizeConnectedServiceSelectionInput(`${EXTERNAL_SERVICE_KEY}:profile:team`)).toEqual({
            ok: true,
            bindings: {
                v: 2,
                bindingsByServiceId: {
                    [EXTERNAL_SERVICE_KEY]: { source: 'connected', selection: 'profile', profileId: 'team' },
                },
            },
            defaultServiceIds: [],
        });
    });

    it('rejects an unknown service id with a typed error naming the valid forms', () => {
        const result = normalizeConnectedServiceSelectionInput('not-a-service:team');
        expect(result.ok).toBe(false);
        expect(result.ok === false && result.error).toMatch(/Unknown connected service id/);
        expect(result.ok === false && result.error).toMatch(/<serviceId>:group:<groupId>/);
    });

    it('rejects a group form missing its group id', () => {
        const result = normalizeConnectedServiceSelectionInput('openai-codex:group');
        expect(result.ok).toBe(false);
        expect(result.ok === false && result.error).toMatch(/missing a group id/);
    });

    it('rejects a trailing-colon malformed string', () => {
        const result = normalizeConnectedServiceSelectionInput('openai-codex:');
        expect(result.ok).toBe(false);
    });

    it('rejects duplicate selections for the same service', () => {
        const result = normalizeConnectedServiceSelectionInput(['openai-codex:team', 'openai-codex:group:happier']);
        expect(result.ok).toBe(false);
        expect(result.ok === false && result.error).toMatch(/Duplicate selection/);
    });

    it('rejects a malformed object', () => {
        const result = normalizeConnectedServiceSelectionInput({ nope: true });
        expect(result.ok).toBe(false);
        expect(result.ok === false && result.error).toMatch(/Invalid connected-services object/);
    });
});

describe('normalizeConnectedServiceSelectionForRunStart (settings-less boundary policy)', () => {
    it('preserves the global native opt-out as canonical null', () => {
        expect(normalizeConnectedServiceSelectionForRunStart('native')).toEqual({
            ok: true,
            bindings: null,
        });
    });

    it('passes explicit-only selections through as canonical bindings', () => {
        const result = normalizeConnectedServiceSelectionForRunStart('openai-codex:group:happier');
        expect(result.ok).toBe(true);
        expect(result.ok && result.bindings?.bindingsByServiceId[CODEX_SERVICE_KEY]).toEqual({
            source: 'connected',
            selection: 'group',
            groupId: 'happier',
        });
    });

    it('defers a pure bare-default selection to downstream account defaulting (no bindings)', () => {
        const result = normalizeConnectedServiceSelectionForRunStart('openai-codex');
        expect(result).toEqual({ ok: true, bindings: undefined });
    });

    it('fails closed on a mixed bare-default + explicit selection instead of silently dropping the bare service (RO-F5)', () => {
        const result = normalizeConnectedServiceSelectionForRunStart(['openai-codex', 'anthropic:work']);
        expect(result.ok).toBe(false);
        expect(result.ok === false && result.error).toMatch(/cannot be combined/i);
        expect(result.ok === false && result.error).toMatch(/openai-codex/);
    });

    it('propagates a malformed selection error unchanged', () => {
        const result = normalizeConnectedServiceSelectionForRunStart('not-a-service:team');
        expect(result.ok).toBe(false);
        expect(result.ok === false && result.error).toMatch(/Unknown connected service id/);
    });
});
