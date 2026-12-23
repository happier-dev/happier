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

describe("W73 Cold-Import Graph Cuts Cost Contracts", () => {
    const actionSpecsLeafEntries = [
        "apps/ui/sources/components/approvals/promptDocApprovalModel.ts",
        "apps/ui/sources/components/settings/mcpServers/add/useMcpAddSuggestions.ts",
    ] as const;

    const frontDoorLazyEntries = [
        "apps/ui/sources/components/sessions/composer/sessionDraftAppendAction.ts",
        "apps/ui/sources/components/machines/security/machineUpdatesActions.ts",
        "apps/ui/sources/components/settings/teams/newMembers/useSourceSetupRequirementNames.ts",
        "apps/ui/sources/hooks/auth/usePairingSession.ts",
        "apps/ui/sources/components/projects/widgets/useProjectReadiness.ts",
        "apps/ui/sources/components/machines/security/network/networkActions.ts",
        "apps/ui/sources/components/projects/deployments/deploymentPreflightWarnings.ts",
        "apps/ui/sources/components/projects/deployments/useCatalogAppPreparation.ts",
        "apps/ui/sources/components/projects/deployments/deploymentActionOutcome.ts",
        "apps/ui/sources/components/machines/storage/copyStoragePath.ts",
        "apps/ui/sources/components/automations/editor/pluginEventAutomationWebhookEndpoint.ts",
    ] as const;

    it("leaf action-spec consumers do not eagerly pull monolithic actionSpecs.ts", () => {
        const leaks: string[] = [];
        for (const rel of actionSpecsLeafEntries) {
            const stats = walkStaticGraph(rel);
            if (stats.hasActionSpecs) {
                leaks.push(`${rel} (modules=${stats.moduleCount}, actionSpecs=true)`);
            }
        }
        expect(leaks).toEqual([]);
    });

    it("async action adapters and hooks do not eagerly pull frontDoorRuntimeActionExecutor.ts", () => {
        const leaks: string[] = [];
        for (const rel of frontDoorLazyEntries) {
            const stats = walkStaticGraph(rel);
            if (stats.hasFrontDoor) {
                leaks.push(`${rel} (modules=${stats.moduleCount}, frontDoor=true)`);
            }
        }
        expect(leaks).toEqual([]);
    });

    it("the Session Board loads the executor only when a button is pressed", () => {
        // It reads who owns the Session from the store, whose own graph reaches the executor.
        const board = path.join(REPO_ROOT, "apps/ui/sources/components/sessions/board/useSessionBoardHostActionBindings.ts");
        expect(readStaticValueImportTargets(board)).not.toContain(FRONT_DOOR_FILE);
    });
});
