import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = join(import.meta.dirname, "..", "..");
describe("workflow Run persistence contract", () => {
    it.each([
        "prisma/schema.prisma",
        "prisma/sqlite/schema.prisma",
        "prisma/mysql/schema.prisma",
    ])("keeps one origin-neutral Run parent and one invocation row store in %s", async (relativePath) => {
        const schema = await readFile(join(ROOT, relativePath), "utf8");
        expect(schema).toContain("originKind                 String   @default(\"automation\")");
        expect(schema).toContain("automationId               String?");
        expect(schema).toContain('originSession              Session? @relation("WorkflowRunOriginSession", fields: [originSessionId], references: [id], onDelete: SetNull)');
        expect(schema).toContain("workflowAcceptedSnapshotEnvelope String?");
        expect(schema).toContain("workflowCheckpointEnvelope String?");
        expect(schema).toContain("workflowCustodyState       WorkflowRunCustodyState?");
        expect(schema).toMatch(/^\s*originDeliveryAckRevision\s+Int\?\s*$/mu);
        expect(schema).toMatch(/^\s*attentionSeenFailureAt\s+DateTime\?\s*$/mu);
        expect(schema).not.toContain("workflowResultDeliveryState");
        expect(schema).not.toContain("WorkflowRunResultDeliveryState");
        expect(schema).toMatch(/model AccountEncryptionTransitionAutomationStage \{[\s\S]*?automationId\s+String\?[\s\S]*?sourceRevision\s+Int\?/u);
        expect(schema).toContain("model WorkflowRunInvocation {");
        expect(schema).toContain("sequence        BigInt");
        expect(schema).toContain("memberOrdinal   BigInt");
        expect(schema).toContain("attempt         BigInt   @default(0)");
        expect(schema).toContain("lifecycle       WorkflowInvocationLifecycle @default(pending)");
        expect(schema).toContain("contentEnvelope String");
        expect(schema).toContain('@@unique([runId, sequence], map: "WorkflowRunInvocation_run_sequence_key")');
        expect(schema).toContain('@@unique([runId, parentRecordId, memberOrdinal, attempt], map: "WorkflowRunInvocation_slot_attempt_key")');
        expect(schema).toContain('@@index([runId, lifecycle, sequence], map: "WorkflowRunInvocation_lifecycle_idx")');
        expect(schema).toMatch(/@@index\(\[accountId, createdAt(?:\(sort: Desc\))?, id(?:\(sort: Desc\))?\], map: "AutomationRun_account_created_id_idx"\)/u);
        if (relativePath === "prisma/mysql/schema.prisma") {
            expect(schema).toMatch(/^\s*workflowAcceptedSnapshotEnvelope\s+String\?\s+@db\.LongText$/mu);
            expect(schema).toMatch(/^\s*workflowCheckpointEnvelope\s+String\?\s+@db\.LongText$/mu);
            expect(schema).toMatch(/^\s*contentEnvelope\s+String\s+@db\.LongText$/mu);
        }
    });

});
