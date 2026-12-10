import { describe, expect, it, vi } from "vitest";
import { DiscussionSelectionSourceV1Schema } from "@happier-dev/protocol/discussions/content";
import * as refMod from "@/components/sessions/transcript/references/messageStructuredReferences";
import { buildDiscussionTimelineItems, projectDiscussionMessageReferences } from "./discussionTimelineProjection";

describe("W80 Discussions timeline projection hot-path cost contracts", () => {
  it("skips DiscussionSelectionSourceV1Schema.safeParse for subagents without matching discussionId launchOrigin", () => {
    const spy = vi.spyOn(DiscussionSelectionSourceV1Schema, "safeParse");
    try {
      const messages = [{ id: "m-1", seq: 1 }];
      const subagents = [
        ...Array.from({ length: 120 }, (_, i) => ({
          id: `sub-none-${i}`,
          kind: "execution_run" as const,
          runRef: {
            runId: `run-none-${i}`,
            launchOrigin:
              i % 2 === 0
                ? undefined
                : { kind: "discussion", discussionId: "other-disc", serverId: "srv-1", messageIds: ["x"] },
          },
        })),
        {
          id: "sub-match",
          kind: "execution_run" as const,
          runRef: {
            runId: "run-match",
            launchOrigin: { kind: "discussion", serverId: "srv-1", discussionId: "disc-1", messageIds: ["m-1"] },
          },
        },
      ];
      const items = buildDiscussionTimelineItems({
        serverId: "srv-1",
        discussionId: "disc-1",
        messages: messages as never,
        subagents: subagents as never,
        readExecutionRunEntry: (runId) =>
          runId === "run-match"
            ? ({ kind: "execution_run", runId: "run-match", startedAtMs: 1000 } as never)
            : null,
      });
      expect(items.some((item) => item.kind === "agent_activity_reference")).toBe(true);
      expect(spy.mock.calls.length).toBe(1);
    } finally {
      spy.mockRestore();
    }
  });

  it("avoids redundant inline-reference token scans in projectDiscussionMessageReferences", () => {
    const spy = vi.spyOn(refMod, "readEligibleMessageInlineReferenceTokens");
    try {
      const plain = projectDiscussionMessageReferences({
        v: 1,
        parts: [{ t: "text", text: "Plain discussion reply with no mentions or attachments." }],
      } as never);
      expect(plain.text).toBe("Plain discussion reply with no mentions or attachments.");
      expect(spy.mock.calls.length).toBe(0);

      const withMention = projectDiscussionMessageReferences(
        {
          v: 1,
          parts: [
            { t: "text", text: "Hello " },
            { t: "mention", participant: { kind: "account", accountId: "acc-1" } },
            { t: "text", text: " please check." },
          ],
        } as never,
        { account: () => "Alice" },
      );
      expect(withMention.inline.size).toBe(1);
      expect(spy.mock.calls.length).toBe(1);
    } finally {
      spy.mockRestore();
    }
  });
});
