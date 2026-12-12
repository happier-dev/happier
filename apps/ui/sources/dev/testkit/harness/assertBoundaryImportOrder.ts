import type { EvaluatedModules } from 'vitest';

// Vitest retains external SDK namespaces across resetModules, so their recorded
// provenance must survive the reload of this testkit module too. Exact-object
// membership still rejects a newly loaded namespace that bypassed the boundary.
const boundaryOriginalsKey = Symbol.for('happier.testkit.boundaryImportOriginals');
const runtime = globalThis as typeof globalThis & { [boundaryOriginalsKey]?: WeakSet<object> };
const boundaryOriginals = runtime[boundaryOriginalsKey] ??= new WeakSet<object>();

/** Preserve importOriginal provenance when Vitest evicts a re-registered mock. */
export function recordBoundaryImportOriginal(module: object): void {
    boundaryOriginals.add(module);
}

/** Inspect the worker's evaluated modules without loading a live transport. */
export function getVitestEvaluatedModules(installer: string): EvaluatedModules {
    const modules = (globalThis as {
        __vitest_worker__?: { evaluatedModules?: EvaluatedModules };
    }).__vitest_worker__?.evaluatedModules;
    if (!modules) {
        throw new Error(`[testkit] ${installer} cannot verify import order: Vitest's evaluated module graph is unavailable`);
    }
    return modules;
}

/** Refuse a late doMock: it cannot repair references held by earlier consumers. */
export function assertBoundaryImportOrder(installer: string, modules: readonly string[]): void {
    for (const [id, entry] of getVitestEvaluatedModules(installer).idToModuleMap) {
        if (id.startsWith('mock:') || !entry.exports) continue;
        const normalizedId = id.replaceAll('\\', '/');
        const module = modules.find(target => target.startsWith('@/')
            ? normalizedId.endsWith(`/sources/${target.slice(2)}.ts`)
            : normalizedId.includes(`/node_modules/${target}/`));
        if (!module) continue;
        // Record the actual namespace, rather than the transient mock cache:
        // doMock evicts that cache on the next import, but existing consumers
        // retain their valid, call-time delegate. New real namespaces after
        // resetModules still require their own correctly installed boundary.
        if (typeof entry.exports === 'object' && boundaryOriginals.has(entry.exports)) continue;
        throw new Error(
            `[testkit] ${installer}: ${module} was imported before boundary installation. `
            + 'Install the boundary before loading screens or runtime consumers; use a dynamic import after installation. '
            + 'A late vi.doMock leaves earlier consumers bound to the real, disconnected transport.',
            { cause: { importers: [...entry.importers] } },
        );
    }
}
