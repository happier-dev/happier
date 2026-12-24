import { vi } from 'vitest';

const platformFetch = globalThis.fetch;

/**
 * Import for its effect. The host's bundled Undici answers from the test's stubbed `fetch`, reaches a fixture server on
 * this machine, and refuses every other address: a forgotten stub never sends a sign-in to a vendor.
 */
vi.mock('undici/index.js', async importOriginal => {
    const runtime = await importOriginal<typeof import('undici')>();
    const fetch = async (...args: Parameters<typeof globalThis.fetch>) => {
        if (globalThis.fetch !== platformFetch) return await globalThis.fetch(...args);
        const { hostname } = new URL(args[0] instanceof Request ? args[0].url : args[0]);
        if (!/^127\.|^localhost$|^\[::1\]$/u.test(hostname)) throw new Error(`Test tried to reach ${hostname}`);
        return await runtime.fetch(...args as unknown as Parameters<typeof runtime.fetch>);
    };
    return { ...runtime, fetch };
});
