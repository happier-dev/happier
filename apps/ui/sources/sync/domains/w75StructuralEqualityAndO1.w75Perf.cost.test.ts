import { afterEach, describe, expect, it, vi } from "vitest";
import {
    SessionOwnerMetadataV1Schema,
    createPlainSessionOwnerMetadataEnvelopeV1,
} from "@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1";
import { adoptEmbedPreviewConfiguration, type EmbedPreviewConfiguration } from "@/embed/preview/embedPreviewConfiguration";
import {
    DEFAULT_VOICE_CONVERSATION_RUNTIME_SNAPSHOT,
    useVoiceConversationRuntimeStore,
} from "@/voice/runtime/machine/voiceConversationRuntimeStore";
import { normalizeSessionAccessProjection } from "@/sync/engine/sessions/normalizeSessionAccessProjection";
import { readSessionLayout1OwnerMetadata } from "@/sync/engine/sessions/readSessionLayout1OwnerProjection";
import { prepareAttachmentPayloads } from "@/sync/domains/attachments/prepareAttachmentPayloads";

afterEach(() => {
    vi.restoreAllMocks();
    useVoiceConversationRuntimeStore.getState().setSnapshot(DEFAULT_VOICE_CONVERSATION_RUNTIME_SNAPSHOT);
});

describe("W75 Structural Equality Cost Contracts", () => {
    it("adoptEmbedPreviewConfiguration compares repeated identical configs with 0 JSON.stringify calls", () => {
        const previous: EmbedPreviewConfiguration = {
            style: { palette: { accent: "#123456", surface: "#111111" }, radius: 8 } as never,
            ui: { showHeader: true, showComposer: false } as never,
        };
        const spy = vi.spyOn(JSON, "stringify");
        for (let i = 0; i < 20; i += 1) {
            const next = adoptEmbedPreviewConfiguration(previous, {
                style: { palette: { accent: "#123456", surface: "#111111" }, radius: 8 } as never,
                ui: { showHeader: true, showComposer: false } as never,
            } as never);
            expect(next).toBe(previous);
        }
        expect(spy).not.toHaveBeenCalled();
    });

    it("useVoiceConversationRuntimeStore.setSnapshot compares structurally equal inUseVoice with 0 JSON.stringify calls", () => {
        const initial = {
            ...DEFAULT_VOICE_CONVERSATION_RUNTIME_SNAPSHOT,
            state: "connected" as const,
            inUseVoice: {
                providerContributionId: "voice.demo",
                settingFieldPath: "voice.id",
                displayName: "Nova",
                value: { id: "nova", pitch: 1.0, tags: ["warm", "clear"] },
            },
        };
        useVoiceConversationRuntimeStore.getState().setSnapshot(initial);
        const beforeRef = useVoiceConversationRuntimeStore.getState().snapshot;
        const spy = vi.spyOn(JSON, "stringify");
        for (let i = 0; i < 20; i += 1) {
            useVoiceConversationRuntimeStore.getState().setSnapshot({
                ...initial,
                inUseVoice: {
                    providerContributionId: "voice.demo",
                    settingFieldPath: "voice.id",
                    displayName: "Nova",
                    value: { id: "nova", pitch: 1.0, tags: ["warm", "clear"] },
                },
            });
        }
        expect(useVoiceConversationRuntimeStore.getState().snapshot).toBe(beforeRef);
        expect(spy).not.toHaveBeenCalled();
    });

    it("readSessionLayout1OwnerMetadata reuses equal plain ownerMetadata with 0 JSON.stringify calls", () => {
        const ownerMetadata = SessionOwnerMetadataV1Schema.parse({
            v: 1,
            workspace: { path: "/private/worktree" },
        });
        const secret = new Uint8Array(32).fill(7);
        const credentials = {
            token: "tok-1",
            secret: Buffer.from(secret).toString("base64url"),
        };
        const access = normalizeSessionAccessProjection({ share: null }, { allowLegacy: true });
        const envelope = createPlainSessionOwnerMetadataEnvelopeV1(ownerMetadata);
        const first = readSessionLayout1OwnerMetadata({
            access,
            credentials,
            ownerMetadataEnvelope: envelope,
            ownerMetadataAdmission: "stored",
            accountMode: "plain",
        });
        expect(first.kind).toBe("owner");
        if (first.kind !== "owner") return;

        const spy = vi.spyOn(JSON, "stringify");
        for (let i = 0; i < 20; i += 1) {
            const nextEnvelope = createPlainSessionOwnerMetadataEnvelopeV1(
                SessionOwnerMetadataV1Schema.parse({ v: 1, workspace: { path: "/private/worktree" } }),
            );
            const next = readSessionLayout1OwnerMetadata({
                access,
                credentials,
                ownerMetadataEnvelope: nextEnvelope,
                ownerMetadataAdmission: "stored",
                accountMode: "plain",
                previousProjection: first,
            });
            expect(next).toBe(first);
        }
        expect(spy).not.toHaveBeenCalled();
    });

    it("prepareAttachmentPayloads compares retained references and previous payloads with 0 JSON.stringify calls", async () => {
        const id = "e8eb80ae-7e18-4bbe-8c0e-c9d762787a86";
        const bytes = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
        const source = { kind: "memory" as const, name: "hello.txt", mimeType: "text/plain", bytes };
        const original = await prepareAttachmentPayloads({ drafts: [{ id, source }], maxFileBytes: 1024 });
        const spy = vi.spyOn(JSON, "stringify");
        for (let i = 0; i < 10; i += 1) {
            const retried = await prepareAttachmentPayloads({
                drafts: [{ id, source }],
                maxFileBytes: 1024,
                previous: original.attachments,
            });
            expect(retried.attachments).toEqual(original.attachments);
        }
        expect(spy).not.toHaveBeenCalled();
    });
});
