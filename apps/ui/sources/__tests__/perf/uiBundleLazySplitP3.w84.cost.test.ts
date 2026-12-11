import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const UI_ROOT = path.resolve(__dirname, "../../..");
const UI_SRC = path.resolve(UI_ROOT, "sources");
const EXTS = [
  ".web.tsx", ".web.ts", ".tsx", ".ts", ".web.jsx", ".web.js", ".jsx", ".js",
  "/index.web.tsx", "/index.web.ts", "/index.tsx", "/index.ts", "/index.js",
];

function resolveImport(fromFile: string, spec: string): string | null {
  if (!spec.startsWith("@/") && !spec.startsWith(".")) return null;
  const base = spec.startsWith("@/")
    ? path.join(UI_SRC, spec.slice(2))
    : path.resolve(path.dirname(fromFile), spec);
  for (const candidate of [base, ...EXTS.map((ext) => `${base}${ext}`)]) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      return path.relative(UI_ROOT, candidate).replace(/\\/g, "/");
    }
  }
  return null;
}

function readStaticValueImports(relFile: string): string[] {
  const abs = path.join(UI_ROOT, relFile);
  let src = fs.readFileSync(abs, "utf8");
  src = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  const out = new Set<string>();
  const re = /(?:^|\n)\s*(?:import|export)\s+(?!type\b)(?:[\s\S]*?\bfrom\s+)?["\x27]([^"\x27]+)["\x27]/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(src)) !== null) {
    const stmt = match[0];
    const brace = stmt.match(/\{([\s\S]*?)\}/);
    if (brace && !/import\s+[A-Za-z_$*]/.test(stmt) && !/export\s+\*/.test(stmt)) {
      const items = brace[1]!.split(",").map((item) => item.trim()).filter(Boolean);
      if (items.length > 0 && items.every((item) => item.startsWith("type "))) continue;
    }
    const resolved = resolveImport(abs, match[1]!);
    if (resolved && /\.(ts|tsx|js|jsx)$/.test(resolved)) out.add(resolved);
  }
  return [...out];
}

function walkReachable(roots: readonly string[]): Set<string> {
  const visited = new Set<string>(roots);
  const queue = [...roots];
  for (let i = 0; i < queue.length; i += 1) {
    const cur = queue[i]!;
    for (const next of readStaticValueImports(cur)) {
      if (!visited.has(next)) {
        visited.add(next);
        queue.push(next);
      }
    }
  }
  return visited;
}

describe("W84 UI initial bundle lazy-split Pass #3 cost contracts", () => {
  it("C1+C2: keeps approval reference readers, workflow library, and deployment database workbench detached from app/(app)/_layout.tsx", () => {
    const catalogImports = new Set(
      readStaticValueImports("sources/components/appShell/destinations/compactAppDestinationCatalog.ts"),
    );
    expect(catalogImports.has("sources/components/approvals/approvalRequestTitle.ts")).toBe(false);

    const projectionImports = new Set(
      readStaticValueImports("sources/components/appShell/plugins/AppShellPluginUiProjection.tsx"),
    );
    expect(
      projectionImports.has("sources/components/projects/deployments/deploymentEnvironmentPluginPageNavigation.ts"),
    ).toBe(false);

    const workflowReadsImports = new Set(
      readStaticValueImports("sources/components/workflows/library/workflowLibraryReads.ts"),
    );
    expect(workflowReadsImports.has("sources/components/workflows/library/useWorkflowSections.ts")).toBe(false);

    const workflowSectionsImports = new Set(
      readStaticValueImports("sources/components/workflows/library/useWorkflowSections.ts"),
    );
    expect(
      workflowSectionsImports.has("sources/components/sessions/organization/SessionFolderSelection.tsx"),
    ).toBe(false);

    const reachable = walkReachable(["sources/app/(app)/_layout.tsx"]);
    expect(reachable.has("sources/components/approvals/approvalRequestTitle.ts")).toBe(false);
    expect(reachable.has("sources/components/workflows/library/useWorkflowSections.ts")).toBe(false);
    expect(reachable.has("sources/components/sessions/organization/SessionFolderSelection.tsx")).toBe(false);
    expect(reachable.has("sources/components/ui/selectionList/SelectionList.tsx")).toBe(false);
    expect(
      reachable.has("sources/components/projects/deployments/deploymentEnvironmentPluginPageNavigation.ts"),
    ).toBe(false);
    expect(reachable.has("sources/components/plugins/surfaces/boundPluginSurfaceController.ts")).toBe(false);
  });

  it("C3: keeps SessionWorkStatePopover detached from SessionBotRowHoverCard and app/(app)/index.tsx", () => {
    const hoverImports = new Set(
      readStaticValueImports("sources/components/sessions/bots/SessionBotRowHoverCard.tsx"),
    );
    expect(hoverImports.has("sources/components/sessions/workState/SessionWorkStatePopover.tsx")).toBe(false);

    const reachable = walkReachable(["sources/app/(app)/index.tsx"]);
    expect(reachable.has("sources/components/sessions/workState/SessionWorkStatePopover.tsx")).toBe(false);
  });

  it("C4+C5+C6: keeps DeploymentTelemetryPanel, defaultActionExecutor, and ManagedMachineSections detached from app/(app)/session/[id]/index.tsx", () => {
    const localServicesImports = new Set(
      readStaticValueImports("sources/components/sessions/localServices/LocalServicesSurfaceHost.tsx"),
    );
    expect(
      localServicesImports.has("sources/components/sessions/localServices/LocalServiceCaptureView.tsx"),
    ).toBe(false);

    const browserSwitcherImports = new Set(
      readStaticValueImports("sources/components/browser/surfaces/useBrowserTargetSwitcherProps.ts"),
    );
    expect(browserSwitcherImports.has("sources/sync/ops/actions/defaultActionExecutor.ts")).toBe(false);

    const placementImports = new Set(
      readStaticValueImports("sources/components/sessions/new/placement/SessionPlacementChips.tsx"),
    );
    expect(
      placementImports.has("sources/components/settings/machines/managed/ManagedMachineSections.tsx"),
    ).toBe(false);

    const reachable = walkReachable(["sources/app/(app)/session/[id]/index.tsx"]);
    expect(reachable.has("sources/components/projects/deployments/DeploymentTelemetryPanel.tsx")).toBe(false);
    expect(reachable.has("sources/sync/ops/actions/defaultActionExecutor.ts")).toBe(false);
    expect(reachable.has("sources/components/settings/machines/managed/ManagedMachineSections.tsx")).toBe(false);
  });

  it("C7+C8+C9: keeps managed one-off flow, link-file picker, and conditional approval cards detached from eager composer graphs", () => {
    const managedOffersImports = new Set(
      readStaticValueImports(
        "sources/components/sessions/new/components/machineSelection/ManagedMachineSelectionOffers.tsx",
      ),
    );
    expect(
      managedOffersImports.has("sources/components/settings/machines/managed/ManagedOneOffMachineFlow.tsx"),
    ).toBe(false);

    const linkFileImports = new Set(
      readStaticValueImports("sources/components/sessions/agentInput/definitions/createLinkedFilesActionChip.tsx"),
    );
    expect(
      linkFileImports.has("sources/components/sessions/linkedFiles/projectPicker/LinkFilePickerPopoverContent.tsx"),
    ).toBe(false);

    const permTrayImports = new Set(
      readStaticValueImports("sources/components/sessions/agentInput/components/AgentInputPermissionRequests.tsx"),
    );
    expect(permTrayImports.has("sources/components/tools/shell/approvals/ApprovalPromptCard.tsx")).toBe(false);

    const reviewFactsImports = new Set(
      readStaticValueImports("sources/components/approvals/ApprovalReviewFacts.tsx"),
    );
    expect(reviewFactsImports.has("sources/components/approvals/PetImportConfirmationCard.tsx")).toBe(false);

    const newReachable = walkReachable(["sources/app/(app)/new/index.tsx"]);
    expect(
      newReachable.has("sources/components/settings/machines/managed/ManagedMachineConfigurationView.tsx"),
    ).toBe(false);
    expect(
      newReachable.has("sources/components/sessions/linkedFiles/projectPicker/LinkFilePickerPopoverContent.tsx"),
    ).toBe(false);
    expect(newReachable.has("sources/components/tools/shell/approvals/ApprovalPromptCard.tsx")).toBe(false);
    expect(newReachable.has("sources/components/approvals/PetImportConfirmationCard.tsx")).toBe(false);
  });

  it("avoids module-level promise caches around dynamic imports across all split boundaries", () => {
    const splitFiles = [
      "sources/components/appShell/plugins/AppShellPluginUiProjection.tsx",
      "sources/components/workflows/library/useWorkflowSections.ts",
      "sources/components/sessions/bots/SessionBotRowHoverCard.tsx",
      "sources/components/sessions/localServices/LocalServicesSurfaceHost.tsx",
      "sources/components/browser/surfaces/useBrowserTargetSwitcherProps.ts",
      "sources/components/sessions/new/components/machineSelection/ManagedMachineSelectionOffers.tsx",
      "sources/components/settings/machines/managed/presentManagedOneOffMachineFlow.tsx",
      "sources/components/sessions/agentInput/definitions/createLinkedFilesActionChip.tsx",
      "sources/components/sessions/agentInput/components/AgentInputPermissionRequests.tsx",
      "sources/components/approvals/ApprovalReviewFacts.tsx",
    ];
    const cachePattern = /(?:let|const)\s+[A-Za-z0-9_]*(?:Promise|Loader|Module|Cache)[A-Za-z0-9_]*\s*:\s*Promise</;
    for (const rel of splitFiles) {
      const full = path.join(UI_ROOT, rel);
      if (!fs.existsSync(full)) continue;
      const src = fs.readFileSync(full, "utf8");
      expect(cachePattern.test(src), `module-level promise cache detected in ${rel}`).toBe(false);
    }
  });
});
