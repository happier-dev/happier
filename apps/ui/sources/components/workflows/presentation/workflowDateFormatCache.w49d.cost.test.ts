import { afterEach, describe, expect, it, vi } from 'vitest';

import { formatCachedDateTime, getCachedDateTimeFormat } from './workflowDateFormatCache';

const originalDateTimeFormat = Intl.DateTimeFormat;

afterEach(() => {
    Object.defineProperty(Intl, 'DateTimeFormat', {
        configurable: true,
        writable: true,
        value: originalDateTimeFormat,
    });
    vi.restoreAllMocks();
});

describe('W49-D: workflowDateFormatCache Hermes-guarded Intl cache cost contract', () => {
    it('constructs at most 1 Intl.DateTimeFormat across 200 calls with equal locale/options', () => {
        let constructed = 0;
        const TrackedCtor = function (
            this: Intl.DateTimeFormat,
            locales?: Intl.LocalesArgument,
            options?: Intl.DateTimeFormatOptions,
        ) {
            constructed += 1;
            return new originalDateTimeFormat(locales, options);
        } as unknown as typeof Intl.DateTimeFormat;

        Object.defineProperty(Intl, 'DateTimeFormat', {
            configurable: true,
            writable: true,
            value: TrackedCtor,
        });

        const baseMs = Date.UTC(2026, 9, 15, 14, 30, 0);
        const first = formatCachedDateTime(baseMs, 'en-US', { month: 'short', day: 'numeric' });
        for (let i = 0; i < 199; i += 1) {
            const out = formatCachedDateTime(baseMs + i * 60_000, 'en-US', { day: 'numeric', month: 'short' });
            expect(out.length).toBeGreaterThan(0);
        }

        expect(first.length).toBeGreaterThan(0);
        expect(constructed).toBe(1);
    });

    it('invalidates cache when Intl.DateTimeFormat constructor identity changes and falls back safely when non-function (Hermes guard)', () => {
        let ctorACalls = 0;
        const CtorA = function (
            this: Intl.DateTimeFormat,
            locales?: Intl.LocalesArgument,
            options?: Intl.DateTimeFormatOptions,
        ) {
            ctorACalls += 1;
            return new originalDateTimeFormat(locales, options);
        } as unknown as typeof Intl.DateTimeFormat;

        let ctorBCalls = 0;
        const CtorB = function (
            this: Intl.DateTimeFormat,
            locales?: Intl.LocalesArgument,
            options?: Intl.DateTimeFormatOptions,
        ) {
            ctorBCalls += 1;
            return new originalDateTimeFormat(locales, options);
        } as unknown as typeof Intl.DateTimeFormat;

        Object.defineProperty(Intl, 'DateTimeFormat', { configurable: true, writable: true, value: CtorA });
        expect(getCachedDateTimeFormat('en-US', { dateStyle: 'medium' })).not.toBeNull();
        expect(getCachedDateTimeFormat('en-US', { dateStyle: 'medium' })).not.toBeNull();
        expect(ctorACalls).toBe(1);

        // Constructor identity swap MUST clear stale cached formatter
        Object.defineProperty(Intl, 'DateTimeFormat', { configurable: true, writable: true, value: CtorB });
        expect(getCachedDateTimeFormat('en-US', { dateStyle: 'medium' })).not.toBeNull();
        expect(ctorBCalls).toBe(1);

        // Non-function Intl.DateTimeFormat (Hermes minimal build) MUST return null and fallback cleanly
        Object.defineProperty(Intl, 'DateTimeFormat', { configurable: true, writable: true, value: undefined });
        expect(getCachedDateTimeFormat('en-US', { dateStyle: 'medium' })).toBeNull();
        const fallback = formatCachedDateTime(Date.UTC(2026, 9, 15, 14, 30, 0));
        expect(typeof fallback).toBe('string');
        expect(fallback.length).toBeGreaterThan(0);
    });
});
