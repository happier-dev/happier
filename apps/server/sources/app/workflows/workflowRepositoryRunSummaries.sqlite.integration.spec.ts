import { measureExternalActionResultResponseEnvelopeUtf8BytesV1 } from '@happier-dev/protocol/actions/externalActionLimits';
import { deriveRepositoryWorkflowLookupKeyV1 } from '@happier-dev/protocol/crypto/keyDerivation';
import { prepareRepositoryWorkflowRunSummariesV1 } from '@happier-dev/protocol/workflows/repositoryWorkflowLookupV1';
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it } from "vitest";
import { WORKFLOW_RUN_STORAGE_HTTP_PATH } from "@happier-dev/protocol/workflows/workflowRunStorageV1";
import { createAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { registerWorkflowRunStorageRoutes } from "@/app/api/routes/automations/registerWorkflowRunStorageRoutes";
import { db } from "@/storage/db";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { observeSqliteRequests } from "@/testkit/observeSqliteRequests";

let harness: LightSqliteHarness;
beforeAll(async () => {
    harness = await createLightSqliteHarness({ tempDirPrefix: "workflow-repo-summary-", initAuth: true, initEncrypt: true });
}, 180_000);
afterAll(async () => { if (harness) await harness.close(); });

it("returns the newest settled repository Run for each requested key at constant statement count", async () => {
    const owner = await db.account.create({ data: { encryptionMode: "plain" } });
    const other = await db.account.create({ data: { encryptionMode: "plain" } });
    const app = createAuthenticatedTestApp();
    registerWorkflowRunStorageRoutes(app);
    const keys = Array.from({ length: 20 }, (_, i) => i.toString(16).padStart(64, "0"));
    const request = async (accountId: string, selection: Record<string, unknown>, pageByteLimit = 65536) => {
        const response = await app.inject({ method: "POST", url: WORKFLOW_RUN_STORAGE_HTTP_PATH,
            headers: { "x-test-user-id": accountId },
            payload: { operation: "summaries", request: selection, pageByteLimit } });
        expect(response.statusCode, response.body).toBe(200);
        return response.json();
    };
    try {
        expect(await request(owner.id, { sourceArtifactIds: [], recent: 1 })).toEqual({
            summaries: [], remainingSourceArtifactIds: [],
        });
        expect(await request(owner.id, { repositoryWorkflowLookupKeys: [] })).toEqual({
            repositorySummaries: [], remainingRepositoryWorkflowLookupKeys: [],
        });
        const date = new Date();
        const completed = new Date(date.getTime() - 1000);
        const scope = { homeId: 'home', accountId: owner.id };
        const source = { projectIdentity: 'project', branch: 'main', normalizedRef: 'repo:.happier/workflows/tests.yaml' };
        const contentRoot = new Uint8Array(32).fill(1);
        const previousRoot = new Uint8Array(32).fill(2);
        const previousKey = deriveRepositoryWorkflowLookupKeyV1({ ...scope, ...source }, { mode: 'e2ee', contentRoot: previousRoot })!;
        const currentKey = deriveRepositoryWorkflowLookupKeyV1({ ...scope, ...source }, { mode: 'e2ee', contentRoot })!;
        const previousRun = randomUUID();
        const ids = keys.slice(0, 4).map(() => randomUUID());
        const olderTieId = '00000000-0000-4000-8000-000000000000';
        ids[0] = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
        const run = (accountId: string, id: string, key: string, createdAt: Date) => ({
            accountId, linkedAccountId: accountId, id, createdAt, repositoryWorkflowLookupKey: key, originKind: "direct" as const, causeKind: null,
            scheduledAt: createdAt, dueAt: createdAt, workflowAcceptedSnapshotEnvelope: '{"t":"plain","v":{}}',
        });
        await db.automationRun.createMany({ data: [
            ...ids.map((id, i) => ({ ...run(owner.id, id, keys[i]!, completed),
                state: "failed" as const, workflowCustodyState: "settled" as const, errorCode: "workflow_tests_failed" })),
            { ...run(owner.id, olderTieId, keys[0]!, completed), state: "succeeded", workflowCustodyState: "settled" },
            { ...run(owner.id, randomUUID(), keys[0]!, date), state: "running", workflowCustodyState: "pending" },
            { ...run(other.id, randomUUID(), keys[0]!, date), state: "succeeded", workflowCustodyState: "settled" },
            { ...run(other.id, randomUUID(), keys[4]!, date), state: "succeeded", workflowCustodyState: "settled" },
            { ...run(owner.id, randomUUID(), currentKey, completed), state: "succeeded", workflowCustodyState: "settled" },
            { ...run(owner.id, previousRun, previousKey, date), state: "failed", workflowCustodyState: "settled", errorCode: "workflow_tests_failed" },
        ] });
        async function measure(selection: { repositoryWorkflowLookupKeys: readonly string[] }) {
            let reads = 0;
            const stop = observeSqliteRequests({ before: op => {
                if (op.model === "AutomationRun" || op.rawSql?.includes('"AutomationRun"')) reads += 1;
            } });
            try { return { result: await request(owner.id, selection), reads }; }
            finally { stop(); }
        }
        const two = await measure({ repositoryWorkflowLookupKeys: keys.slice(0, 2) });
        const twenty = await measure({ repositoryWorkflowLookupKeys: keys });
        expect(two.reads).toBe(1);
        expect(twenty.reads).toBe(1);
        expect(twenty.result).toEqual({ repositorySummaries: keys.map((repositoryWorkflowLookupKey, i) => ({
            repositoryWorkflowLookupKey, lastRun: i < ids.length
                ? { runId: ids[i], state: "failed", errorCode: "workflow_tests_failed" }
                : null,
        })), remainingRepositoryWorkflowLookupKeys: [] });
        expect(two.result.repositorySummaries).toEqual(twenty.result.repositorySummaries.slice(0, 2));
        const afterRecovery = await prepareRepositoryWorkflowRunSummariesV1(scope, [source], { mode: 'e2ee', contentRoot,
            readPredecessorHistory: async () => ({ legacyContentKey: new Uint8Array(32), predecessorContentRoots: [previousRoot] }),
        });
        const recovered = await measure(afterRecovery);
        expect(recovered.reads).toBe(1);
        expect(recovered.result).toEqual({ repositorySummaries: [{ repositoryWorkflowLookupKey: currentKey,
            lastRun: { runId: previousRun, state: 'failed', errorCode: 'workflow_tests_failed' } }], remainingRepositoryWorkflowLookupKeys: [] });
        expect(previousRoot.every(byte => byte === 0)).toBe(true);
        const pageByteLimit = measureExternalActionResultResponseEnvelopeUtf8BytesV1({
            repositorySummaries: twenty.result.repositorySummaries.slice(0, 1),
            remainingRepositoryWorkflowLookupKeys: keys.slice(1, 5),
        });
        const firstPage = await request(owner.id, { repositoryWorkflowLookupKeys: keys.slice(0, 5) }, pageByteLimit);
        const remaining = await request(owner.id, { repositoryWorkflowLookupKeys: firstPage.remainingRepositoryWorkflowLookupKeys });
        expect(firstPage.remainingRepositoryWorkflowLookupKeys).toEqual(keys.slice(1, 5));
        expect([...firstPage.repositorySummaries, ...remaining.repositorySummaries]).toEqual(twenty.result.repositorySummaries.slice(0, 5));
    } finally { await app.close(); }
});
