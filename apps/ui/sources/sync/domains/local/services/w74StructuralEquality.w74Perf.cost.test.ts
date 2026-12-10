import { afterEach, describe, expect, it, vi } from "vitest";
import { PUBLIC_PROFILE_FIELDS_V1 } from "@happier-dev/protocol/account/publicProfile";
import {
    applyLocalServicePreviewSnapshot,
    createLocalServicePreviewState,
    type LocalServicePreviewSnapshot,
} from "./preview/store";
import {
    applyLocalServicePublicPreviewSnapshot,
    createLocalServicePublicPreviewState,
} from "./publicPreview/store";
import { areSessionFolderDefinitionsEqual, type SessionFolderV1 } from "@/sync/domains/session/folders/types";
import { buildHomeSettingWrite } from "@/components/settings/home/governance/homeSettingDraft";
import { resolvePublicProfileDraftChanges, type PublicProfileDraft } from "@/components/settings/account/publicProfile/publicProfileDraft";

afterEach(() => {
    vi.restoreAllMocks();
});

describe("W74 Zero-Allocation Structural Equality Cost Contracts", () => {
    it("applyLocalServicePreviewSnapshot retains unchanged rows & diagnostics with 0 JSON.stringify calls", () => {
        const baseSnapshot = {
            generatedAt: 1_000,
            refreshState: "idle" as const,
            previews: Array.from({ length: 12 }, (_, i) => ({
                previewId: `prev-${i}`,
                status: "running",
                resource: { url: `http://127.0.0.1:${3000 + i}`, port: 3000 + i },
                diagnostics: [{ code: "ok", message: `Healthy ${i}`, severity: "info" }],
            })),
            diagnostics: [{ code: "ready", message: "All ready", severity: "info" }],
        } as unknown as LocalServicePreviewSnapshot;

        let state = applyLocalServicePreviewSnapshot(createLocalServicePreviewState(), baseSnapshot);
        const spy = vi.spyOn(JSON, "stringify");
        for (let i = 1; i <= 10; i += 1) {
            state = applyLocalServicePreviewSnapshot(state, {
                ...baseSnapshot,
                generatedAt: 1_000 + i,
                previews: baseSnapshot.previews.map((p) => ({
                    ...p,
                    diagnostics: [...(p.diagnostics ?? [])],
                })),
                diagnostics: [...(baseSnapshot.diagnostics ?? [])],
            });
        }
        expect(spy).toHaveBeenCalledTimes(0);
    });

    it("applyLocalServicePublicPreviewSnapshot retains unchanged exposures, policy & diagnostics with 0 JSON.stringify calls", () => {
        const baseSnapshot = {
            machineId: "mach-1",
            sessionId: "sess-1",
            previewId: "prev-1",
            generatedAt: 1_000,
            refreshState: "idle" as const,
            policy: { enabled: true, maxExposures: 5, modes: ["public", "private"] },
            temporaryOffers: [],
            exposures: Array.from({ length: 10 }, (_, i) => ({
                exposureId: `exp-${i}`,
                url: `https://preview-${i}.example.test`,
                status: "active",
                metadata: { port: 8080 + i, tls: true },
            })),
            diagnostics: [{ code: "ready", message: "Healthy", severity: "info" }],
        } as unknown as Parameters<typeof applyLocalServicePublicPreviewSnapshot>[1];

        let state = applyLocalServicePublicPreviewSnapshot(createLocalServicePublicPreviewState(), baseSnapshot);
        const spy = vi.spyOn(JSON, "stringify");
        for (let i = 1; i <= 10; i += 1) {
            state = applyLocalServicePublicPreviewSnapshot(state, {
                ...baseSnapshot,
                generatedAt: 1_000 + i,
                policy: { ...(baseSnapshot.policy as object) } as typeof baseSnapshot.policy,
                exposures: baseSnapshot.exposures.map((e) => ({ ...e })),
                diagnostics: [...(baseSnapshot.diagnostics ?? [])],
            });
        }
        expect(spy).toHaveBeenCalledTimes(0);
    });

    it("areSessionFolderDefinitionsEqual compares workspace with 0 JSON.stringify calls", () => {
        const left: SessionFolderV1 = {
            id: "folder-1",
            name: "Core",
            parentId: null,
            sortKey: "a",
            createdAt: 1_000,
            updatedAt: 1_000,
            workspace: { kind: "project", projectKey: "proj-1", serverId: "home-a" } as unknown as SessionFolderV1["workspace"],
        };
        const right: SessionFolderV1 = {
            ...left,
            workspace: { kind: "project", projectKey: "proj-1", serverId: "home-a" } as unknown as SessionFolderV1["workspace"],
        };
        const spy = vi.spyOn(JSON, "stringify");
        for (let i = 0; i < 20; i += 1) {
            expect(areSessionFolderDefinitionsEqual(left, right)).toBe(true);
        }
        expect(spy).toHaveBeenCalledTimes(0);
    });

    it("buildHomeSettingWrite compares structured values with 0 JSON.stringify calls", () => {
        const entries = [{
            key: "policy.rules",
            source: "home",
            editable: "home",
            value: ["alpha", "beta"],
            declaration: { key: "policy.rules", kind: "string_list", writable: true, default: ["alpha"] },
        }] as unknown as Parameters<typeof buildHomeSettingWrite>[0];
        const spy = vi.spyOn(JSON, "stringify");
        for (let i = 0; i < 20; i += 1) {
            const res = buildHomeSettingWrite(entries, { "policy.rules": { kind: "value", value: ["alpha", "beta"] } });
            expect(res.ok && res.changed).toBe(false);
        }
        expect(spy).toHaveBeenCalledTimes(0);
    });

    it("resolvePublicProfileDraftChanges compares layout with 0 JSON.stringify calls", () => {
        const fields = Object.fromEntries(PUBLIC_PROFILE_FIELDS_V1.map((f) => [f, true]));
        const layout = { sections: [{ id: "overview", visible: true }, { id: "activity", visible: false }] };
        const record = {
            policy: { indexable: true, fields },
            layout,
            appearance: { theme: "dark", accent: "blue" },
            metadata: { displayName: "Ada", bio: "Builder" },
            query: { period: { relative: "90days" } },
        } as unknown as Parameters<typeof resolvePublicProfileDraftChanges>[0];
        const draft = {
            policy: { indexable: true, fields: { ...fields } },
            layout: { sections: [{ id: "overview", visible: true }, { id: "activity", visible: false }] },
            appearance: { kind: "saved", value: { theme: "dark", accent: "blue" }, theme: "dark" },
            metadata: { displayName: "Ada", bio: "Builder" },
            period: "90days",
        } as unknown as PublicProfileDraft;

        const spy = vi.spyOn(JSON, "stringify");
        for (let i = 0; i < 20; i += 1) {
            const changes = resolvePublicProfileDraftChanges(record, draft);
            expect(changes.layout).toBe(false);
        }
        expect(spy).toHaveBeenCalledTimes(0);
    });
});
