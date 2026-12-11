import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("react-native", async () =>
    (await import("@/dev/testkit/mocks/reactNative")).createReactNativeWebMock(),
);
vi.mock("react-native-unistyles", async () =>
    (await import("@/dev/testkit/mocks/unistyles")).createUnistylesMock(),
);
vi.mock("@/sync/domains/state/browserRecordStorage", async () =>
    (await import("@/dev/testkit/mocks/browserRecordStorage")).createBrowserRecordStorageModuleMock(),
);

import { AcpBackendDefinitionV1Schema } from "@happier-dev/protocol/acp/catalog/settingsV1";
import { ProfileRecordV1Schema } from "@happier-dev/protocol/profiles/profileRecordV1";
import type { SavedSecretCatalogEntryV1 } from "@happier-dev/protocol/account/settings/savedSecretCatalogV1";

import { replayHomeCredentialMutation } from "@/auth/storage/tokenStorage";
import * as homeAccountChange from "@/sync/runtime/orchestration/homeAccountChange";
import {
    applySavedSecretCatalogPage,
    getMaterializedSavedSecret,
    getSavedSecretCatalogSnapshot,
    readSavedSecretCatalogEntry,
    resetSavedSecretCatalogSnapshotsForTests,
} from "./savedSecretCatalogSnapshot";
import {
    applyPromptLibraryCatalogSnapshot,
    getPromptLibraryCatalogSnapshot,
    resetPromptLibraryCatalogSnapshotsForTests,
} from "./promptLibraryCatalogSnapshot";
import {
    applyAcknowledgedAcpCatalog,
    getAcpCatalogSnapshot,
    resetAcpCatalogSnapshotsForTests,
} from "./acpCatalogSnapshot";
import {
    applyProfileCatalogSnapshot,
    getProfileCatalogSnapshot,
    resetProfileCatalogSnapshotsForTests,
} from "./profileCatalogSnapshot";
import {
    applyRemoteHostCatalogSnapshot,
    getRemoteHostCatalogSnapshot,
    resetRemoteHostCatalogSnapshotsForTests,
} from "./remoteHostCatalogSnapshot";

async function forceGcAndSettle(): Promise<void> {
    for (let i = 0; i < 4; i += 1) {
        global.gc?.();
        await new Promise<void>((resolve) => setTimeout(resolve, 10));
    }
    global.gc?.();
}

function trackCredentialObservers() {
    let activeObservers = 0;
    const origSubscribe = homeAccountChange.subscribeHomeCredentialChange;
    vi.spyOn(homeAccountChange, "subscribeHomeCredentialChange").mockImplementation((observer) => {
        activeObservers += 1;
        const unsub = origSubscribe(observer);
        let active = true;
        return () => {
            if (!active) return;
            active = false;
            activeObservers -= 1;
            unsub();
        };
    });
    return () => activeObservers;
}

afterEach(() => {
    resetSavedSecretCatalogSnapshotsForTests();
    resetPromptLibraryCatalogSnapshotsForTests();
    resetAcpCatalogSnapshotsForTests();
    resetProfileCatalogSnapshotsForTests();
    resetRemoteHostCatalogSnapshotsForTests();
    vi.restoreAllMocks();
});

describe("w87 UI settings catalog lifecycle memory leak closure pass #5", () => {
    it("U1: savedSecretCatalogSnapshot evicts departed Home snapshots, materialized secrets, and references on accountLeft", async () => {
        const readActiveObservers = trackCredentialObservers();
        const HOMES = 100;
        const secretRefs: WeakRef<object>[] = [];

        const liveScope = { serverId: "sec-live-home", accountId: "sec-live-acct" };
        const liveRef = "happier:shared-secret:v1:live-res";
        const makeEntry = (ref: string, i: number): SavedSecretCatalogEntryV1 => ({
            ref,
            source: "shared_resource",
            relationship: "recipient",
            name: `Secret ${i}`,
            kind: "apiKey",
            encryptionMode: null,
            owner: null,
            accessSources: [],
            audience: null,
            ownerAccountId: `owner-${i}`,
            revision: 1,
            materialStatus: "ready",
            capabilities: { use: true, rename: false, rotate: false, manageAccess: false, delete: false },
        });

        applySavedSecretCatalogPage({
            scope: liveScope,
            entries: [makeEntry(liveRef, -1)],
            observedAt: 1,
            materializedSecrets: [{
                id: liveRef,
                name: "Live Secret",
                kind: "apiKey",
                createdAt: 1,
                updatedAt: 1,
                encryptedValue: { _isSecretValue: true, value: "live-value" },
            }],
        });

        const populateAndDepart = (i: number) => {
            const serverId = `sec-home-${i}`;
            const scope = { serverId, accountId: `sec-acct-${i}` };
            const ref = `happier:shared-secret:v1:res-${i}`;
            const secret = {
                id: ref,
                name: `Secret ${i}`,
                kind: "apiKey" as const,
                createdAt: 1,
                updatedAt: 1,
                encryptedValue: { _isSecretValue: true as const, value: "s".repeat(16 * 1024) },
            };
            secretRefs.push(new WeakRef(secret));
            applySavedSecretCatalogPage({
                scope,
                entries: [makeEntry(ref, i)],
                observedAt: i + 1,
                materializedSecrets: [secret],
            });
            replayHomeCredentialMutation({
                kind: "credentials_removed",
                serverId,
                serverUrl: `https://${serverId}.example.test`,
            });
        };

        for (let i = 0; i < HOMES; i += 1) {
            populateAndDepart(i);
        }

        let readableSnapshots = 0;
        let readableSecrets = 0;
        let readableRefs = 0;
        for (let i = 0; i < HOMES; i += 1) {
            const scope = { serverId: `sec-home-${i}`, accountId: `sec-acct-${i}` };
            const ref = `happier:shared-secret:v1:res-${i}`;
            if (getSavedSecretCatalogSnapshot(scope) !== null) readableSnapshots += 1;
            if (getMaterializedSavedSecret(scope, ref) !== null) readableSecrets += 1;
            if (readSavedSecretCatalogEntry(scope, ref) !== null) readableRefs += 1;
        }

        // Unrelated live Home must remain completely intact.
        expect(getSavedSecretCatalogSnapshot(liveScope)).not.toBeNull();
        expect(getMaterializedSavedSecret(liveScope, liveRef)).not.toBeNull();

        // Depart the live Home as well and confirm observer auto-unsubscribes.
        replayHomeCredentialMutation({
            kind: "credentials_removed",
            serverId: liveScope.serverId,
            serverUrl: "https://sec-live-home.example.test",
        });

        await forceGcAndSettle();
        const retainedSecrets = secretRefs.filter((r) => r.deref() !== undefined).length;
        const activeObservers = readActiveObservers();
        console.log(
            `[METRIC][U1] homes=${HOMES} readableSnapshots=${readableSnapshots} readableSecrets=${readableSecrets} readableRefs=${readableRefs} retainedSecrets=${retainedSecrets} activeObservers=${activeObservers}`,
        );

        expect(readableSnapshots).toBe(0);
        expect(readableSecrets).toBe(0);
        expect(readableRefs).toBe(0);
        expect(activeObservers).toBe(0);
        if (typeof global.gc === "function") {
            expect(retainedSecrets).toBe(0);
        }
    });

    it("U2: promptLibraryCatalogSnapshot evicts departed Home snapshots on accountLeft and tears down subscription", async () => {
        const readActiveObservers = trackCredentialObservers();
        const HOMES = 100;
        const payloadRefs: WeakRef<object>[] = [];

        const populateAndDepart = (i: number) => {
            const serverId = `prompt-home-${i}`;
            const scope = { serverId, accountId: `prompt-acct-${i}` };
            const foldersValue = {
                v: 1 as const,
                folders: [{ id: `f-${i}`, name: "p".repeat(16 * 1024) }],
            };
            payloadRefs.push(new WeakRef(foldersValue));
            applyPromptLibraryCatalogSnapshot(
                scope,
                {
                    catalog: {
                        status: "ready",
                        rows: [{ record: { key: "folders", value: foldersValue }, revision: 1 }],
                        tombstones: [],
                        diagnostics: [],
                    },
                    rawSettings: {},
                    sourceSettingsVersion: 1,
                },
                true,
            );
            replayHomeCredentialMutation({
                kind: "credentials_removed",
                serverId,
                serverUrl: `https://${serverId}.example.test`,
            });
        };

        for (let i = 0; i < HOMES; i += 1) {
            populateAndDepart(i);
        }

        let readableAfterDeparture = 0;
        for (let i = 0; i < HOMES; i += 1) {
            const scope = { serverId: `prompt-home-${i}`, accountId: `prompt-acct-${i}` };
            if (getPromptLibraryCatalogSnapshot(scope) !== null) readableAfterDeparture += 1;
        }

        await forceGcAndSettle();
        const retainedPayloads = payloadRefs.filter((r) => r.deref() !== undefined).length;
        const activeObservers = readActiveObservers();
        console.log(
            `[METRIC][U2] homes=${HOMES} readableAfterDeparture=${readableAfterDeparture} retainedPayloads=${retainedPayloads} activeObservers=${activeObservers}`,
        );

        expect(readableAfterDeparture).toBe(0);
        expect(activeObservers).toBe(0);
        if (typeof global.gc === "function") {
            expect(retainedPayloads).toBe(0);
        }
    });

    it("U3: acpCatalogSnapshot evicts departed Home snapshots on accountLeft and tears down subscription", async () => {
        const readActiveObservers = trackCredentialObservers();
        const HOMES = 100;
        const defRefs: WeakRef<object>[] = [];

        const populateAndDepart = (i: number) => {
            const serverId = `acp-home-${i}`;
            const scope = { serverId, accountId: `acp-acct-${i}` };
            const def = AcpBackendDefinitionV1Schema.parse({
                id: `agent-${i}`,
                name: `agent-${i}`,
                title: "a".repeat(16 * 1024),
                launch: { kind: "command", command: "agent", args: [] },
                createdAt: 1,
                updatedAt: 1,
            });
            defRefs.push(new WeakRef(def));
            applyAcknowledgedAcpCatalog(scope, { v: 1, definitions: [def] }, 1, true);
            replayHomeCredentialMutation({
                kind: "credentials_removed",
                serverId,
                serverUrl: `https://${serverId}.example.test`,
            });
        };

        for (let i = 0; i < HOMES; i += 1) {
            populateAndDepart(i);
        }

        let readableAfterDeparture = 0;
        for (let i = 0; i < HOMES; i += 1) {
            const scope = { serverId: `acp-home-${i}`, accountId: `acp-acct-${i}` };
            if (getAcpCatalogSnapshot(scope) !== null) readableAfterDeparture += 1;
        }

        await forceGcAndSettle();
        const retainedDefs = defRefs.filter((r) => r.deref() !== undefined).length;
        const activeObservers = readActiveObservers();
        console.log(
            `[METRIC][U3] homes=${HOMES} readableAfterDeparture=${readableAfterDeparture} retainedDefs=${retainedDefs} activeObservers=${activeObservers}`,
        );

        expect(readableAfterDeparture).toBe(0);
        expect(activeObservers).toBe(0);
        if (typeof global.gc === "function") {
            expect(retainedDefs).toBe(0);
        }
    });

    it("U4: profileCatalogSnapshot evicts departed Home snapshots and artifact maps on accountLeft", async () => {
        const readActiveObservers = trackCredentialObservers();
        const HOMES = 100;
        const artifactRefs: WeakRef<object>[] = [];

        const populateAndDepart = (i: number) => {
            const serverId = `prof-home-${i}`;
            const scope = { serverId, accountId: `prof-acct-${i}` };
            const record = ProfileRecordV1Schema.parse({
                v: 1,
                id: `p-${i}`,
                definition: { kind: "artifact", artifactId: `a-${i}` },
                enabled: true,
                promptStack: [],
                secretBindings: {},
            });
            const artifact = {
                artifactId: `a-${i}`,
                header: { kind: "launch-profile.v1" as const },
                body: "b".repeat(16 * 1024),
                revision: { headerVersion: 1, bodyVersion: 1 },
            };
            artifactRefs.push(new WeakRef(artifact));
            applyProfileCatalogSnapshot(
                scope,
                {
                    status: "ready",
                    authority: "inactive",
                    source: "destination",
                    control: null,
                    controlRevision: "absent",
                    records: [{ record, revision: 1 }],
                    diagnostics: [],
                    referenceGuardRevision: 1,
                },
                true,
                new Map([[`a-${i}`, artifact]]),
            );
            replayHomeCredentialMutation({
                kind: "credentials_removed",
                serverId,
                serverUrl: `https://${serverId}.example.test`,
            });
        };

        for (let i = 0; i < HOMES; i += 1) {
            populateAndDepart(i);
        }

        let readableAfterDeparture = 0;
        for (let i = 0; i < HOMES; i += 1) {
            const scope = { serverId: `prof-home-${i}`, accountId: `prof-acct-${i}` };
            if (getProfileCatalogSnapshot(scope) !== null) readableAfterDeparture += 1;
        }

        await forceGcAndSettle();
        const retainedArtifacts = artifactRefs.filter((r) => r.deref() !== undefined).length;
        const activeObservers = readActiveObservers();
        console.log(
            `[METRIC][U4] homes=${HOMES} readableAfterDeparture=${readableAfterDeparture} retainedArtifacts=${retainedArtifacts} activeObservers=${activeObservers}`,
        );

        expect(readableAfterDeparture).toBe(0);
        expect(activeObservers).toBe(0);
        if (typeof global.gc === "function") {
            expect(retainedArtifacts).toBe(0);
        }
    });

    it("U5: remoteHostCatalogSnapshot evicts departed Home snapshots on accountLeft and tears down subscription", async () => {
        const readActiveObservers = trackCredentialObservers();
        const HOMES = 100;
        const hostRefs: WeakRef<object>[] = [];

        const populateAndDepart = (i: number) => {
            const serverId = `rh-home-${i}`;
            const scope = { serverId, accountId: `rh-acct-${i}` };
            const host = {
                id: `host-${i}`,
                name: "h".repeat(16 * 1024),
                ssh: { target: `dev-${i}@example.test`, authMode: "agent" as const },
                createdAt: 1,
                updatedAt: 1,
                lastUsedAt: null,
            };
            hostRefs.push(new WeakRef(host));
            applyRemoteHostCatalogSnapshot(
                scope,
                { status: "ready", hosts: [host], diagnostics: [], revision: 1 },
                true,
            );
            replayHomeCredentialMutation({
                kind: "credentials_removed",
                serverId,
                serverUrl: `https://${serverId}.example.test`,
            });
        };

        for (let i = 0; i < HOMES; i += 1) {
            populateAndDepart(i);
        }

        let readableAfterDeparture = 0;
        for (let i = 0; i < HOMES; i += 1) {
            const scope = { serverId: `rh-home-${i}`, accountId: `rh-acct-${i}` };
            if (getRemoteHostCatalogSnapshot(scope) !== null) readableAfterDeparture += 1;
        }

        await forceGcAndSettle();
        const retainedHosts = hostRefs.filter((r) => r.deref() !== undefined).length;
        const activeObservers = readActiveObservers();
        console.log(
            `[METRIC][U5] homes=${HOMES} readableAfterDeparture=${readableAfterDeparture} retainedHosts=${retainedHosts} activeObservers=${activeObservers}`,
        );

        expect(readableAfterDeparture).toBe(0);
        expect(activeObservers).toBe(0);
        if (typeof global.gc === "function") {
            expect(retainedHosts).toBe(0);
        }
    });
});
