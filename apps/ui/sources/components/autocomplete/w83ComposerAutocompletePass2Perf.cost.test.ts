import { describe, expect, it, vi } from "vitest";
import { MENTION_KIND_V1 } from "@happier-dev/protocol/runtime/input/mentionRefV1";
import { createSessionListRenderableSessionFixture } from "@/dev/testkit/fixtures/sessionFixtures";
import { storage } from "@/sync/domains/state/storageStore";
import * as sessionUtils from "@/utils/sessions/sessionUtils";
import * as refSelection from "@/sync/domains/input/composerReferenceSelection";
import { findActiveWord } from "./findActiveWord";
import { resolveComposerSuggestionTriggers } from "./composerSuggestionGrammar";
import { SESSION_COMPOSER_SUGGESTION_KINDS } from "./composerSuggestionKinds";
import { getSuggestions } from "./suggestions";
import {
    reconcileStructuredInputMentionsWithTextChange,
    type ComposerStructuredInputMention,
} from "@/components/sessions/agentInput/structuredInputMentions";
import { createEphemeralComposerDocumentOwner } from "@/components/sessions/composer/composerDocumentOwner";

describe("W83 Pass 2 Composer autocomplete, mention & keystroke cost contracts", () => {
    it("COST #6: resolveComposerSuggestionTriggers reuses cached array identity and findActiveWord preserves grammar", () => {
        const first = resolveComposerSuggestionTriggers(SESSION_COMPOSER_SUGGESTION_KINDS);
        const second = resolveComposerSuggestionTriggers(SESSION_COMPOSER_SUGGESTION_KINDS);
        expect(first).toBe(second);

        const prose = "word ".repeat(500);
        expect(findActiveWord(prose, { start: prose.length, end: prose.length }, SESSION_COMPOSER_SUGGESTION_KINDS)).toBeUndefined();
        expect(findActiveWord("check @README.md", { start: 16, end: 16 }, SESSION_COMPOSER_SUGGESTION_KINDS)?.activeWord).toBe("@README.md");
        expect(findActiveWord("email@domain.com", { start: 16, end: 16 }, SESSION_COMPOSER_SUGGESTION_KINDS)).toBeUndefined();
        expect(findActiveWord("run $review", { start: 11, end: 11 }, SESSION_COMPOSER_SUGGESTION_KINDS)?.activeWord).toBe("$review");
    });

    it("COST #7: @session autocomplete lazily projects top-K sessions and never builds selections for non-matching rows", async () => {
        const home = "w83-ac-home";
        const previous = storage.getState();
        const rows: Record<string, ReturnType<typeof createSessionListRenderableSessionFixture>> = {};
        for (let i = 0; i < 400; i += 1) {
            const id = `sess-${String(i).padStart(4, "0")}`;
            rows[id] = createSessionListRenderableSessionFixture({
                id,
                updatedAt: 10_000 + i,
                metadata: { name: `Project Session ${i}`, host: "runner", path: `/repo/work-${i}` },
            });
        }
        storage.setState({
            sessionListRowsByServerId: {
                ...previous.sessionListRowsByServerId,
                [home]: rows,
            },
        });

        const getNameSpy = vi.spyOn(sessionUtils, "getSessionName");
        const buildSelectionSpy = vi.spyOn(refSelection, "buildComposerSessionReferenceSelection");

        try {
            // 1. Empty `@` query with 400 sessions: only projects the top-K rows needed for limit (<= 10), not all 400!
            getNameSpy.mockClear();
            buildSelectionSpy.mockClear();
            const emptyResults = await getSuggestions("sess-0399", "@", {
                serverId: home,
                kinds: ["session"],
            });
            expect(emptyResults.length).toBeGreaterThan(0);
            expect(emptyResults.length).toBeLessThanOrEqual(8);
            expect(getNameSpy.mock.calls.length).toBeLessThanOrEqual(emptyResults.length + 2);
            expect(buildSelectionSpy.mock.calls.length).toBe(emptyResults.length);

            // 2. Targeted `@` query matching 1 recent session: builds selection strictly for matched rows only!
            getNameSpy.mockClear();
            buildSelectionSpy.mockClear();
            const targetedResults = await getSuggestions("sess-0399", "@Project Session 395", {
                serverId: home,
                kinds: ["session"],
            });
            expect(targetedResults.map((item) => item.label)).toContain("Project Session 395");
            expect(buildSelectionSpy.mock.calls.length).toBe(targetedResults.length);
            expect(buildSelectionSpy.mock.calls.length).toBeLessThanOrEqual(5);
        } finally {
            getNameSpy.mockRestore();
            buildSelectionSpy.mockRestore();
            storage.setState(previous);
        }
    });

    it("COST #8: typing after existing mentions retains structuredInputMentions array identity across keystrokes", () => {
        const mentions: readonly ComposerStructuredInputMention[] = Object.freeze([
            { kind: MENTION_KIND_V1.file, ref: "file:src/index.ts", tokenText: "@index.ts", start: 6, end: 15 },
            { kind: MENTION_KIND_V1.session, ref: "session:s1", tokenText: "@Alpha", start: 16, end: 22 },
        ]);
        const owner = createEphemeralComposerDocumentOwner({
            ref: { kind: "session", sessionId: "s-main" },
            capabilities: { text: true, references: true, attachments: true, submit: true },
            initialDocument: {
                text: "Check @index.ts @Alpha ",
                structuredInputMentions: mentions,
                composerAttachments: [],
            },
        });

        const initialMentionsRef = owner.read().document.structuredInputMentions;
        const initialAttachmentsRef = owner.read().document.composerAttachments;
        let text = "Check @index.ts @Alpha ";
        for (let i = 0; i < 30; i += 1) {
            const nextText = `${text}a`;
            const reconciled = reconcileStructuredInputMentionsWithTextChange({
                previousText: text,
                nextText,
                previousSelection: { start: text.length, end: text.length },
                mentions: initialMentionsRef,
            });
            expect(reconciled).toBe(initialMentionsRef);
            owner.replaceDocument({
                text: nextText,
                structuredInputMentions: initialMentionsRef,
                composerAttachments: initialAttachmentsRef,
            });
            expect(owner.read().document.structuredInputMentions).toBe(initialMentionsRef);
            expect(owner.read().document.composerAttachments).toBe(initialAttachmentsRef);
            text = nextText;
        }
    });
});
