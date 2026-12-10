import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const ts = require("typescript") as typeof import("typescript");

const REPO_ROOT = path.resolve(__dirname, "../../../../..");
const ACTION_SPECS_FILE = path.join(REPO_ROOT, "packages/protocol/src/actions/actionSpecs.ts");
const FRONT_DOOR_FILE = path.join(REPO_ROOT, "apps/ui/sources/sync/ops/actions/frontDoorRuntimeActionExecutor.ts");

const resolveCache = new Map<string, string | null>();
const edgesCache = new Map<string, readonly string[]>();

function resolveSpecifier(fromFile: string, specifier: string): string | null {
    const key = `${fromFile}\0${specifier}`;
    if (resolveCache.has(key)) return resolveCache.get(key) ?? null;

    let base: string | null = null;
    if (specifier.startsWith("@/")) {
        base = path.join(REPO_ROOT, "apps/ui/sources", specifier.slice(2));
    } else if (specifier.startsWith("@happier-dev/protocol/")) {
        base = path.join(REPO_ROOT, "packages/protocol/src", specifier.slice("@happier-dev/protocol/".length));
    } else if (specifier === "@happier-dev/protocol") {
        base = path.join(REPO_ROOT, "packages/protocol/src/index.ts");
    } else if (specifier.startsWith(".")) {
        base = path.resolve(path.dirname(fromFile), specifier);
    } else {
        resolveCache.set(key, null);
        return null;
    }

    const candidates = [
        base,
        `${base}.ts`,
        `${base}.tsx`,
        `${base}.js`,
        `${base}.mjs`,
        `${base}.web.ts`,
        `${base}.web.tsx`,
        path.join(base, "index.ts"),
        path.join(base, "index.tsx"),
        path.join(base, "index.js"),
    ];
    if (base.endsWith(".js")) {
        candidates.unshift(`${base.slice(0, -3)}.ts`, `${base.slice(0, -3)}.tsx`);
    }

    for (const candidate of candidates) {
        try {
            if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
                resolveCache.set(key, candidate);
                return candidate;
            }
        } catch {
            // ignore inaccessible paths
        }
    }
    resolveCache.set(key, null);
    return null;
}

function readStaticValueImportTargets(filePath: string): readonly string[] {
    const cached = edgesCache.get(filePath);
    if (cached) return cached;

    const src = fs.readFileSync(filePath, "utf8");
    const sf = ts.createSourceFile(
        filePath,
        src,
        ts.ScriptTarget.Latest,
        false,
        filePath.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
    );
    const out: string[] = [];
    for (const stmt of sf.statements) {
        if (ts.isImportDeclaration(stmt) && ts.isStringLiteral(stmt.moduleSpecifier)) {
            const clause = stmt.importClause;
            if (clause?.isTypeOnly) continue;
            if (clause) {
                let hasValue = Boolean(clause.name);
                if (clause.namedBindings) {
                    if (ts.isNamespaceImport(clause.namedBindings)) hasValue = true;
                    else if (
                        ts.isNamedImports(clause.namedBindings)
                        && clause.namedBindings.elements.some((el) => !el.isTypeOnly)
                    ) {
                        hasValue = true;
                    }
                }
                if (!hasValue) continue;
            }
            const resolved = resolveSpecifier(filePath, stmt.moduleSpecifier.text);
            if (resolved) out.push(resolved);
        } else if (ts.isExportDeclaration(stmt) && stmt.moduleSpecifier && ts.isStringLiteral(stmt.moduleSpecifier)) {
            if (stmt.isTypeOnly) continue;
            const resolved = resolveSpecifier(filePath, stmt.moduleSpecifier.text);
            if (resolved) out.push(resolved);
        }
    }
    edgesCache.set(filePath, out);
    return out;
}

function walkStaticGraph(entryRelPath: string): Readonly<{
    moduleCount: number;
    hasActionSpecs: boolean;
    hasFrontDoor: boolean;
}> {
    const entryFull = path.join(REPO_ROOT, entryRelPath);
    const visited = new Set<string>([entryFull]);
    const stack = [entryFull];
    let hasActionSpecs = false;
    let hasFrontDoor = false;
    while (stack.length > 0) {
        const cur = stack.pop()!;
        if (cur === ACTION_SPECS_FILE) hasActionSpecs = true;
        if (cur === FRONT_DOOR_FILE) hasFrontDoor = true;
        for (const next of readStaticValueImportTargets(cur)) {
            if (!visited.has(next)) {
                visited.add(next);
                stack.push(next);
            }
        }
    }
    return { moduleCount: visited.size, hasActionSpecs, hasFrontDoor };
}

const LEAF_ACTION_SPEC_CUTS = [
    "apps/ui/sources/sync/runtime/files/requestSaveFile.ts",
    "apps/ui/sources/sync/ops/promptLibrary/sessionInstructions.ts",
] as const;

const LAZY_FRONT_DOOR_CUTS = [
    "apps/ui/sources/sync/runtime/files/requestSaveFile.ts",
    "apps/ui/sources/sync/ops/promptLibrary/sessionInstructions.ts",
    "apps/ui/sources/sync/ops/relations/setSessionManager.ts",
    "apps/ui/sources/sync/ops/sessions/sessionExchangeActions.ts",
    "apps/ui/sources/sync/ops/sessions/sessionBotUndo.ts",
    "apps/ui/sources/utils/url/requestOpenExternalUrl.ts",
    "apps/ui/sources/sync/ops/friends.ts",
    "apps/ui/sources/sync/domains/permissions/permissionModeApply.ts",
    "apps/ui/sources/sync/domains/capabilities/session/sessionCapabilitiesQuery.ts",
    "apps/ui/sources/components/workflows/editor/useWorkflowSessionBinding.ts",
    "apps/ui/sources/components/plugins/surfaces/pluginSurfaceOpenDeployment.ts",
    "apps/ui/sources/components/sessions/pending/pendingActivationRequest.ts",
    "apps/ui/sources/components/projects/deployments/telemetryMetricSeries.ts",
    "apps/ui/sources/components/settings/usage/useUsageAppEnvironments.ts",
] as const;

describe("W74 Cold-Import Graph Cuts Cost Contracts", () => {
    it("leaf protocol action consumers do not eagerly import monolithic actionSpecs", () => {
        const leaks: string[] = [];
        for (const entry of LEAF_ACTION_SPEC_CUTS) {
            const g = walkStaticGraph(entry);
            if (g.hasActionSpecs) leaks.push(`${entry} (modules=${g.moduleCount})`);
        }
        expect(leaks).toEqual([]);
    });

    it("cold UI action adapters & leaf result consumers do not eagerly import frontDoorRuntimeActionExecutor", () => {
        const leaks: string[] = [];
        for (const entry of LAZY_FRONT_DOOR_CUTS) {
            const g = walkStaticGraph(entry);
            if (g.hasFrontDoor) leaks.push(`${entry} (modules=${g.moduleCount})`);
        }
        expect(leaks).toEqual([]);
    });
});
