import { installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { randomBytes } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import tweetnacl from "tweetnacl";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createActionExecutor, type ActionExecutorDeps } from "@happier-dev/protocol/actions/actionExecutor";
import type { ActionId } from "@happier-dev/protocol/actions/actionIds";
import type { ExternalActionExecutionAuthorizationV1 } from "@happier-dev/protocol/actions/externalActionApi";
import type { SharedSavedSecretCreateInputV1 } from "@happier-dev/protocol/account/settings/savedSecretResourceActionsV1";
import { formatSharedSavedSecretRefV1 } from "@happier-dev/protocol/account/settings/savedSecretReferenceV1";
import { buildWorkBoardArtifactHeaderV1 } from "@happier-dev/protocol/boards/workBoardArtifactV1";
import { WorkBoardV1Schema } from "@happier-dev/protocol/boards/workBoardV1";
import { preparePluginCollectionLogicalMutationRequestV1, type PluginCollectionLogicalValueV1 } from "@happier-dev/protocol/plugins/data/collectionLogicalCodecV1";
import { normalizePluginAccountCollectionContractV1 } from "@happier-dev/protocol/plugins/data/collectionsV1";
import { REPORTS_BOARD_DIGEST_ACTION_ID_V1 } from "@happier-dev/protocol/reports/reportDigestActionV1";
import { REPORT_SNAPSHOT_RENDER_PATH_V1, ReportSnapshotRenderResponseV1Schema, type ReportSnapshotRenderRequestV1 } from "@happier-dev/protocol/reports/reportRenderV1";
import { BoardReportSnapshotV1Schema } from "@happier-dev/protocol/reports/reportSnapshotV1";
import { admitAccountWritePolicy, type AccountScopedContentCryptoMaterial, type AdmittedAccountWritePolicy } from "@happier-dev/protocol/crypto/accountScopedCipher";
import { decodeBase64 } from "@happier-dev/protocol/crypto/base64";
import { deriveAccountContentRootV2 } from "@happier-dev/protocol/crypto/keyDerivation";
import { encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from "@happier-dev/protocol/machines/machineStoredContent";

import { createSavedSecretResourceInTx } from "@/app/account/savedSecrets/savedSecretResourceService";
import { registerAccountEncryptionRoutes } from "@/app/api/routes/account/registerAccountEncryptionRoutes";
import { registerAccountSettingsRoutes } from "@/app/api/routes/account/registerAccountSettingsRoutes";
import { registerPrivateLabelRecipientCensusRoute } from "@/app/api/routes/account/registerPrivateLabelRecipientCensusRoute";
import { registerSavedSecretResourceRoutes } from "@/app/api/routes/account/registerSavedSecretResourceRoutes";
import { artifactsRoutes } from "@/app/api/routes/artifacts/artifactsRoutes";
import { changesRoutes } from "@/app/api/routes/changes/changesRoutes";
import { featuresRoutes } from "@/app/api/routes/features/featuresRoutes";
import { machinesRoutes } from "@/app/api/routes/machines/machinesRoutes";
import { pluginDataRoutes } from "@/app/api/routes/plugins/data/pluginDataRoutes";
import { startSocket } from "@/app/api/socket";
import { createAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { auth } from "@/app/auth/auth";
import { registerPluginAvailabilityRoutes } from "@/app/plugins/availability/routes";
import { readPluginsFeatureEnv } from "@/app/features/catalog/readFeatureEnv";
import { materializePluginCollectionContractsFromManifestTx, preparePluginCollectionWritableContractsTx } from "@/app/plugins/data/collections/contracts";
import { mutatePluginCollectionInTx } from "@/app/plugins/data/collections/mutation";
import { backfillPluginCollectionUsageTotalsInTx } from "@/app/plugins/data/collections/usageTotals";
import { stopLocalMachinePresenceTimeout } from "@/app/presence/timeout";
import { getOrCreateServerIdentityId } from "@/app/serverIdentity/serverIdentity";
import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { createSignedAccountContentBinding, enrollE2eeFixtureAccount } from "@/testkit/accountEncryption";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { registerReportRoutes } from "./registerReportRoutes";

type CollectionDeclaration = Parameters<typeof normalizePluginAccountCollectionContractV1>[0]["contribution"];
type Plugin = Readonly<{ manifest: Readonly<{ id: string; version: string; entrypoints: Readonly<{ daemon: string }>;
    contributes: Readonly<{ resources?: readonly object[]; accountCollections?: readonly CollectionDeclaration[] }> }>; activate: unknown; collectionMigrations?: unknown }>;
type Root = ExternalActionExecutionAuthorizationV1;
type Credentials = Readonly<{ token: string; encryption: null | Readonly<{ type: "dataKey"; machineKey: Uint8Array; publicKey: Uint8Array; contentRoot: Uint8Array }> }>;
type Sources = Readonly<{
    createCredentialedAccountArtifactStore(credentials: Credentials, options: Readonly<{ serverIdentityId: string }>): Readonly<{
        create(input: Readonly<{ artifactId?: string; header: Record<string, unknown>; body: string }>): Promise<Readonly<{ artifactId: string }>>;
        read(artifactId: string): Promise<Readonly<{ body: string }> | null> }>;
    resolveCliAccountScopedCryptoMaterial(credentials: Credentials): AccountScopedContentCryptoMaterial | null;
    prepareSavedSecretResourceCreateForOperation(input: Readonly<{ credentials: Credentials; accountId: string; accountMode: "plain" | "e2ee";
        resourceId: string; displayName: string; kind: "other"; value: string }>): Promise<SharedSavedSecretCreateInputV1>;
    bootstrapAccountSettingsContext(input: Readonly<{ credentials: Credentials; mode: "blocking"; refresh: "force" }>): Promise<object>;
    clearActiveAccountSettingsSnapshot(): void;
    createCliActionDeps(input: object): Partial<ActionExecutorDeps>;
    createAccountServerActionDeps(input: object): Partial<ActionExecutorDeps>;
    createUnavailableActionTransportDeps(): ActionExecutorDeps;
    runWithServerHttpBaseUrl<T>(home: string | { serverId: string; serverApiUrl: string }, run: () => Promise<T>): Promise<T>;
    configuration: Readonly<{ activeServerId: string }>;
    projectRequesterAccountActionAuthorization(input: object): Promise<Root | null>;
    projectExternalActionRequesterHttpAuthorization(input: object): Promise<Root | null>;
    pluginReloadController: object;
    createAuthoredAdmittedPluginRuntimeFixture(input: object): Promise<Readonly<{ registry: Readonly<{ contributes: object }>; dispose(): Promise<void> }>>;
    registerDaemonContributionRegistryProjectionHandler(manager: object, options: object): void;
    plugin: Plugin;
    encodeAnalyticsViewArtifact(definition: object): Readonly<{ header: Record<string, unknown>; body: string }>;
    openSqliteDatabaseSync(path: string): Readonly<{ exec(sql: string): void; close(): void;
        prepare(sql: string): Readonly<{ columns(): unknown; values(...bound: readonly unknown[]): unknown }> }>;
    executeSqliteOperation(input: object, query: (statement: Readonly<{ text: string; values: readonly unknown[] }>) => object): object;
    databasePlugin: Plugin;
}>;
// Crosses workspace source roots only at runtime, so the server typecheck stays local.
const load = async (specifier: string): Promise<object> => await import(specifier) as object;
const loadSources = async () => Object.assign({}, ...await Promise.all([
    ...["configuration.ts", "session/actions/createCliActionDeps", "testkit/actionTransportDeps", "api/accountServerActionDeps", "api/client/serverHttpBaseUrl", "api/artifacts/accountArtifactStore",
        "auth/accountScopedCryptoMaterial", "settings/secrets/hydrateSavedSecretCatalog",
        "settings/accountSettings/bootstrapAccountSettingsContext", "settings/accountSettings/activeAccountSettingsSnapshot",
        "daemon/sessionEncryption/requesterAccountActionProjection", "api/externalActionExecutionAuthorization",
        "plugins/runtime/reload/singleton", "plugins/testkit/admittedRuntime", "rpc/handlers/daemonContributionRegistryProjection"].map(path => `../../../../cli/src/${path}`),
    ...["analytics-views/src/viewArtifact", "analytics-views/src/manifest"].map(path => `../../../../../packages/plugins/${path}`),
    "@happier-dev/plugin-sdk/fs", "../../../../../packages/databases/src/sqlite/operations",
].map(load)), { databasePlugin: (await load("../../../../../packages/plugins/database-workbench/src/manifest") as Sources).plugin }) as Sources;

/** Stores rows of an installed plugin's Account collections as that Account's Home holds them. */
async function storePluginRows(accountId: string, { manifest }: Plugin, rows: Readonly<Record<string, PluginCollectionLogicalValueV1>>,
    encryption: Readonly<{ encryptionMode: "plain" | "e2ee"; material: AccountScopedContentCryptoMaterial | null; writePolicy: AdmittedAccountWritePolicy }>) {
    const contracts = await inTx(tx => materializePluginCollectionContractsFromManifestTx({ tx, manifest: manifest as never }));
    const pluginId = manifest.id;
    await db.accountPluginIntent.create({ data: { accountId, pluginId, enabled: true, offlineUiHosting: "disabled", writableCollections: [...contracts] } });
    await db.accountPluginRelease.create({ data: { accountId, pluginId, version: manifest.version, archiveDigestSha256: `sha256:${"c".repeat(64)}`,
        normalizedManifest: manifest as never, collectionContracts: [...contracts], uiSlots: [] } });
    await inTx(async tx => {
        await preparePluginCollectionWritableContractsTx({ tx, accountId, pluginId, contracts });
        await backfillPluginCollectionUsageTotalsInTx({ tx, accountId });
    });
    for (const contribution of manifest.contributes.accountCollections ?? []) {
        const value = rows[contribution.id];
        if (!value) continue;
        const prepared = preparePluginCollectionLogicalMutationRequestV1({ contract: normalizePluginAccountCollectionContractV1({ pluginId, contribution }),
            ...encryption, randomBytes, absenceEpoch: 0,
            isValidLogicalValue: (input): input is PluginCollectionLogicalValueV1 => true, operations: [{ kind: "put", expectedRevision: "absent", value }] });
        if (prepared.status !== "prepared") throw new Error(prepared.reason);
        expect(await inTx(tx => mutatePluginCollectionInTx({ tx, accountId, request: prepared.request, authentication: undefined,
            deployment: readPluginsFeatureEnv(process.env).collectionLimits }))).toMatchObject({ status: "updated" });
    }
}

describe("a Board digest with a Data View (SQLite integration)", () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: "board-digest-data-view-", initAuth: true, initEncrypt: true,
            env: { HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional" } });
    }, 180_000);
    afterAll(async () => harness.close());

    // An encrypted Account opens the same View, query, connection and login with its own keys.
    it.each(["plain", "e2ee"] as const)("reads the Views the pressing person may read, and no others (%s Account)", async mode => {
        const directory = await mkdtemp(join(tmpdir(), "board-digest-database-"));
        const databasePath = join(directory, "orders.sqlite");
        const secret = tweetnacl.randomBytes(32);
        const { secretKey: machineKey, publicKey } = tweetnacl.box.keyPair();
        const person = await db.account.create({ data: { encryptionMode: mode,
            ...(mode === "e2ee" ? createSignedAccountContentBinding(publicKey, tweetnacl.sign.keyPair.fromSeed(secret)) : {}) } });
        if (mode === "e2ee") await enrollE2eeFixtureAccount(person.id, secret);
        const stranger = await db.account.create({ data: { encryptionMode: "plain" } });
        const signingKey = installationKeyPairFixture();
        const installationId = crypto.randomUUID();
        const machine = await db.machine.create({ data: { id: crypto.randomUUID(), accountId: person.id, active: true, installationId,
            installationMlDsa65PublicKey: new Uint8Array(signingKey.publicKey), metadataVersion: 1,
            metadata: encodePlainMachineStoredContent({ host: "controller", platform: "linux", happyCliVersion: "test",
                homeDir: "/home/controller", happyHomeDir: "/home/controller/.happier" }),
            dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, "base64") } });
        const signIn = (accountId: string) => auth.createToken(accountId, undefined, { kind: "account", authority: "present_user", signIn: { none: "readiness" } });
        const token = await signIn(person.id);
        const credentials: Credentials = { token, encryption: mode === "plain" ? null
            : { type: "dataKey", machineKey, publicKey, contentRoot: deriveAccountContentRootV2(secret) } };
        const app = createAuthenticatedTestApp({ authentication: "real" });
        const requests: string[] = [];
        app.addHook("onResponse", async (request, reply) => { requests.push(`${request.method} ${request.url} ${reply.statusCode}`); });
        registerAccountEncryptionRoutes(app);
        registerAccountSettingsRoutes(app);
        registerSavedSecretResourceRoutes(app);
        registerPrivateLabelRecipientCensusRoute(app);
        pluginDataRoutes(app);
        registerPluginAvailabilityRoutes(app);
        changesRoutes(app);
        artifactsRoutes(app);
        machinesRoutes(app);
        registerReportRoutes(app);
        featuresRoutes(app);
        const closeSocket = startSocket(app);
        const serverHttpBaseUrl = await app.listen({ host: "127.0.0.1", port: 0 });
        const cli = await loadSources();
        // The computer's stored sign-in is read from its own disk.
        const storedSignIn = vi.spyOn(await load("../../../../cli/src/persistence") as { readStoredCredentials(): Promise<Credentials | null> }, "readStoredCredentials")
            .mockResolvedValue(credentials);
        // The saved login's file is read here: the database's own Worker needs its built entry.
        const fileDatabase = vi.spyOn(await load("../../../../../packages/plugins/database-workbench/src/sqlite") as { openSqliteConnection(path: string): Promise<object> }, "openSqliteConnection")
            .mockImplementation(async path => {
                const database = cli.openSqliteDatabaseSync(path);
                return { normalizeStatementShape: (sql: string) => sql, close: async () => database.close(),
                    execute: async (input: object) => cli.executeSqliteOperation(input, ({ text, values }) => {
                        const statement = database.prepare(text);
                        return { columns: statement.columns(), rows: statement.values(...values), changes: null };
                    }) };
            });
        const serverIdentityId = await getOrCreateServerIdentityId(process.env);
        const home = { serverId: cli.configuration.activeServerId, serverIdentityId, serverHttpBaseUrl };
        const invocationHome = { serverId: home.serverId, serverApiUrl: serverHttpBaseUrl };

        const artifacts = (owner: Credentials) => cli.createCredentialedAccountArtifactStore(owner, { serverIdentityId });
        const save = async (owner: Credentials, item: Readonly<{ artifactId?: string; header: Record<string, unknown>; body: string }>) =>
            (await cli.runWithServerHttpBaseUrl(serverHttpBaseUrl, () => artifacts(owner).create(item))).artifactId;
        const view = (title: string) => cli.encodeAnalyticsViewArtifact({ title, presentation: { kind: "table" },
            source: { kind: "database-query", savedQuery: { ownerAccountId: person.id, rowId: "revenue", revision: 1 } } });
        const own = await save(credentials, view("Revenue"));
        const foreign = await save({ token: await signIn(stranger.id), encryption: null }, view("Somebody else's figures"));
        const boardId = crypto.randomUUID();
        const surface = { pluginId: cli.plugin.manifest.id, localId: "saved-view" };
        const board = WorkBoardV1Schema.parse({ id: boardId, name: "Monday", source: { picked: [] }, positionsByItemRef: {}, pinnedInSessions: false,
            widgets: [["own", own], ["foreign", foreign]].map(([id, artifactId]) => ({ kind: "widget", size: "medium",
                ref: { surface: { serverId: serverIdentityId, accountId: person.id, owner: { kind: "workBoard", boardId } }, instanceId: id },
                instance: { v: 1, id, displayName: id, definition: { kind: "installed", surface }, bindings: { artifactId: { kind: "value", value: artifactId } } } })) });
        await save(credentials, { artifactId: boardId, header: buildWorkBoardArtifactHeaderV1(board), body: JSON.stringify(board) });

        // Only the database's own server is replaced, by a file. The saved query, its connection and its login are read from the Home.
        const orders = cli.openSqliteDatabaseSync(databasePath);
        orders.exec("CREATE TABLE orders (revenue INTEGER); INSERT INTO orders VALUES (4242)");
        orders.close();
        const writes = await db.account.findUniqueOrThrow({ where: { id: person.id }, select: { accountScopedWriteV2At: true } });
        const writePolicy = admitAccountWritePolicy({ mode, accountScopedWriteV2At: writes.accountScopedWriteV2At?.getTime() ?? null });
        const { keyEnvelopes, ...login } = await cli.runWithServerHttpBaseUrl(serverHttpBaseUrl, () => cli.prepareSavedSecretResourceCreateForOperation({
            credentials, accountId: person.id, accountMode: mode, resourceId: `orders-login-${mode}`, displayName: "Orders", kind: "other",
            value: pathToFileURL(databasePath).href }));
        expect(await inTx(tx => createSavedSecretResourceInTx(tx, { ...login, accountId: person.id, keyEnvelopes: keyEnvelopes?.map(envelope => ({
            ...envelope, encryptedDataKey: Buffer.from(envelope.encryptedDataKey, "base64") })) }))).toMatchObject({ ok: true });
        const connectionRef = { ownerAccountId: person.id, connectionId: "orders" };
        await storePluginRows(person.id, cli.databasePlugin, {
            "database-connections": { ...connectionRef, label: "Orders", engine: "sqlite", savedSecretRef: formatSharedSavedSecretRefV1(`orders-login-${mode}`), placement: "machine",
                agentAccess: "read", originMachine: { machineId: machine.id, installationId },
                originScope: { kind: "machine", accountId: person.id, serverId: serverIdentityId } },
            "saved-database-queries": { rowId: "revenue", events: [], body: { ownerAccountId: person.id, rowId: "revenue", revision: 1, connectionRef,
                queryId: "revenue", label: "Revenue", visibility: "private", parameters: [], sql: "SELECT revenue FROM orders" } },
        }, { encryptionMode: mode, material: cli.resolveCliAccountScopedCryptoMaterial(credentials), writePolicy });
        const readAssets = async ({ manifest }: Plugin, folder: string) => Object.fromEntries(await Promise.all((manifest.contributes.resources ?? [])
            .flatMap(resource => "path" in resource && typeof resource.path === "string" ? [resource.path] : []).map(async path =>
                [path, await readFile(new URL(`../../../../../packages/plugins/${folder}/${path}`, import.meta.url))] as const)));
        const signing = { externalActionMachineRequestPrivateKey: signingKey.secretKey, externalActionMachineInstallationId: installationId };
        // A running daemon keeps its Account's settings loaded.
        await cli.runWithServerHttpBaseUrl(invocationHome, () => cli.bootstrapAccountSettingsContext({ credentials, mode: "blocking", refresh: "force" }));
        const runtime = await cli.runWithServerHttpBaseUrl(invocationHome, async () => cli.createAuthoredAdmittedPluginRuntimeFixture({
            controller: cli.pluginReloadController,
            plugins: await Promise.all(([[cli.plugin, "analytics-views"], [cli.databasePlugin, "database-workbench"]] as const).map(async ([plugin, folder]) => ({
                manifest: plugin.manifest, instantiateCommittedModule: () => ({ activate: plugin.activate, collectionMigrations: plugin.collectionMigrations }),
                files: { ...await readAssets(plugin, folder), [plugin.manifest.entrypoints.daemon]: "export function activate() {}" } }))),
            runtimeOptions: { externalActionHomeBinding: { serverId: home.serverId, serverIdentityId, ...signing },
                resolveCurrentMachineId: () => machine.id,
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
                        attribution: { serverId: home.serverId, accountId: person.id, machineId: machine.id, installationId } } });
                const authorization = custody && await cli.projectExternalActionRequesterHttpAuthorization({ authorization: custody, ...home,
                    target, installationId, privateKey: signingKey.secretKey, rootAdmitted: true, resolvedTargetAdmitted: true });
                if (!authorization) throw new Error("Expected the person's admitted custody");
                const host = { token, credentials, ...home, ...signing };
                const deps = { ...cli.createUnavailableActionTransportDeps(), ...cli.createAccountServerActionDeps(host),
                    ...cli.createCliActionDeps({ ...host, sessionId: "", mode, ctx: null, runtimeActionMachineId: machine.id,
                        machineActionDirectTargetTransport }) };
                return await cli.runWithServerHttpBaseUrl(invocationHome, () => createActionExecutor(deps).execute(actionId, input, {
                    surface: "ui", authority: "present_user", bypassApprovals: true, actionRequestId: requestId, ...home,
                    externalActionTarget: target, externalActionContinuation: true, externalActionExecutionAuthorization: authorization,
                    machineAdmission: { actorAccountId: person.id, custodianAccountId: person.id, machineId: machine.id, installationId, role: "manage", encryptionMode: mode } }));
            };
            const keyDeliveries = () => requests.filter(request => request.includes("/access/recipients"));
            const deliveriesBefore = keyDeliveries().length;
            const digest = await press(REPORTS_BOARD_DIGEST_ACTION_ID_V1, { boardId, channels: [], ...(mode === "e2ee" ? { discloseSnapshotToHomeForRender: true } : {}) });
            expect(digest, JSON.stringify({ digest, requests })).toMatchObject({ ok: true, result: { artifactId: expect.any(String) } });
            if (!digest.ok) return;
            expect(keyDeliveries()).toHaveLength(deliveriesBefore);
            const { artifactId } = digest.result as { artifactId: string };
            const stored = await cli.runWithServerHttpBaseUrl(serverHttpBaseUrl, () => artifacts(credentials).read(artifactId));
            const report = BoardReportSnapshotV1Schema.parse(JSON.parse(stored!.body));
            expect(report.widgets.map(widget => [widget.title, widget.kind]), JSON.stringify({ report, requests }))
                .toEqual([["own", "snapshot"], ["foreign", "failure"]]);
            expect(digest.result).toMatchObject({ unavailableWidgets: 1 });
            expect(JSON.stringify(report.widgets[0])).toContain("4242");
            expect(JSON.stringify(report)).not.toContain("Somebody else's figures");
            if (mode === "plain") {
                const updatedOrders = cli.openSqliteDatabaseSync(databasePath);
                try {
                    updatedOrders.exec("UPDATE orders SET revenue = 7373");
                } finally {
                    updatedOrders.close();
                }
                async function renderPdfText(payload: ReportSnapshotRenderRequestV1) {
                    const response = await app.inject({ method: "POST", url: REPORT_SNAPSHOT_RENDER_PATH_V1,
                        headers: { authorization: `Bearer ${token}` }, payload });
                    expect(response.statusCode).toBe(200);
                    const rendered = ReportSnapshotRenderResponseV1Schema.parse(response.json());
                    const pdf = rendered.attachments.find(attachment => attachment.mime === "application/pdf");
                    if (!pdf) throw new Error("Missing report PDF");
                    const document = getDocument({ data: Uint8Array.from(Buffer.from(pdf.bytesBase64, "base64")) });
                    try {
                        const text = await (await (await document.promise).getPage(1)).getTextContent();
                        return text.items.flatMap(item => "str" in item ? [item.str] : []).join(" ");
                    } finally {
                        await document.destroy();
                    }
                }
                const downloaded = await renderPdfText({ shownSnapshot: report });
                expect(downloaded).toContain("4242");
                expect(downloaded).not.toContain("7373");
                const nextDigest = await press(REPORTS_BOARD_DIGEST_ACTION_ID_V1, { boardId, channels: [] });
                if (!nextDigest.ok) throw new Error(`Digest failed: ${nextDigest.errorCode}`);
                const nextArtifact = (nextDigest.result as { artifactId: string }).artifactId;
                const digestPdf = await renderPdfText({ artifactId: nextArtifact, pdf: true });
                expect(digestPdf).toContain("7373");
                expect(digestPdf).not.toContain("4242");
            }
            // An ordinary open still looks up the View's recipients. It is shared with nobody here, so no key is delivered.
            const readBefore = keyDeliveries().length;
            expect(await press("artifact.get", { artifactId: own })).toMatchObject({ ok: true, result: { artifact: { artifactId: own } } });
            expect(keyDeliveries().slice(readBefore)).toEqual(mode === "e2ee" ? [`GET /v1/artifacts/${own}/access/recipients 200`] : []);
        } finally {
            storedSignIn.mockRestore();
            fileDatabase.mockRestore();
            cli.clearActiveAccountSettingsSnapshot();
            await runtime.dispose();
            await closeSocket();
            await stopLocalMachinePresenceTimeout();
            await app.close();
            await rm(directory, { recursive: true, force: true });
        }
    }, 180_000);
});
