import { afterEach, describe, expect, it, vi } from "vitest";

import {
    hydrateComposerDraftReferencesFromMessage,
    placePositionlessComposerReferences,
} from "./composerScopeAdapters";
import { recordComposerReferencePublication } from "./composerReferenceInsertion";
import { buildSessionFolderTreeFromFilteredFolders } from "@/sync/domains/session/folders/tree";
import { applySessionFolderTreeToSessionListIndex } from "@/sync/domains/session/folders/sessionListFolders";
import {
    formatTranscriptNavigationClockTime,
    formatTranscriptNavigationDay,
} from "@/components/sessions/transcript/navigation/transcriptNavigationTimeFormat";
import { serializeMarkdownTableAlignedText } from "@/components/markdown/table/serializeMarkdownTable";

afterEach(() => {
    vi.restoreAllMocks();
});

describe("W66-UI-CORE-P5 algorithm & Hermes-safe Intl cost contracts", () => {
    it("recordComposerReferencePublication indexes references in O(R + I) instead of O(I * R) find scans", () => {
        const count = 200;
        const parts: string[] = [];
        const refs: Array<{ kind: string; ref: string; token: string; label: string; start: number; end: number }> = [];
        let cursor = 0;
        for (let i = 0; i < count; i += 1) {
            const token = `@ref${i}`;
            parts.push(token);
            refs.push({ kind: "file", ref: `file:${i}`, token, label: `ref${i}`, start: cursor, end: cursor + token.length });
            cursor += token.length + 1;
        }
        const text = parts.join(" ");
        let elementReads = 0;
        const trackedRefs = new Proxy(refs, {
            get(target, prop, receiver) {
                if (typeof prop === "string" && /^\d+$/.test(prop)) elementReads += 1;
                return Reflect.get(target, prop, receiver);
            },
        });
        const insertedRefs = refs.map(r => r.ref);
        recordComposerReferencePublication({
            scope: { serverId: "srv-1", accountId: "acc-1" },
            next: { text, references: trackedRefs },
            insertedRefs,
        });
        // O(R) index reads each reference once (~200); O(I * R) find reads ~20,000 times.
        expect(elementReads).toBeLessThanOrEqual(count * 3);
    });

    it("placePositionlessComposerReferences and hydrateComposerDraftReferencesFromMessage avoid O(N^2) overlap scans", () => {
        const count = 250;
        const tokens: string[] = [];
        const rawRefs: Array<{ kind: string; ref: string; token: string; label: string }> = [];
        for (let i = 0; i < count; i += 1) {
            const token = `[Item ${i}](happier-ref:file:item-${i})`;
            tokens.push(token);
            rawRefs.push({ kind: "file", ref: `file:item-${i}`, token, label: `Item ${i}` });
        }
        const text = tokens.join(" ");
        const someSpy = vi.spyOn(Array.prototype, "some");
        const placed = placePositionlessComposerReferences({ text, references: rawRefs, allOccurrences: true });
        expect(placed).toHaveLength(count);
        expect(someSpy).not.toHaveBeenCalled();

        // Include 50 non-overlapping attachment tokens interleaved after regular refs to exercise the two-pointer sweep.
        const attTokens = Array.from({ length: 50 }, (_, i) => `[Att ${i}](happier-ref:attachment:att-${i})`);
        const fullText = `${text} ${attTokens.join(" ")}`;
        const hydrated = hydrateComposerDraftReferencesFromMessage({
            text: fullText,
            references: rawRefs,
            attachments: Array.from({ length: 50 }, (_, i) => ({
                instanceId: `att-${i}`,
                kind: "image",
                presentation: { label: `Att ${i}` },
            })) as never,
        });
        expect(hydrated.mentions).toHaveLength(count + 50);
    });

    it("session folder tree & locked folder sort use cached Hermes-guarded Intl.Collator and single-pass lowercase", () => {
        const folders = Array.from({ length: 150 }, (_, i) => ({
            id: `folder-${String(150 - i).padStart(3, "0")}`,
            name: `Folder ${(i * 37) % 150}`,
            parentId: null,
            sortKey: undefined,
            workspace: { t: "managedSessions" as const, serverId: "srv-1", machineId: "m-1" },
            serverId: "srv-1",
        }));

        const localeCompareSpy = vi.spyOn(String.prototype, "localeCompare");
        const lowerSpy = vi.spyOn(String.prototype, "toLocaleLowerCase");
        const tree = buildSessionFolderTreeFromFilteredFolders(folders);
        expect(tree.rootNodes).toHaveLength(150);
        // Cached Intl.Collator avoids per-comparison localeCompare(); Schwartzian transform lowercases each folder once.
        expect(localeCompareSpy).toHaveBeenCalledTimes(0);
        expect(lowerSpy.mock.calls.length).toBeLessThanOrEqual(folders.length);

        // Hermes constructor-identity & missing-Ctor guard check
        const origCollator = Intl.Collator;
        let constructed = 0;
        const FakeCollator = function (this: unknown) {
            constructed += 1;
            return { compare: (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0) };
        } as unknown as typeof Intl.Collator;
        Object.defineProperty(Intl, "Collator", { configurable: true, writable: true, value: FakeCollator });
        try {
            buildSessionFolderTreeFromFilteredFolders(folders);
            buildSessionFolderTreeFromFilteredFolders(folders);
            expect(constructed).toBe(1);
            Object.defineProperty(Intl, "Collator", { configurable: true, writable: true, value: undefined });
            const fallbackTree = buildSessionFolderTreeFromFilteredFolders(folders.slice(0, 10));
            expect(fallbackTree.rootNodes).toHaveLength(10);
        } finally {
            Object.defineProperty(Intl, "Collator", { configurable: true, writable: true, value: origCollator });
        }

        // Also verify applySessionFolderTreeToSessionListIndex locked-folder sort uses cached collator
        localeCompareSpy.mockClear();
        const locked = Array.from({ length: 100 }, (_, i) => ({
            id: `locked-${String(100 - i).padStart(3, "0")}`,
            name: "",
            parentId: null,
            sortKey: `k-${String((i * 19) % 100).padStart(3, "0")}`,
            workspace: null,
            serverId: "srv-1",
            createdAt: 1, updatedAt: 1, displayState: { status: "locked" as const, reason: "account_key_unavailable" as const },
        }));
        const res = applySessionFolderTreeToSessionListIndex({
            source: [],
            folders: { v: 1, folders: locked },
            assignmentsBySessionKey: {},
            collapsedGroupKeys: {},
        });
        expect(res.items).toHaveLength(100);
        expect(localeCompareSpy).toHaveBeenCalledTimes(0);
    });

    it("Intl caches in transcriptNavigationTimeFormat and serializeMarkdownTable enforce Hermes constructor-identity guards", () => {
        const ts = new Date(2026, 9, 3, 15, 30).getTime();
        // Prime cache with real Intl.DateTimeFormat
        expect(formatTranscriptNavigationClockTime(ts)).toBe("15:30");

        const origDtf = Intl.DateTimeFormat;
        let dtfConstructed = 0;
        const SpyDtf = function (this: unknown, ...args: ConstructorParameters<typeof Intl.DateTimeFormat>) {
            dtfConstructed += 1;
            return new origDtf(...args);
        } as unknown as typeof Intl.DateTimeFormat;
        Object.defineProperty(Intl, "DateTimeFormat", { configurable: true, writable: true, value: SpyDtf });
        try {
            formatTranscriptNavigationClockTime(ts);
            formatTranscriptNavigationClockTime(ts + 60_000);
            // Constructor swap must invalidate stale cache and construct once for the new constructor.
            expect(dtfConstructed).toBe(1);
            formatTranscriptNavigationDay(new Date(2026, 9, 3).getTime(), ts);
            formatTranscriptNavigationDay(new Date(2026, 9, 2).getTime(), ts);
            expect(dtfConstructed).toBe(2);

            Object.defineProperty(Intl, "DateTimeFormat", { configurable: true, writable: true, value: undefined });
            expect(typeof formatTranscriptNavigationClockTime(ts)).toBe("string");
        } finally {
            Object.defineProperty(Intl, "DateTimeFormat", { configurable: true, writable: true, value: origDtf });
        }

        // Intl.Segmenter constructor-identity guard in serializeMarkdownTable
        const origSegmenter = (Intl as { Segmenter?: typeof Intl.Segmenter }).Segmenter;
        if (typeof origSegmenter === "function") {
            serializeMarkdownTableAlignedText({ headers: ["🔥"], rows: [["✅"]], alignments: ["left"] });
            let segConstructed = 0;
            const SpySeg = function (this: unknown, ...args: ConstructorParameters<typeof Intl.Segmenter>) {
                segConstructed += 1;
                return new origSegmenter(...args);
            } as unknown as typeof Intl.Segmenter;
            Object.defineProperty(Intl, "Segmenter", { configurable: true, writable: true, value: SpySeg });
            try {
                serializeMarkdownTableAlignedText({ headers: ["🔥"], rows: [["✅"]], alignments: ["left"] });
                serializeMarkdownTableAlignedText({ headers: ["🚀"], rows: [["✨"]], alignments: ["left"] });
                expect(segConstructed).toBe(1);
            } finally {
                Object.defineProperty(Intl, "Segmenter", { configurable: true, writable: true, value: origSegmenter });
            }
        }
    });
});
