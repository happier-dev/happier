import { readStoredSessionPaneUrlState, writeStoredSessionPaneUrlState } from "@/components/sessions/panes/url/sessionPaneStoredState";
import { afterEach, describe, expect, it, vi } from "vitest";

const mmkvSetSpy = vi.fn();
const mmkvDeleteSpy = vi.fn();
const mmkvBacking = new Map<string, string | number | boolean>();

vi.mock("react-native", async (importOriginal) => {
    const actual = await importOriginal<Record<string, unknown>>();
    return { ...actual, Platform: { ...(actual.Platform as object), OS: "web" } };
});

vi.mock("react-native-mmkv", () => ({
    MMKV: class MockMMKV {
        set(key: string, value: string | number | boolean) {
            mmkvSetSpy(key, value);
            mmkvBacking.set(key, value);
        }
        getString(key: string) {
            const v = mmkvBacking.get(key);
            return typeof v === "string" ? v : undefined;
        }
        getNumber(key: string) {
            const v = mmkvBacking.get(key);
            return typeof v === "number" ? v : undefined;
        }
        getBoolean(key: string) {
            const v = mmkvBacking.get(key);
            return typeof v === "boolean" ? v : undefined;
        }
        contains(key: string) {
            return mmkvBacking.has(key);
        }
        delete(key: string) {
            mmkvDeleteSpy(key);
            mmkvBacking.delete(key);
        }
        getAllKeys() {
            return Array.from(mmkvBacking.keys());
        }
        clearAll() {
            mmkvBacking.clear();
        }
    },
}));

describe("W79-STORAGE-PG-SQLITE-MMKV-EFFICIENCY-P2: UI local storage efficiency", () => {
    afterEach(() => {
        mmkvSetSpy.mockClear();
        mmkvDeleteSpy.mockClear();
        mmkvBacking.clear();
        vi.resetModules();
    });

    it("1. persistenceStorage deduplicates unchanged string/boolean/number writes and absent deletes on web too", async () => {
        const { getPersistenceStorage } = await import("./persistenceStorage");
        const storage = getPersistenceStorage();

        // First writes persist (including false/0 on absent keys).
        storage.set("k_str", "hello");
        storage.set("k_bool", false);
        storage.set("k_num", 0);
        expect(mmkvSetSpy).toHaveBeenCalledTimes(3);

        // 20 unchanged rewrites + 20 absent deletes must perform 0 underlying writes/deletes.
        mmkvSetSpy.mockClear();
        mmkvDeleteSpy.mockClear();
        for (let i = 0; i < 20; i++) {
            storage.set("k_str", "hello");
            storage.set("k_bool", false);
            storage.set("k_num", 0);
            storage.delete("k_missing");
        }
        console.log(`[W79_METRIC] ui_persistence_noop_sets=${mmkvSetSpy.mock.calls.length} ui_persistence_absent_deletes=${mmkvDeleteSpy.mock.calls.length}`);
        expect(mmkvSetSpy).toHaveBeenCalledTimes(0);
        expect(mmkvDeleteSpy).toHaveBeenCalledTimes(0);
    });

    it("2. sessionPaneStoredState caches sessionStorage probe instead of writing 2x on every read/write", async () => {
        const map = new Map<string, string>();
        const setItem = vi.fn((k: string, v: string) => { map.set(k, v); });
        const removeItem = vi.fn((k: string) => { map.delete(k); });
        const getItem = vi.fn((k: string) => map.get(k) ?? null);
        const fakeSessionStorage = {
            getItem,
            setItem,
            removeItem,
            clear: () => map.clear(),
            key: () => null,
            length: 0,
        } as unknown as Storage;
        const prev = (globalThis as { sessionStorage?: Storage }).sessionStorage;
        (globalThis as { sessionStorage?: Storage }).sessionStorage = fakeSessionStorage;
        try {
            const sample = { rightTabId: "files" } as any;
            writeStoredSessionPaneUrlState("scope-1", sample);
            setItem.mockClear();
            removeItem.mockClear();

            for (let i = 0; i < 20; i++) {
                readStoredSessionPaneUrlState("scope-1");
                writeStoredSessionPaneUrlState("scope-1", sample);
            }
            const totalMutations = setItem.mock.calls.length + removeItem.mock.calls.length;
            console.log(`[W79_METRIC] ui_session_pane_probe_mutations_40ops=${totalMutations}`);
            expect(totalMutations).toBe(0);
        } finally {
            (globalThis as { sessionStorage?: Storage }).sessionStorage = prev;
        }
    });

    it("3. releaseNotes/storage skips redundant multi-KB manifest/asset-index writes and subscriber notifications", async () => {
        const mod = await import("@/changelog/releaseNotes/storage");
        const notifications = vi.fn();
        const unsub = mod.subscribeReleaseNotesRuntime(notifications);
        try {
            const bigManifest = JSON.stringify({ releases: Array.from({ length: 50 }, (_, i) => ({ id: `r${i}`, body: "x".repeat(200) })) });
            const bigAssetIndex = JSON.stringify({ assets: Array.from({ length: 50 }, (_, i) => ({ id: `a${i}`, url: "https://cdn.example/" + "y".repeat(120) })) });
            mod.setCachedManifestRaw(bigManifest);
            mod.setCachedAssetIndexRaw(bigAssetIndex);
            mod.setLastSeenReleaseId("r49");
            mod.setMigrationSeededReleaseId("r49");
            mod.setLegacyChangelogAutoSeenBaseline("r48");

            mmkvSetSpy.mockClear();
            mmkvDeleteSpy.mockClear();
            notifications.mockClear();

            for (let i = 0; i < 10; i++) {
                mod.setCachedManifestRaw(bigManifest);
                mod.setCachedAssetIndexRaw(bigAssetIndex);
                mod.setLastSeenReleaseId("r49");
                mod.setMigrationSeededReleaseId("r49");
                mod.setLegacyChangelogAutoSeenBaseline("r48");
            }
            const bigBlobWrites = mmkvSetSpy.mock.calls.filter(([k]) =>
                k === "release-notes-cached-manifest-v1"
                || k === "release-notes-cached-asset-index-v1"
                || k === "release-notes-last-seen-release-id"
                || k === "release-notes-migration-seeded-release-id"
                || k === "release-notes-legacy-changelog-auto-seen-baseline",
            );
            console.log(`[W79_METRIC] ui_release_notes_noop_blob_writes=${bigBlobWrites.length} notifications=${notifications.mock.calls.length}`);
            expect(bigBlobWrites).toHaveLength(0);
            expect(notifications).toHaveBeenCalledTimes(0);

            // Clearing already-absent key does 0 deletes and 0 notifications.
            mod.clearLastSeenReleaseId();
            mmkvDeleteSpy.mockClear();
            notifications.mockClear();
            mod.clearLastSeenReleaseId();
            expect(mmkvDeleteSpy).toHaveBeenCalledTimes(0);
            expect(notifications).toHaveBeenCalledTimes(0);
        } finally {
            unsub();
        }
    });

    it("4. onboarding/showcase/storage skips redundant MMKV writes and subscriber notifications", async () => {
        const mod = await import("@/onboarding/showcase/storage");
        const notifications = vi.fn();
        const unsub = mod.subscribeShowcaseSeenVersion(notifications);
        try {
            mod.markShowcaseAwaitingSignIn();
            mmkvSetSpy.mockClear();
            mod.markShowcaseAwaitingSignIn();
            expect(mmkvSetSpy).toHaveBeenCalledTimes(0);

            mod.setShowcaseSeenVersion("v1");
            mmkvSetSpy.mockClear();
            mmkvDeleteSpy.mockClear();
            notifications.mockClear();
            for (let i = 0; i < 10; i++) {
                mod.setShowcaseSeenVersion("v1");
            }
            console.log(`[W79_METRIC] ui_showcase_noop_writes=${mmkvSetSpy.mock.calls.length + mmkvDeleteSpy.mock.calls.length} notifications=${notifications.mock.calls.length}`);
            expect(mmkvSetSpy).toHaveBeenCalledTimes(0);
            expect(mmkvDeleteSpy).toHaveBeenCalledTimes(0);
            expect(notifications).toHaveBeenCalledTimes(0);

            mod.clearShowcaseSeenVersion();
            mmkvDeleteSpy.mockClear();
            notifications.mockClear();
            mod.clearShowcaseSeenVersion();
            expect(mmkvDeleteSpy).toHaveBeenCalledTimes(0);
            expect(notifications).toHaveBeenCalledTimes(0);
        } finally {
            unsub();
        }
    });
});
