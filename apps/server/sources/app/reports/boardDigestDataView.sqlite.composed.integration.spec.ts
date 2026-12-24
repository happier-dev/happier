import { readFile } from "node:fs/promises";
import tweetnacl from "tweetnacl";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createActionExecutor, type ActionExecutorDeps } from "@happier-dev/protocol/actions/actionExecutor";
import type { ActionId } from "@happier-dev/protocol/actions/actionIds";
import { DATABASE_STATEMENT_RUN_ACTION_ID_V1, databaseActionLocalIdV1 } from "@happier-dev/protocol/actions/actionIdsDatabaseV1";
import type { ExternalActionExecutionAuthorizationV1 } from "@happier-dev/protocol/actions/externalActionApi";
import { deriveArtifactStoredKindV1 } from "@happier-dev/protocol/artifacts/artifactKindV1";
import { buildWorkBoardArtifactHeaderV1 } from "@happier-dev/protocol/boards/workBoardArtifactV1";
import { WorkBoardV1Schema } from "@happier-dev/protocol/boards/workBoardV1";
import { REPORTS_BOARD_DIGEST_ACTION_ID_V1 } from "@happier-dev/protocol/reports/reportDigestActionV1";
import { BoardReportSnapshotV1Schema } from "@happier-dev/protocol/reports/reportSnapshotV1";
import { decodeBase64 } from "@happier-dev/protocol/crypto/base64";
import { encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from "@happier-dev/protocol/machines/machineStoredContent";
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, decodePlainArtifactStoredContent, encodePlainArtifactStoredContent } from "@happier-dev/protocol/storage/artifactStoredContent";

import { registerAccountEncryptionRoutes } from "@/app/api/routes/account/registerAccountEncryptionRoutes";
import { artifactsRoutes } from "@/app/api/routes/artifacts/artifactsRoutes";
import { featuresRoutes } from "@/app/api/routes/features/featuresRoutes";
import { machinesRoutes } from "@/app/api/routes/machines/machinesRoutes";
import { startSocket } from "@/app/api/socket";
import { createAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { auth } from "@/app/auth/auth";
import { stopLocalMachinePresenceTimeout } from "@/app/presence/timeout";
import { getOrCreateServerIdentityId } from "@/app/serverIdentity/serverIdentity";
import { db } from "@/storage/db";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { registerReportRoutes } from "./registerReportRoutes";

type Plugin = Readonly<{ manifest: Readonly<{ id: string; contributes: Readonly<{ resources?: readonly object[] }>; entrypoints: Readonly<{ daemon: string }> }>; activate: unknown }>;
type Root = ExternalActionExecutionAuthorizationV1;
type Sources = Readonly<{
    createCliActionDeps(input: object): Partial<ActionExecutorDeps>;
    createAccountServerActionDeps(input: object): Partial<ActionExecutorDeps>;
    createUnavailableActionTransportDeps(): ActionExecutorDeps;
    runWithServerHttpBaseUrl<T>(url: string, run: () => Promise<T>): Promise<T>;
    projectRequesterAccountActionAuthorization(input: object): Promise<Root | null>;
    projectExternalActionRequesterHttpAuthorization(input: object): Promise<Root | null>;
    createActionSettingsProvider(): object;
    pluginReloadController: object;
    createAuthoredAdmittedPluginRuntimeFixture(input: object): Promise<Readonly<{ registry: Readonly<{ contributes: object }>; dispose(): Promise<void> }>>;
    registerDaemonContributionRegistryProjectionHandler(manager: object, options: object): void;
    plugin: Plugin;
    encodeAnalyticsViewArtifact(definition: object): Readonly<{ header: Record<string, unknown>; body: string }>;
    createDatabaseActions(runtime: object): Record<string, object>;
    createDatabaseRuntime(input: object): object;
    createNativeFindingFixture(): Promise<Readonly<{ resolve(): Promise<object>; dispose(): Promise<void> }>>;
    definePlugin(input: object): Plugin;
}>;
// Crosses workspace source roots only at runtime, so the server typecheck stays local.
const load = async (specifier: string): Promise<object> => await import(specifier) as object;
const loadSources = async () => Object.assign({}, ...await Promise.all([
    ...["session/actions/createCliActionDeps", "testkit/actionTransportDeps", "api/accountServerActionDeps", "api/client/serverHttpBaseUrl",
        "daemon/sessionEncryption/requesterAccountActionProjection", "api/externalActionExecutionAuthorization",
        "settings/actionsSettingsProvider", "plugins/runtime/reload/singleton", "plugins/testkit/admittedRuntime", "rpc/handlers/daemonContributionRegistryProjection"].map(path => `../../../../cli/src/${path}`),
    ...["analytics-views/src/viewArtifact", "analytics-views/src/manifest", "database-workbench/src/actions", "database-workbench/src/runtime",
        "database-workbench/src/insights/nativeFixture.testkit"].map(path => `../../../../../packages/plugins/${path}`),
    "@happier-dev/plugin-sdk",
].map(load))) as Sources;

describe("a Board digest with a Data View (SQLite integration)", () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: "board-digest-data-view-", initAuth: true, initEncrypt: true,
            env: { HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional" } });
    }, 180_000);
    afterAll(async () => harness.close());

    it("reads the Views the pressing person may read, and no others", async () => {
        const person = await db.account.create({ data: { encryptionMode: "plain" } });
        const stranger = await db.account.create({ data: { encryptionMode: "plain" } });
        const signingKey = tweetnacl.sign.keyPair();
        const installationId = crypto.randomUUID();
        const machine = await db.machine.create({ data: { id: crypto.randomUUID(), accountId: person.id, active: true, installationId,
            installationPublicKey: new Uint8Array(signingKey.publicKey), metadataVersion: 1,
            metadata: encodePlainMachineStoredContent({ host: "controller", platform: "linux", happyCliVersion: "test",
                homeDir: "/home/controller", happyHomeDir: "/home/controller/.happier" }),
            dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, "base64") } });
        const token = await auth.createToken(person.id, undefined, { kind: "account", authority: "present_user", signIn: { none: "readiness" } });
        const app = createAuthenticatedTestApp({ authentication: "real" });
        const requests: string[] = [];
        app.addHook("onResponse", async (request, reply) => { requests.push(`${request.method} ${request.url} ${reply.statusCode}`); });
        registerAccountEncryptionRoutes(app);
        artifactsRoutes(app);
        machinesRoutes(app);
        registerReportRoutes(app);
        featuresRoutes(app);
        const closeSocket = startSocket(app);
        const serverHttpBaseUrl = await app.listen({ host: "127.0.0.1", port: 0 });
        const cli = await loadSources();
        const serverIdentityId = await getOrCreateServerIdentityId(process.env);
        const home = { serverId: serverIdentityId, serverIdentityId, serverHttpBaseUrl };

        const seed = async (accountId: string, { header, body }: Readonly<{ header: Record<string, unknown>; body: string }>, id: string = crypto.randomUUID()) => {
            await db.artifact.create({ data: { id, accountId, headerVersion: 1, bodyVersion: 1, kind: deriveArtifactStoredKindV1(header),
                header: decodeBase64(encodePlainArtifactStoredContent(header), "base64"), body: decodeBase64(encodePlainArtifactStoredContent({ body }), "base64"),
                dataEncryptionKey: decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER, "base64") } });
            return id;
        };
        const view = (title: string) => cli.encodeAnalyticsViewArtifact({ title, presentation: { kind: "table" },
            source: { kind: "database-query", savedQuery: { ownerAccountId: person.id, rowId: "revenue", revision: 1 } } });
        const own = await seed(person.id, view("Revenue"));
        const foreign = await seed(stranger.id, view("Somebody else's figures"));
        const boardId = crypto.randomUUID();
        const surface = { pluginId: cli.plugin.manifest.id, localId: "saved-view" };
        const board = WorkBoardV1Schema.parse({ id: boardId, name: "Monday", source: { picked: [] }, positionsByItemRef: {}, pinnedInSessions: false,
            widgets: [["own", own], ["foreign", foreign]].map(([id, artifactId]) => ({ kind: "widget", size: "medium",
                ref: { surface: { serverId: serverIdentityId, accountId: person.id, owner: { kind: "workBoard", boardId } }, instanceId: id },
                instance: { v: 1, id, displayName: id, definition: { kind: "installed", surface }, bindings: { artifactId: { kind: "value", value: artifactId } } } })) });
        await seed(person.id, { header: buildWorkBoardArtifactHeaderV1(board), body: JSON.stringify(board) }, boardId);

        // The database itself is the only substituted system. The View, its statement and the digest are real.
        const native = await cli.createNativeFindingFixture();
        const run = databaseActionLocalIdV1(DATABASE_STATEMENT_RUN_ACTION_ID_V1);
        const statement = cli.createDatabaseActions(cli.createDatabaseRuntime({
            admit: async () => undefined,
            resolveSavedStatement: async () => ({ connectionRef: { ownerAccountId: person.id, connectionId: "orders" },
                statement: { sql: "SELECT 4242 AS revenue", parameters: [] }, status: "verified" }),
            resolve: () => native.resolve(),
        }));
        const database = cli.definePlugin({ id: "happier.database", version: "1.0.0", entrypoints: { daemon: "./daemon.mjs" },
            actions: { [run]: statement[run] } });
        const assets = Object.fromEntries(await Promise.all((cli.plugin.manifest.contributes.resources ?? []).flatMap(resource =>
            "path" in resource && typeof resource.path === "string" ? [resource.path] : []).map(async path =>
            [path, await readFile(new URL(`../../../../../packages/plugins/analytics-views/${path}`, import.meta.url))] as const)));
        const signing = { externalActionMachineRequestPrivateKey: signingKey.secretKey, externalActionMachineInstallationId: installationId };
        const credentials = { token, encryption: null };
        const runtime = await cli.runWithServerHttpBaseUrl(serverHttpBaseUrl, () => cli.createAuthoredAdmittedPluginRuntimeFixture({
            controller: cli.pluginReloadController,
            plugins: [cli.plugin, database].map(plugin => ({ manifest: plugin.manifest, instantiateCommittedModule: () => ({ activate: plugin.activate }),
                files: { ...(plugin === cli.plugin ? assets : {}), [plugin.manifest.entrypoints.daemon]: "export function activate() {}" } })),
            runtimeOptions: { externalActionHomeBinding: { serverId: serverIdentityId, serverIdentityId, ...signing },
                resolveCurrentMachineId: () => machine.id,
                scopedActionRuntime: { credentials, actionsSettingsProvider: cli.createActionSettingsProvider() },
                resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId, machineId: machine.id }) },
        }));
        // The computer's own calls to itself, answered by the handlers a daemon registers.
        const handlers = new Map<string, (input: unknown) => Promise<unknown>>();
        cli.registerDaemonContributionRegistryProjectionHandler({
            registerHandler: (method: string, handler: (input: unknown) => Promise<unknown>) => { handlers.set(method, handler); },
        }, { resolveRegistry: async () => runtime.registry.contributes, resolveGeneration: async () => 1, resolveInstalledPackages: async () => [] });
        const machineActionDirectTargetTransport = { machineId: machine.id,
            invoke: async (method: string, request: unknown) => await handlers.get(method)!(request) };
        try {
            const press = async (actionId: ActionId, input: object) => {
                const target = { kind: "machine" as const, machineId: machine.id };
                const requestId = crypto.randomUUID();
                const root = await auth.mintExternalActionExecutionAuthorization({ serverIdentityId, accountId: person.id,
                    authentication: { kind: "account", tokenEpoch: person.tokenEpoch }, actionId, machineId: machine.id, target, requestId,
                    requestEnvelopeDigest: "a".repeat(43) }, { input });
                // The Machine's Action ingress puts the person's own custody and the signed HTTP ports onto what Home admitted.
                const custody = await cli.projectRequesterAccountActionAuthorization({ authorization: root, serverIdentityId,
                    bootstrap: { credentials, serverHttpBaseUrl, isCurrent: async () => true,
                        attribution: { serverId: serverIdentityId, accountId: person.id, machineId: machine.id, installationId } } });
                const authorization = custody && await cli.projectExternalActionRequesterHttpAuthorization({ authorization: custody, ...home,
                    target, installationId, privateKey: signingKey.secretKey, rootAdmitted: true, resolvedTargetAdmitted: true });
                if (!authorization) throw new Error("Expected the person's admitted custody");
                const host = { token, credentials, ...home, ...signing };
                const deps = { ...cli.createUnavailableActionTransportDeps(), ...cli.createAccountServerActionDeps(host),
                    ...cli.createCliActionDeps({ ...host, sessionId: "", mode: "plain", ctx: null, runtimeActionMachineId: machine.id,
                        machineActionDirectTargetTransport }) };
                return await cli.runWithServerHttpBaseUrl(serverHttpBaseUrl, () => createActionExecutor(deps).execute(actionId, input, {
                    surface: "ui", authority: "present_user", bypassApprovals: true, actionRequestId: requestId, ...home,
                    externalActionTarget: target, externalActionContinuation: true, externalActionExecutionAuthorization: authorization }));
            };
            const digest = await press(REPORTS_BOARD_DIGEST_ACTION_ID_V1, { boardId, channels: [] });
            expect(digest, JSON.stringify({ digest, requests })).toMatchObject({ ok: true, result: { artifactId: expect.any(String) } });
            if (!digest.ok) return;
            const { artifactId } = digest.result as { artifactId: string };
            const stored = await app.inject({ method: "GET", url: `/v1/artifacts/${artifactId}`, headers: { authorization: `Bearer ${token}` } });
            const { body } = decodePlainArtifactStoredContent(stored.json<{ body: string }>().body) as { body: string };
            const report = BoardReportSnapshotV1Schema.parse(JSON.parse(body));
            expect(report.widgets.map(widget => [widget.title, widget.kind]), JSON.stringify({ report, requests }))
                .toEqual([["own", "snapshot"], ["foreign", "failure"]]);
            expect(digest.result).toMatchObject({ unavailableWidgets: 1 });
            expect(JSON.stringify(report.widgets[0])).toContain("4242");
            expect(JSON.stringify(report)).not.toContain("Somebody else's figures");
        } finally {
            await runtime.dispose();
            await native.dispose();
            await closeSocket();
            await stopLocalMachinePresenceTimeout();
            await app.close();
        }
    }, 180_000);
});
