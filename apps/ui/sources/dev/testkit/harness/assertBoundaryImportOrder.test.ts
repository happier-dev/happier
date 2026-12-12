import { afterEach, describe, expect, it, vi } from 'vitest';
import { assertBoundaryImportOrder, getVitestEvaluatedModules, recordBoundaryImportOriginal } from './assertBoundaryImportOrder';

const moduleId = '/node_modules/testkit-import-order-fixture/index.js';
const sdkName = 'testkit-import-order-fixture';

afterEach(() => {
    const modules = getVitestEvaluatedModules('fixture');
    const fixture = modules.getModuleById(moduleId);
    if (fixture) modules.removeModule(fixture);
});

describe('boundary import provenance', () => {
    it('retains a recorded SDK namespace when the runner reloads source modules', async () => {
        const namespace = {};
        recordBoundaryImportOriginal(namespace);
        vi.resetModules();
        // A retained mock re-publishes its original external namespace after reset.
        getVitestEvaluatedModules('fixture').ensureModule(moduleId, moduleId).exports = namespace;
        const reloaded = await import('./assertBoundaryImportOrder');
        expect(() => reloaded.assertBoundaryImportOrder('fixture', [sdkName])).not.toThrow();
    });

    it('refuses an unrecorded real namespace even after another namespace was admitted', () => {
        recordBoundaryImportOriginal({});
        getVitestEvaluatedModules('fixture').ensureModule(moduleId, moduleId).exports = {};
        expect(() => assertBoundaryImportOrder('fixture', [sdkName])).toThrow('was imported before boundary installation');
    });
});
