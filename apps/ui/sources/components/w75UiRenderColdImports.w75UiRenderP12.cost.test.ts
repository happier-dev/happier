import * as fs from "node:fs";
import * as path from "node:path";
import * as ts from "typescript";
import { describe, expect, it } from "vitest";

const UI_ROOT = path.resolve(__dirname, "..");

function listValueImportSpecifiers(relPath: string): string[] {
    const full = path.join(UI_ROOT, relPath);
    const src = fs.readFileSync(full, "utf8");
    const sf = ts.createSourceFile(full, src, ts.ScriptTarget.Latest, false, relPath.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
    const specs: string[] = [];
    for (const st of sf.statements) {
        if (ts.isImportDeclaration(st) && st.moduleSpecifier && ts.isStringLiteral(st.moduleSpecifier)) {
            if (st.importClause?.isTypeOnly) continue;
            if (st.importClause?.namedBindings && ts.isNamedImports(st.importClause.namedBindings) && !st.importClause.name) {
                if (!st.importClause.namedBindings.elements.some((e) => !e.isTypeOnly)) continue;
            }
            specs.push(st.moduleSpecifier.text);
        } else if (ts.isExportDeclaration(st) && st.moduleSpecifier && ts.isStringLiteral(st.moduleSpecifier)) {
            if (st.isTypeOnly) continue;
            if (st.exportClause && ts.isNamedExports(st.exportClause) && !st.exportClause.elements.some((e) => !e.isTypeOnly)) continue;
            specs.push(st.moduleSpecifier.text);
        }
    }
    return specs;
}

const PLUGIN_UI_ROOT_CUT_FILES = [
    "components/sessions/transcript/UserMessageBubble.tsx",
    "modal/components/card/ModalCardBody.tsx",
    "components/ui/buttons/RoundButton.tsx",
    "components/ui/lists/ItemGroup.tsx",
    "components/sessions/shell/row/SessionRowActivityTime.tsx",
    "components/tools/shell/views/timeline/ToolTimelineRowHeader.tsx",
] as const;

const AGENTS_ROOT_CUT_FILES = [
    "agents/backendCatalog/resolveAgentMarkAgentId.ts",
    "agents/registry/buildAgentConnectedServicesUiConfig.ts",
    "agents/registry/buildAgentLocalControlUiConfig.ts",
    "agents/registry/buildAgentResumeUiConfig.ts",
    "agents/registry/buildAgentSessionStorageUiConfig.ts",
    "agents/registry/buildAgentToolsUiConfig.ts",
    "components/sessions/new/hooks/newSessionModelModePolicy.ts",
    "sync/domains/permissions/permissionModeApply.ts",
    "sync/state/mutators.ts",
    "sync/domains/session/providers/agent/team/sessionFlavor.ts",
    "components/tools/shell/permissions/resolveToolPermissionTerminalErrorMessage.ts",
] as const;

describe("W75-P12 Non-Protocol Heavy Cold-Import Graph Cuts", () => {
    it("8 core UI navigation/transcript/modal/primitive files have 0 root @happier-dev/plugin-ui value imports", () => {
        const leaks = PLUGIN_UI_ROOT_CUT_FILES.filter((f) => listValueImportSpecifiers(f).includes("@happier-dev/plugin-ui"));
        expect(leaks).toEqual([]);
    });

    it("12 agent/sync/session leaf modules have 0 root @happier-dev/agents value imports", () => {
        const leaks = AGENTS_ROOT_CUT_FILES.filter((f) => listValueImportSpecifiers(f).includes("@happier-dev/agents"));
        expect(leaks).toEqual([]);
    });
});
