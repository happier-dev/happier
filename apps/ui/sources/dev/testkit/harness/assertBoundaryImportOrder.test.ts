import { afterEach, describe, expect, it, vi } from 'vitest';
import { assertBoundaryImportOrder, recordBoundaryImportOriginal } from './assertBoundaryImportOrder';

// Vitest's module cache is the external runner boundary inspected by this adapter.
const cache = (globalThis as typeof globalThis & {
    __vitest_worker__?: { moduleCache?: Map<string, { exports?: unknown }> };
}).__vitest_worker__?.moduleCache;
const moduleId = '/node_modules/testkit-import-order-fixture/index.js';
const sdkName = 'testkit-import-order-fixture';

afterEach(() => { cache?.delete(moduleId); });

describe('boundary import provenance', () => {
    it('retains a recorded SDK namespace when the runner reloads source modules', async () => {
        if (!cache) throw new Error('Vitest module cache unavailable');
        const namespace = {};
        recordBoundaryImportOriginal(namespace);
        vi.resetModules();
        // A retained mock re-publishes its original external namespace after reset.
        cache.set(moduleId, { exports: namespace });
        const reloaded = await import('./assertBoundaryImportOrder');
        expect(() => reloaded.assertBoundaryImportOrder('fixture', [sdkName])).not.toThrow();
    });

    it('refuses an unrecorded real namespace even after another namespace was admitted', () => {
        if (!cache) throw new Error('Vitest module cache unavailable');
        recordBoundaryImportOriginal({});
        cache.set(moduleId, { exports: {} });
        expect(() => assertBoundaryImportOrder('fixture', [sdkName])).toThrow('was imported before boundary installation');
    });
});
