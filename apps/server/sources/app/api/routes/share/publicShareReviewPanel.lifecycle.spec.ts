// @vitest-environment jsdom

import { createDeferred } from '@/testkit/createDeferred';
import { webcrypto } from "node:crypto";
import { runInNewContext } from "node:vm";
import { encodePlainArtifactStoredContent } from "@happier-dev/protocol";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import {
  COMMUNITY_INDEX_HTTP_PATH_V1, HAPPIER_COMMUNITY_SOURCE_ID,
} from "@happier-dev/protocol/registries/registrySourcesV1";
import { deriveMessageReactionEqualityTokenV1, encodeBase64, sealSessionDataKeyBundleV0 } from "@happier-dev/protocol/sharing/public-viewer";
import { sealPublicShareDataKeyV1 } from "@happier-dev/protocol/crypto/publicShareEncryptedDataKeyEnvelopeV0";
import { COMPOSER_EXPRESSION_ATTACHMENT_V1 } from "@happier-dev/protocol/runtime/input/composerAttachmentV1";
import { createPublicShareReviewClient, type PublicShareGuestComment, type PublicShareReviewClient } from "./publicShareReviewClient";
import { mountPublicShareReviewPanel } from "./publicShareReviewPanel";
import { renderPublicShareViewerLandingHtml } from "./publicShareViewerLanding";
import { encodeMarkdownTextQuoteAnchor } from "@happier-dev/protocol/artifacts/markdownTextQuoteAnchorV1";
import { disposePublicShareViewerContent, renderPublicShareViewer } from "./publicShareViewerClient";

it.each(["plain", "e2ee"] as const)("renders an owner's inline emoji, sticker and unavailable GIF in %s review", async mode => {
  const origin = "https://viewer.example.test";
  const encrypted = mode === "e2ee";
  if (encrypted) {
    // jsdom provides randomness but lacks the browser's SubtleCrypto.
    vi.stubGlobal("crypto", webcrypto);
    // Keep the test's byte arrays in the same realm as the native encoder and SecretBox.
    vi.stubGlobal("Uint8Array", new TextEncoder().encode("").constructor);
    onTestFinished(() => {
      vi.unstubAllGlobals();
    });
  }
  const fragmentSecret = "A".repeat(43);
  const reviewKey = new Uint8Array(32).fill(9);
  const randomBytes = (length: number) => crypto.getRandomValues(new Uint8Array(length));
  const review = { commentMode: "view_only" as const, commentVisibility: "everyone" as const,
    sealedDiscussionKey: encrypted ? sealPublicShareDataKeyV1({ dataKey: reviewKey, secret: fragmentSecret, randomBytes }) : null,
    email: { mode: "hidden" as const } };
  const sticker = (packId: string, label: string, expressionItemType?: "emoji") => ({
    t: "expression",
    attachment: {
      v: 1, instanceId: label, attachment: COMPOSER_EXPRESSION_ATTACHMENT_V1, key: label,
      value: { kind: "pack_asset", packId, assetId: label, version: "2", label },
      presentation: { label, typeLabel: "Sticker", ...(expressionItemType ? { expressionItemType } : {}) },
    },
  });
  const gif = { t: "expression", attachment: {
    v: 1, instanceId: "cheers", attachment: COMPOSER_EXPRESSION_ATTACHMENT_V1, key: "cheers",
    value: { kind: "linked_gif", providerId: "klipy", vendorId: "cheers", label: "Cheers", attribution: "via KLIPY" },
    presentation: { label: "Cheers", typeLabel: "GIF" },
  } };
  const comment = async (id: string, parts: readonly unknown[], replyTo?: string) => {
    const value = { v: 1, parts, publicReview: { name: replyTo ? "Owner" : "Guest" } };
    const content = encrypted
      ? { t: "encrypted", c: encodeBase64(await sealSessionDataKeyBundleV0(value, reviewKey)) }
      : { t: "plain", v: value };
    return { id, ...(replyTo ? { replyTo } : {}), mine: false, createdAt: 1, author: replyTo ? "owner" : "guest", content };
  };
  const publicPack = encrypted ? `${HAPPIER_COMMUNITY_SOURCE_ID}/release-pack` : "release-pack";
  const exactPath = `${COMMUNITY_INDEX_HTTP_PATH_V1}/assets/release-pack/versions/2/ship-it`;
  const buildCatalogServiceUrl = "https://api-alpha.happier.dev";
  const exactAsset = new URL(exactPath, encrypted ? buildCatalogServiceUrl : origin).href;
  const commentsUrl = new URL("/v1/public-shares/link/comments", origin).href;
  const requests: { url: string; credentials?: RequestCredentials; guestHeader: string | null }[] = [];
  const assetReply = createDeferred<Response>();
  const comments = await Promise.all([
    comment("parent", [{ t: "text", text: "Ready?" }]),
    comment("reply", [{ t: "text", text: "Ready " }, sticker(publicPack, "ship-it", "emoji"), gif,
      sticker("fb0921df-edc8-4295-a66b-5ee8bbc26eb3", "team-only"),
    ], "parent"),
    comment("expression-only", [sticker(publicPack, "ship-it")], "parent"),
  ]);
  const client = createPublicShareReviewClient({
    origin, lookupId: "link", guestSecret: "guest-secret", fragmentSecret, consent: false,
    encrypted, review, randomBytes, buildCatalogServiceUrl,
    fetch: async (target, options) => {
      const url = String(target);
      requests.push({ url, credentials: options?.credentials, guestHeader: new Headers(options?.headers).get("x-public-share-guest-secret") });
      if (url === exactAsset) return assetReply.promise;
      if (url !== commentsUrl) return new Response(null, { status: 404 });
      return Response.json({ ...review, nextBeforeSeq: null, comments });
    },
  });
  const panel = document.createElement("aside");
  const controller = new AbortController();
  try {
    mountPublicShareReviewPanel(panel, { client, review, encrypted, storage: null, signal: controller.signal });
    await vi.waitFor(() => {
      const replies = panel.querySelectorAll("[data-comment-reply]");
      expect(replies).toHaveLength(2);
      expect(replies[0]?.textContent).toContain("Ready :ship-it:");
      expect(replies[1]?.textContent).toContain(":ship-it:");
    });
    assetReply.resolve(new Response(new Uint8Array([0x89, 0x50, 0x4e, 0x47]), {
      headers: { "content-type": "image/png" },
    }));
    await vi.waitFor(() => {
      const images = [...panel.querySelectorAll("img[alt='ship-it']")];
      expect(images.map(image => image.getAttribute("src"))).toEqual([
        "data:image/png;base64,iVBORw==", "data:image/png;base64,iVBORw==",
      ]);
      expect(images[0]?.hasAttribute("data-comment-emoji")).toBe(true);
      expect(images[1]?.getAttribute("width")).toBe("72");
      expect(panel.querySelector("[data-comment-reply]")?.textContent).toContain(" · GIF unavailable");
      expect(panel.querySelector("[data-comment-reply]")?.textContent).toContain(":team-only:");
    });
    expect(requests).toEqual([
      { url: commentsUrl, credentials: "omit", guestHeader: "guest-secret" },
      { url: exactAsset, credentials: "omit", guestHeader: null },
    ]);
  } finally {
    controller.abort();
  }
});

it("moves keyboard focus into the comment editor when a guest presses Edit", async () => {
  const panel = document.body.appendChild(document.createElement("aside"));
  const controller = new AbortController();
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json({
    ...openReview, nextBeforeSeq: null, comments: [plainComment("existing", "Existing comment", 1)],
  }));
  try {
    mountPublicShareReviewPanel(panel, { client: createPanelClient(fetch), review: openReview,
      encrypted: false, storage: null, signal: controller.signal });
    await vi.waitFor(() => expect(panel.textContent).toContain("Existing comment"));

    clickButton(panel, "Edit");

    expect(document.activeElement).toBe(panel.querySelector('textarea[aria-label="Edit comment"]'));
  } finally {
    controller.abort();
    panel.remove();
  }
});

it("marks replies from another guest as unverified while preserving owner attribution", async () => {
  const review = {
    commentMode: "view_only" as const,
    commentVisibility: "everyone" as const,
    sealedDiscussionKey: null,
    email: { mode: "hidden" as const },
  };
  const comment = (id: string, name: string, author: "guest" | "owner", replyTo?: string) => ({
    id, author, replyTo, mine: false, createdAt: 1,
    content: { t: "plain", v: { v: 1, parts: [{ t: "text", text: `Reply from ${name}` }], publicReview: { name } } },
  });
  const client = createPublicShareReviewClient({
    origin: "https://viewer.example.test", lookupId: "link", guestSecret: "unused-by-fixture", fragmentSecret: "",
    consent: false, encrypted: false, review, randomBytes: length => new Uint8Array(length),
    fetch: async () => Response.json({ ...review, nextBeforeSeq: null, comments: [
      comment("original", "First guest", "guest"),
      comment("guest-reply", "Second guest", "guest", "original"),
      comment("owner-reply", "Mika", "owner", "original"),
    ] }),
  });
  const panel = document.createElement("aside");
  const controller = new AbortController();
  try {
    mountPublicShareReviewPanel(panel, { client, review, encrypted: false, storage: null, signal: controller.signal });
    await vi.waitFor(() => {
      const replies = [...panel.querySelectorAll("[data-comment-reply]")];
      expect(replies).toHaveLength(2);
      expect(replies.find(reply => reply.textContent?.includes("Second guest"))?.querySelector("[data-guest-badge]")?.textContent)
        .toBe("Guest (unverified)");
      const ownerReply = replies.find(reply => reply.textContent?.includes("Reply from Mika"));
      expect(ownerReply?.querySelector("[data-guest-badge]")).toBeNull();
      expect(ownerReply?.querySelector("[data-comment-head] b")?.textContent).toBe("Mika");
      expect(ownerReply?.querySelector("[data-comment-role=owner]")?.textContent).toBe("Owner");
    });
  } finally {
    controller.abort();
  }
});

it("shows new answers when the guest comes back to the page and after their own comment", async () => {
  const review = { commentMode: "open" as const, commentVisibility: "everyone" as const, sealedDiscussionKey: null, email: { mode: "hidden" as const } };
  const comment = (id: string, createdAt: number, text = id) => ({
    id, author: "guest", mine: false, createdAt, content: { t: "plain", v: { v: 1, parts: [{ t: "text", text }], publicReview: { name: "Ada" } } },
  });
  // The newest page holds two; "Oldest" is only on the earlier page.
  let newest = [comment("Third", 3), comment("Second", 2)];
  const client = createPublicShareReviewClient({
    origin: "https://viewer.example.test", lookupId: "link", guestSecret: "unused-by-fixture", fragmentSecret: "",
    consent: false, encrypted: false, review, randomBytes: length => new Uint8Array(length),
    fetch: async (url, options) => {
      if (options?.method === "POST") {
        newest = [comment("Seventh", 7), { ...comment("Mine", 6), mine: true }];
        const { author: _author, ...posted } = comment("Mine", 6);
        return Response.json({ comment: { ...posted, mine: true } });
      }
      return Response.json(new URL(String(url)).searchParams.has("beforeSeq")
        ? { ...review, nextBeforeSeq: null, comments: [comment("Oldest", 1)] }
        : { ...review, nextBeforeSeq: 2, comments: newest });
    },
  });
  const panel = document.createElement("aside");
  const controller = new AbortController();
  const texts = () => [...panel.querySelectorAll("[data-comment-thread] [data-comment] > p:not([data-comment-where])")].map(node => node.textContent);
  const comeBack = () => document.dispatchEvent(new Event("visibilitychange"));
  try {
    mountPublicShareReviewPanel(panel, { client, review, encrypted: false, storage: null, signal: controller.signal });
    await vi.waitFor(() => expect(texts()).toEqual(["Second", "Third"]));
    panel.querySelector<HTMLElement>("[data-comments-more]")!.click();
    await vi.waitFor(() => expect(texts()).toEqual(["Oldest", "Second", "Third"]));

    // "Second" was edited, "Third" deleted, and a fourth arrived. The earlier page stays.
    newest = [comment("Fourth", 4), comment("Second", 2, "Second, edited")];
    comeBack();
    await vi.waitFor(() => expect(texts()).toEqual(["Oldest", "Second, edited", "Fourth"]));

    const [text, name] = [panel.querySelector("textarea")!, panel.querySelector<HTMLInputElement>("input[type=text]")!];
    text.value = "Mine";
    name.value = "Ben";
    panel.querySelector("form")!.dispatchEvent(new Event("submit", { cancelable: true }));
    // A fifth may lie between: the newest page says where "Load earlier" goes on.
    await vi.waitFor(() => expect(texts()).toEqual(["Mine", "Seventh"]));
    expect(panel.querySelector("[data-comments-more]")).not.toBeNull();
  } finally {
    controller.abort();
  }
});

it.each([0, 1])("retains a loaded earlier comment whose timestamp is %i ms below the join", async timestampGap => {
  const panel = document.createElement("aside");
  const controller = new AbortController();
  const older = plainComment("older", "Earlier admitted comment", 2 - timestampGap);
  const join = { ...plainComment("join", "Previously newest comment", 2), mine: false };
  const replaced = plainComment("replaced", "Comment being replaced", 3);
  const newest = plainComment("newest", "Newly admitted comment", 4);
  let latest = [replaced, join];
  const fetch = vi.fn<typeof globalThis.fetch>(async url => {
    const earlier = new URL(String(url)).searchParams.has("beforeSeq");
    return Response.json({ ...openReview, nextBeforeSeq: earlier ? null : 2, comments: earlier ? [older] : latest });
  });
  const row = (id: string) => panel.querySelector(`[data-comment-thread="${id}"]`);
  try {
    mountPublicShareReviewPanel(panel, { client: createPanelClient(fetch), review: openReview,
      encrypted: false, storage: null, signal: controller.signal });
    await vi.waitFor(() => expect(row(replaced.id)).not.toBeNull());
    clickButton(panel, "Load earlier comments");
    await vi.waitFor(() => expect(row(older.id)).not.toBeNull());

    latest = [newest, join];
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.waitFor(() => expect(row(newest.id)).not.toBeNull());
    expect(row(older.id)).not.toBeNull();
    expect(row(replaced.id)).toBeNull();
  } finally {
    controller.abort();
  }
});

it.each([true, false])("removes a withdrawn earlier row without losing admitted rows with oldest page loaded: %s", async oldestLoaded => {
  const panel = document.createElement("aside");
  const controller = new AbortController();
  const rows = [
    { seq: 6, comment: plainComment("new", "New comment", 6) },
    { seq: 5, comment: { ...plainComment("latest", "Latest comment", 5), mine: false } },
    { seq: 4, comment: { ...plainComment("join", "Overlapping comment", 4), mine: false } },
    { seq: 3, comment: plainComment("kept", "Admitted earlier comment", 3) },
    { seq: 2, comment: plainComment("withdrawn", "Withdrawn earlier comment", 2) },
    { seq: 1, comment: plainComment("oldest", "Oldest admitted comment", 1) },
  ];
  let admitted = rows.slice(1);
  const fetch = vi.fn<typeof globalThis.fetch>(async url => {
    const before = new URL(String(url)).searchParams.get("beforeSeq");
    const available = before === null ? admitted : admitted.filter(({ seq }) => seq < Number(before));
    const selected = available.slice(0, 2);
    return Response.json({ ...openReview,
      nextBeforeSeq: available.length > selected.length ? selected.at(-1)?.seq : null,
      comments: selected.map(({ comment }) => comment) });
  });
  const visible = () => [...panel.querySelectorAll("[data-comment-thread]")].map(node => node.getAttribute("data-comment-thread"));
  try {
    mountPublicShareReviewPanel(panel, { client: createPanelClient(fetch), review: openReview,
      encrypted: false, storage: null, signal: controller.signal });
    await vi.waitFor(() => expect(visible()).toEqual(["join", "latest"]));
    clickButton(panel, "Load earlier comments");
    await vi.waitFor(() => expect(visible()).toEqual(["withdrawn", "kept", "join", "latest"]));
    if (oldestLoaded) {
      clickButton(panel, "Load earlier comments");
      await vi.waitFor(() => expect(visible()).toEqual(["oldest", "withdrawn", "kept", "join", "latest"]));
    }

    admitted = rows.filter(({ seq }) => seq !== 2);
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.waitFor(() => expect(visible()).toEqual(["oldest", "kept", "join", "latest", "new"]));
    expect(panel.querySelector("[data-comments-more]")).toBeNull();
  } finally {
    controller.abort();
  }
});

it.each(["changed", "restored", "displaced"] as const)(
  "recovers a withdrawn edit only when the refreshed pages cover its row (%s)", async scenario => {
    const panel = document.createElement("aside");
    const controller = new AbortController();
    const rows = Array.from({ length: 100 }, (_, index) => {
      const seq = 100 - index;
      return { seq, comment: plainComment(`row-${seq}`, `Comment ${seq}`, seq) };
    });
    let admitted = rows.slice(30);
    const getCursors: (string | null)[] = [];
    const fetch = vi.fn<typeof globalThis.fetch>(async url => {
      const before = new URL(String(url)).searchParams.get("beforeSeq");
      getCursors.push(before);
      const available = before === null ? admitted : admitted.filter(({ seq }) => seq < Number(before));
      const selected = available.slice(0, 30);
      return Response.json({ ...openReview, nextBeforeSeq: available.length > 30 ? selected.at(-1)?.seq : null,
        comments: selected.map(({ comment }) => comment) });
    });
    const row = (seq: number) => panel.querySelector<HTMLElement>(`[data-comment-thread="row-${seq}"]`);
    const recovered = () => panel.querySelectorAll<HTMLTextAreaElement>('[data-comment-draft="withdrawn-edit"]');
    const enter = (area: HTMLTextAreaElement, value: string) => {
      area.value = value;
      area.dispatchEvent(new Event("input", { bubbles: true }));
    };
    try {
      mountPublicShareReviewPanel(panel, { client: createPanelClient(fetch), review: openReview,
        encrypted: false, storage: null, signal: controller.signal });
      await vi.waitFor(() => expect(row(70)).not.toBeNull());
      const rootDraft = panel.querySelector<HTMLTextAreaElement>('textarea[aria-label="Comment"]')!;
      enter(rootDraft, "Independent comment draft");
      clickButton(row(70)!, "Edit");
      const editor = row(70)!.querySelector("textarea")!;
      enter(editor, "Unsent edit");
      if (scenario === "restored") enter(editor, "Comment 70");

      admitted = scenario === "displaced" ? rows : admitted.slice(1);
      document.dispatchEvent(new Event("visibilitychange"));
      await vi.waitFor(() => {
        expect(row(70)).toBeNull();
        expect(row(scenario === "displaced" ? 100 : 40)).not.toBeNull();
      });
      if (scenario === "changed") {
        expect(recovered()).toHaveLength(1);
        expect(recovered()[0]).toMatchObject({ readOnly: true, value: "Unsent edit" });
        expect(recovered()[0]?.parentElement?.querySelector("[data-primary]")).toBeNull();
      } else {
        expect(recovered()).toHaveLength(0);
      }
      expect(rootDraft.value).toBe("Independent comment draft");
      expect(getCursors).toEqual([null, null]);

      if (scenario === "displaced") {
        clickButton(panel, "Load earlier comments");
        await vi.waitFor(() => expect(row(70)?.querySelector("textarea")?.value).toBe("Unsent edit"));
      } else {
        clickButton(panel, "Load earlier comments");
        await vi.waitFor(() => expect(row(39)).not.toBeNull());
        expect(recovered()).toHaveLength(scenario === "changed" ? 1 : 0);
        admitted = rows.slice(30);
        document.dispatchEvent(new Event("visibilitychange"));
        await vi.waitFor(() => expect(row(70)).not.toBeNull());
        expect(row(70)?.querySelector("textarea")).toBeNull();
        clickButton(row(70)!, "Edit");
        expect(row(70)?.querySelector("textarea")?.value).toBe("Comment 70");
        expect(recovered()).toHaveLength(scenario === "changed" ? 1 : 0);
      }
    } finally {
      controller.abort();
    }
  },
);

it("does not restore the old text of an earlier comment edited during a held range read", async () => {
  const panel = document.createElement("aside");
  const controller = new AbortController();
  const newest = plainComment("latest", "Latest comment", 4);
  const join = { ...plainComment("join", "Overlapping comment", 3), mine: false };
  const editing = plainComment("editing", "Old text", 2);
  const updated = plainComment(editing.id, "Edited earlier comment", 2);
  const neighbor = plainComment("neighbor", "Unrelated earlier comment", 1);
  const page = (comments: readonly unknown[], nextBeforeSeq: number | null) =>
    Response.json({ ...openReview, nextBeforeSeq, comments });
  const heldRange = createDeferred<Response>();
  const replacement = createDeferred<Response>();
  const fetch = vi.fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(page([newest, join], 3))
    .mockResolvedValueOnce(page([editing, neighbor], null))
    .mockResolvedValueOnce(page([newest, join], 3))
    .mockReturnValueOnce(heldRange.promise)
    .mockResolvedValueOnce(Response.json({ success: true }))
    .mockReturnValueOnce(replacement.promise)
    .mockResolvedValueOnce(page([updated, plainComment(neighbor.id, "New text from Home", 1)], null));
  try {
    mountPublicShareReviewPanel(panel, { client: createPanelClient(fetch), review: openReview,
      encrypted: false, storage: null, signal: controller.signal });
    await vi.waitFor(() => expect(panel.textContent).toContain("Latest comment"));
    clickButton(panel, "Load earlier comments");
    await vi.waitFor(() => expect(panel.textContent).toContain("Old text"));
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.waitFor(() => expect(new URL(String(fetch.mock.calls.at(3)?.[0]), "https://viewer.example.test").searchParams.get("beforeSeq")).toBe("3"));

    const thread = () => panel.querySelector<HTMLElement>('[data-comment-thread="editing"]')!;
    clickButton(thread(), "Edit");
    const area = thread().querySelector<HTMLTextAreaElement>('textarea[aria-label="Edit comment"]')!;
    area.value = "Edited earlier comment";
    area.dispatchEvent(new Event("input", { bubbles: true }));
    clickButton(thread(), "Save");
    await vi.waitFor(() => expect(panel.textContent).toContain("Edited earlier comment"));

    heldRange.resolve(page([editing, neighbor], null));
    await vi.waitFor(() => expect(fetch.mock.calls.at(5)?.[1]?.method).toBe("GET"));
    expect(panel.textContent).toContain("Edited earlier comment");
    expect(panel.textContent).toContain("Unrelated earlier comment");
    expect(panel.textContent).not.toContain("Old text");

    replacement.resolve(page([newest, join], 3));
    await vi.waitFor(() => expect(fetch.mock.calls.at(6)?.[1]?.method).toBe("GET"));
    await vi.waitFor(() => {
      expect(panel.textContent).toContain("Edited earlier comment");
      expect(panel.textContent).toContain("New text from Home");
      expect(panel.textContent).not.toContain("Old text");
    });
  } finally {
    controller.abort();
    heldRange.resolve(page([], null));
    replacement.resolve(page([], null));
  }
});

it.each(["everyone", "own_and_replies"] as const)("renders every admitted descendant and absent-parent thread across %s pages", async commentVisibility => {
  const review = { commentMode: "view_only" as const, commentVisibility, sealedDiscussionKey: null, email: { mode: "hidden" as const } };
  const comment = (id: string, createdAt: number, replyTo: string | null, author: "guest" | "owner" = "guest") => ({
    id, author, ...(replyTo === null ? {} : { replyTo }), mine: false, createdAt,
    content: { t: "plain", v: { v: 1, parts: [{ t: "text", text: id }], publicReview: { name: id } } },
  });
  const ben = comment("Ben", 2, "Ada");
  const requests: URL[] = [];
  const client = createPublicShareReviewClient({
    origin: "https://viewer.example.test", lookupId: "link", guestSecret: "unused-by-fixture", fragmentSecret: "",
    consent: false, encrypted: false, review, randomBytes: length => new Uint8Array(length),
    fetch: async url => {
      const request = new URL(String(url));
      requests.push(request);
      const earlier = request.searchParams.has("beforeSeq");
      return Response.json({ ...review, nextBeforeSeq: earlier ? null : 10, comments: earlier
        ? [ben, ...(commentVisibility === "everyone" ? [comment("Ada", 1, null)] : []), comment("Earlier", 0, null)]
        : [comment("Mika", 4, "Ben", "owner"), comment("Latest", 5, null), comment("Follow-up", 3, "Ben"), ben],
      });
    },
  });
  const panel = document.createElement("aside");
  const controller = new AbortController();
  const names = () => [...panel.querySelectorAll("[data-comment-head] b")].map(node => node.textContent);
  try {
    mountPublicShareReviewPanel(panel, { client, review, encrypted: false, storage: null, signal: controller.signal });
    await vi.waitFor(() => expect(names()).toEqual(["Ben", "Follow-up", "Mika", "Latest"]));
    expect(panel.querySelector("[data-comments-head] em")?.textContent).toBe("2");
    expect(panel.querySelectorAll("[data-comment-reply]")).toHaveLength(2);
    // Missing parents are not fetched: only the guest-admitted page is consumed.
    expect(requests.map(request => request.pathname)).toEqual(["/v1/public-shares/link/comments"]);
    panel.querySelector<HTMLElement>("[data-comments-more]")!.click();
    await vi.waitFor(() => expect(names()).toEqual([
      "Earlier", ...(commentVisibility === "everyone" ? ["Ada"] : []), "Ben", "Follow-up", "Mika", "Latest",
    ]));
    expect(panel.querySelector("[data-comments-head] em")?.textContent).toBe("3");
    expect(panel.querySelectorAll("[data-comment]")).toHaveLength(commentVisibility === "everyone" ? 6 : 5);
    expect(requests).toHaveLength(2);
    expect(requests[1]!.searchParams.get("beforeSeq")).toBe("10");
    expect(panel.querySelector("[data-comments-more]")).toBeNull();
  } finally {
    controller.abort();
  }
});

it.each(["off", "ended"] as const)("reconciles an open guest review when its audience narrows and the owner switches it %s", async end => {
  const panel = document.createElement("aside");
  const controller = new AbortController();
  const earlier = createDeferred<Response>();
  const pin = { frameId: "frame", nodeId: "node", x: 0.25, y: 0.5 };
  const mine = { ...plainComment("mine", "My comment", 4), content: { t: "plain" as const, v: {
    ...plainComment("mine", "My comment", 4).content.v, publicReview: { name: "Me", pin },
  } } };
  const theirs = { ...plainComment("theirs", "Another guest", 3), mine: false };
  const shared = { ...plainComment("answer", "Owner answer", 5), mine: false, author: "owner", replyTo: mine.id };
  const narrowed = { ...openReview, commentVisibility: "own_and_replies" as const };
  const page = (review: object, comments: readonly unknown[], nextBeforeSeq: number | null) =>
    Response.json({ ...review, comments, nextBeforeSeq });
  const denied = () => end === "off"
    ? Response.json({ error: "public_share_comments_disabled" }, { status: 403 })
    : Response.json({ error: "public_share_unavailable" }, { status: 404 });
  const initialReview = { ...openReview, commentMode: "view_only" as const };
  let newest = () => page(initialReview, [mine, theirs, shared], 3);
  const fetch: typeof globalThis.fetch = async url =>
    new URL(String(url)).searchParams.has("beforeSeq") ? earlier.promise : newest();
  const comments = () => [...panel.querySelectorAll("[data-comment-thread]")].map(thread => thread.getAttribute("data-comment-thread"));
  const comeBack = () => document.dispatchEvent(new Event("visibilitychange"));

  try {
    const layer = mountPublicShareReviewPanel(panel, { client: createPanelClient(fetch), review: initialReview,
      encrypted: false, storage: null, signal: controller.signal });
    let pickingEnabled: boolean | undefined;
    layer.connect({
      describe: () => "Frame",
      reveal: () => {},
      setPickingEnabled: (enabled: boolean) => { pickingEnabled = enabled; },
    });
    let pins: readonly { id: string }[] = [];
    layer.observePins(next => { pins = next; });
    await vi.waitFor(() => expect(comments()).toEqual([theirs.id, mine.id]));
    expect(pickingEnabled).toBe(false);
    newest = () => page(openReview, [mine, theirs, shared], 3);
    comeBack();
    await vi.waitFor(() => expect(pickingEnabled).toBe(true));
    layer.pick?.(pin, "Frame");
    expect(panel.textContent).toContain("Pinned to Frame");
    clickButton(panel, "Load earlier comments");

    newest = () => page(narrowed, [mine, shared], 4);
    comeBack();
    await vi.waitFor(() => expect(comments()).toEqual([mine.id]));
    earlier.resolve(page(openReview, [{ ...theirs, id: "another-past-guest" }], 1));
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(comments()).toEqual([mine.id]);
    newest = denied;
    comeBack();
    await vi.waitFor(() => {
      expect(comments()).toEqual([]);
      expect(panel.querySelector("[data-comments-composer]")).toBeNull();
      expect(pins).toEqual([]);
      expect(pickingEnabled).toBe(false);
    });

    if (end === "off") {
      newest = () => page(narrowed, [mine, shared], null);
      comeBack();
      await vi.waitFor(() => {
        expect(comments()).toEqual([mine.id]);
        expect(pickingEnabled).toBe(true);
      });
      layer.pick?.(pin, "Frame");
      expect(panel.textContent).toContain("Pinned to Frame");
    }
  } finally {
    controller.abort();
  }
});

describe.each(["earlier first", "newest first"] as const)("guest review with %s", order => {
  it.each(["narrowed", "view only", "off", "withdrawn"] as const)("applies the newest %s review with an edit open", async change => {
    const earlier = createDeferred<Response>();
    const newest = createDeferred<Response>();
    const pin = { frameId: "frame", nodeId: "node", x: 0.25, y: 0.5 };
    const pinned = (id: string, createdAt: number, mine: boolean) => {
      const row = plainComment(id, id, createdAt);
      return { ...row, mine, content: { ...row.content, v: {
        ...row.content.v, publicReview: { ...row.content.v.publicReview, pin },
      } } };
    };
    const mine = pinned("mine", 3, true);
    const theirs = pinned("theirs", 2, false);
    const oldest = pinned("oldest", 1, false);
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(Response.json({ ...openReview, nextBeforeSeq: 2, comments: [mine, theirs] }))
      .mockReturnValueOnce(earlier.promise)
      .mockReturnValueOnce(newest.promise)
      .mockResolvedValueOnce(Response.json({ ...openReview, commentMode: "view_only", nextBeforeSeq: null, comments: [oldest] }));
    const response = {
      narrowed: () => Response.json({
        ...openReview, commentVisibility: "own_and_replies", nextBeforeSeq: null, comments: [mine],
      }),
      "view only": () => Response.json({
        ...openReview, commentMode: "view_only", nextBeforeSeq: 2, comments: [mine, theirs],
      }),
      off: () => Response.json({ error: "public_share_comments_disabled" }, { status: 403 }),
      withdrawn: () => Response.json({ error: "public_share_unavailable" }, { status: 404 }),
    }[change];
    const expected = change === "narrowed" ? ["mine"]
      : change === "view only" ? (order === "earlier first" ? ["oldest", "theirs", "mine"] : ["theirs", "mine"])
      : [];
    const panel = document.createElement("aside");
    const controller = new AbortController();
    const rows = () => [...panel.querySelectorAll("[data-comment-thread]")].map(row => row.getAttribute("data-comment-thread"));
    const edit = () => panel.querySelector<HTMLTextAreaElement>('textarea[aria-label="Edit comment"]');
    try {
      const layer = mountPublicShareReviewPanel(panel, { client: createPanelClient(fetch), review: openReview,
        encrypted: false, storage: null, signal: controller.signal });
      let pinIds: readonly string[] = [];
      layer.observePins(pins => { pinIds = pins.map(pin => pin.id); });
      await vi.waitFor(() => expect(rows()).toEqual(["theirs", "mine"]));
      expect(pinIds).toEqual(["theirs", "mine"]);
      const draft = panel.querySelector<HTMLTextAreaElement>('textarea[aria-label="Comment"]')!;
      draft.value = "Unsent comment";
      clickButton(panel, "Edit");
      edit()!.value = "Unsent edit";
      edit()!.dispatchEvent(new Event("input", { bubbles: true }));
      clickButton(panel, "Load earlier comments");
      document.dispatchEvent(new Event("visibilitychange"));

      const earlierPage = Response.json({ ...openReview, nextBeforeSeq: null, comments: [oldest] });
      if (order === "earlier first") {
        earlier.resolve(earlierPage);
        await vi.waitFor(() => expect(rows()).toEqual(["oldest", "theirs", "mine"]));
      }
      newest.resolve(response());
      await vi.waitFor(() => {
        expect(rows()).toEqual(expected);
        expect(panel.querySelector("[data-comments-composer]") !== null).toBe(change === "narrowed");
      });
      if (order === "newest first") {
        earlier.resolve(earlierPage);
        await new Promise(resolve => setTimeout(resolve, 0));
      }
      expect(rows()).toEqual(expected);
      expect(pinIds).toEqual(expected);
      expect(draft.value).toBe("Unsent comment");
      if (change === "narrowed" || change === "view only") {
        expect(edit()?.value).toBe("Unsent edit");
        expect(panel.querySelector("[data-comment-thread=mine] [data-primary]") !== null).toBe(change === "narrowed");
        clickButton(panel, "Cancel");
      } else {
        expect(edit()).toBeNull();
        expect(panel.querySelector<HTMLElement>("[data-comments-status]")?.hidden).toBe(false);
      }
    } finally {
      controller.abort();
    }
  });
});

it.each(["retained", "moderated"] as const)("applies new replies while the edited row is %s", async state => {
  const pin = { frameId: "frame", nodeId: "node", x: 0.25, y: 0.5 };
  const row = plainComment("mine", "My comment", 2);
  const mine = { ...row, content: { ...row.content, v: {
    ...row.content.v, publicReview: { ...row.content.v.publicReview, pin },
  } } };
  const theirs = { ...plainComment("theirs", "Another guest", 1), mine: false };
  const answer = { ...plainComment("answer", "Owner answer", 3), author: "owner", mine: false, replyTo: theirs.id };
  const page = (comments: readonly unknown[]) => Response.json({ ...openReview, nextBeforeSeq: null, comments });
  const fetch = vi.fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(page([mine, theirs]))
    .mockResolvedValueOnce(page([theirs, answer, ...(state === "retained" ? [mine] : [])]))
    .mockResolvedValueOnce(page([theirs, answer, mine]));
  const panel = document.createElement("aside");
  document.body.append(panel);
  const controller = new AbortController();
  const edit = () => panel.querySelector<HTMLTextAreaElement>('textarea[aria-label="Edit comment"]');
  try {
    const layer = mountPublicShareReviewPanel(panel, { client: createPanelClient(fetch), review: openReview,
      encrypted: false, storage: null, signal: controller.signal });
    let pinIds: readonly string[] = [];
    layer.observePins(pins => { pinIds = pins.map(pin => pin.id); });
    await vi.waitFor(() => expect(pinIds).toEqual(["mine"]));
    const draft = panel.querySelector<HTMLTextAreaElement>('textarea[aria-label="Comment"]')!;
    draft.value = "Unsent comment";
    clickButton(panel, "Edit");
    edit()!.value = "Unsent edit";
    edit()!.dispatchEvent(new Event("input", { bubbles: true }));
    edit()!.focus();
    edit()!.setSelectionRange(2, 6, "backward");

    document.dispatchEvent(new Event("visibilitychange"));
    await vi.waitFor(() => expect(panel.querySelector("[data-comment-reply]")?.textContent ?? "").toContain("Owner answer"));
    if (state === "retained") {
      expect(pinIds).toEqual(["mine"]);
      expect(edit()?.value).toBe("Unsent edit");
      expect(document.activeElement).toBe(edit());
      expect([edit()?.selectionStart, edit()?.selectionEnd, edit()?.selectionDirection]).toEqual([2, 6, "backward"]);
    } else {
      expect(panel.querySelector("[data-comment-thread=mine]")).toBeNull();
      expect(edit()?.value).toBe("Unsent edit");
      expect(edit()?.readOnly).toBe(true);
      expect(document.activeElement).toBe(edit());
      expect(pinIds).toEqual([]);
      document.dispatchEvent(new Event("visibilitychange"));
      await vi.waitFor(() => expect(pinIds).toEqual(["mine"]));
      expect(panel.querySelector("[data-comment-thread=mine] textarea")).toBeNull();
      expect(edit()?.value).toBe("Unsent edit");
      expect(fetch.mock.calls.map(([, init]) => init?.method)).toEqual(["GET", "GET", "GET"]);
    }
    expect(panel.querySelector<HTMLTextAreaElement>('textarea[aria-label="Comment"]')?.value).toBe("Unsent comment");
  } finally {
    controller.abort();
    panel.remove();
  }
});

it("keeps retained replies visible after deleting their parent", async () => {
  const review = { commentMode: "open" as const, commentVisibility: "everyone" as const, sealedDiscussionKey: null, email: { mode: "hidden" as const } };
  const comment = (id: string, replyTo: string | null, mine: boolean) => ({
    id, ...(replyTo === null ? {} : { replyTo }), mine, author: "guest", createdAt: 1,
    content: { t: "plain", v: { v: 1, parts: [{ t: "text", text: id }], publicReview: { name: id } } },
  });
  const client = createPublicShareReviewClient({
    origin: "https://viewer.example.test", lookupId: "link", guestSecret: "unused-by-fixture", fragmentSecret: "",
    consent: false, encrypted: false, review, randomBytes: length => new Uint8Array(length),
    fetch: async (_url, init) => Response.json(init?.method === "DELETE" ? { success: true }
      : { ...review, nextBeforeSeq: null, comments: [comment("Parent", null, true), comment("Reply", "Parent", false)] }),
  });
  const panel = document.createElement("aside");
  const controller = new AbortController();
  try {
    mountPublicShareReviewPanel(panel, { client, review, encrypted: false, storage: null, signal: controller.signal });
    await vi.waitFor(() => expect(panel.querySelectorAll("[data-comment]")).toHaveLength(2));
    const remove = [...panel.querySelectorAll("button")].find(button => button.textContent === "Delete")!;
    remove.click();
    panel.querySelector<HTMLElement>("[data-danger]")!.click();
    await vi.waitFor(() => {
      expect(panel.querySelectorAll("[data-comment]")).toHaveLength(1);
      expect(panel.querySelector("[data-comment-head] b")?.textContent).toBe("Reply");
    });
  } finally {
    controller.abort();
  }
});

it.each(["dialog", "pill"] as const)("lists signed reactor names and removes the guest's own reaction from the %s", async path => {
  // jsdom draws no top layer; the platform dialog is the only piece stood in for here.
  HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) { this.setAttribute("open", ""); };
  HTMLDialogElement.prototype.close = function (this: HTMLDialogElement) { this.dispatchEvent(new Event("close")); };
  const review = { commentMode: "open" as const, commentVisibility: "everyone" as const, sealedDiscussionKey: null, email: { mode: "hidden" as const } };
  const pill = (emoji: string, people: PublicShareGuestComment["reactions"][number]["people"]) => ({
    key: `u:${emoji}`, reaction: { kind: "unicode" as const, emoji }, count: people.length,
    mine: people.some(person => person.mine), viewerToken: people.some(person => person.mine) ? "my-token" : null, people,
  });
  const comment = (id: string, name: string, extra: Partial<PublicShareGuestComment>): PublicShareGuestComment => ({
    id, replyTo: null, mine: false, createdAt: 1, opened: { name, text: name, pins: [] }, reactions: [], ...extra,
  });
  const removeReaction = Promise.withResolvers<Awaited<ReturnType<PublicShareReviewClient["react"]>>>();
  const react = vi.fn<PublicShareReviewClient["react"]>(async (_id, change) =>
    change.operation === "remove" ? removeReaction.promise : { ok: true, value: [] });
  let signedName: string | null = "Ben Li";
  const client: PublicShareReviewClient = {
    readable: true, canAddReaction: true, react, discardPostDraft() {},
    list: async () => ({ ok: true, value: { review, nextBeforeSeq: null, comments: [
      comment("root", "Jules Roche", { mine: true, author: "guest", guestActorId: "me", reactions: [
        pill("❤️", [{ actorId: "owner", author: "owner", mine: false }, { actorId: "ben", author: "guest", mine: false }]),
        pill("🎉", [{ actorId: "quiet", author: "guest", mine: false }, { actorId: "me", author: "guest", mine: true }]),
        // Two signed-in people share one anonymous identity and still read as two.
        pill("👀", [{ actorId: "account", author: "account", mine: false }, { actorId: "account", author: "account", mine: false }]),
      ] }),
      ...(signedName === null ? [] : [comment("ben-note", signedName, { author: "guest", guestActorId: "ben" })]),
      comment("owner-reply", "Mika", { author: "owner", replyTo: "root" }),
    ] } }),
    post: async () => ({ ok: false, failure: "invalid" }), edit: async () => ({ ok: false, failure: "invalid" }), remove: async () => ({ ok: false, failure: "invalid" }),
  };
  const panel = document.createElement("aside");
  document.body.append(panel);
  const controller = new AbortController();
  try {
    mountPublicShareReviewPanel(panel, { client, review, encrypted: false, storage: null, signal: controller.signal });
    const people = () => [...panel.querySelectorAll("button")].find(button => button.textContent === "Reactions");
    await vi.waitFor(() => expect(people()).toBeDefined());
    const reaction = panel.querySelector<HTMLButtonElement>('[data-reaction-pill="u:🎉"]')!;
    expect(reaction.title).toBe("Guest — Guest (unverified), You — Guest (unverified)");
    expect(reaction.getAttribute("aria-description")).toBe(reaction.title);
    expect(reaction.textContent).toBe("🎉2");
    expect(reaction.getAttribute("aria-pressed")).toBe("true");
    people()!.click();
    const names = () => [...panel.querySelectorAll<HTMLElement>("[data-reactor]:not([hidden]) b")].map(node => node.textContent);
    expect(names()).toEqual(["You", "Mika", "Ben Li", "Guest", "Signed-in person", "Signed-in person"]);
    const unchangedDialog = panel.querySelector("dialog");
    const previousPeople = people();
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.waitFor(() => expect(people()).not.toBe(previousPeople));
    expect(panel.querySelector("dialog")).toBe(unchangedDialog);

    signedName = "Ben Chen";
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.waitFor(() => {
      expect(panel.querySelector<HTMLElement>('[data-reaction-pill="u:❤️"]')?.title).toContain("Ben Chen");
    });
    expect(panel.querySelector("dialog")).toBeNull();
    people()!.click();
    expect(names()).toContain("Ben Chen");

    signedName = null;
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.waitFor(() => {
      expect(panel.querySelector<HTMLElement>('[data-reaction-pill="u:❤️"]')?.title).toContain("Guest — Guest");
    });
    expect(panel.querySelector("dialog")).toBeNull();
    people()!.click();
    expect(names()).toEqual(["You", "Mika", "Guest", "Guest", "Signed-in person", "Signed-in person"]);
    panel.querySelectorAll<HTMLElement>("[role=tab]")[2]!.click();
    expect(names()).toEqual(["You", "Guest"]);
    const removable = panel.querySelectorAll<HTMLElement>("[data-reactor-glyphs] button");
    expect(removable).toHaveLength(1);
    if (path === "pill") {
      panel.querySelector<HTMLElement>('[data-reactor-list]')!.click();
      panel.querySelector<HTMLButtonElement>('[data-reaction-pill="u:🎉"]')!.click();
      people()!.click();
      expect(names()).toContain("You");
    } else {
      removable[0]!.click();
    }
    expect(react).toHaveBeenCalledWith("root", { operation: "remove", equalityToken: "my-token" });
    removeReaction.resolve({ ok: true, value: [] });
    await vi.waitFor(() => expect(panel.querySelector('[data-reaction-pill="u:🎉"]')).toBeNull());
    expect(panel.querySelector("dialog")).toBeNull();

    // Quick reactions stay behind React until the guest asks for them.
    expect(panel.querySelector("[data-reaction-add]")).toBeNull();
    await vi.waitFor(() => expect(panel.querySelector("[data-reaction-pill]")).toBeNull());
    panel.querySelector<HTMLElement>("[data-comment-react=root]")!.click();
    panel.querySelector<HTMLElement>("[data-reaction-add='🚀']")!.click();
    expect(react).toHaveBeenLastCalledWith("root", { operation: "add", reaction: { kind: "unicode", emoji: "🚀" } });
  } finally {
    controller.abort();
    panel.remove();
  }
});

it.each(["plain", "e2ee"] as const)("opens a signed custom reaction as details on a writable %s guest review", async mode => {
  const encrypted = mode === "e2ee";
  if (encrypted) {
    vi.stubGlobal("crypto", webcrypto);
    vi.stubGlobal("Uint8Array", new TextEncoder().encode("").constructor);
    onTestFinished(() => { vi.unstubAllGlobals(); });
  }
  const { showModal, close } = HTMLDialogElement.prototype;
  HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) { this.setAttribute("open", ""); };
  HTMLDialogElement.prototype.close = function (this: HTMLDialogElement) { this.dispatchEvent(new Event("close")); };
  const fragmentSecret = "A".repeat(43);
  const reviewKey = new Uint8Array(32).fill(9);
  const randomBytes = (length: number) => crypto.getRandomValues(new Uint8Array(length));
  const review = {
    ...openReview,
    sealedDiscussionKey: encrypted ? sealPublicShareDataKeyV1({ dataKey: reviewKey, secret: fragmentSecret, randomBytes }) : null,
  };
  const envelope = async (value: unknown) => encrypted
    ? { t: "encrypted", c: encodeBase64(await sealSessionDataKeyBundleV0(value, reviewKey)) }
    : { t: "plain", v: value };
  const unicode = { kind: "unicode", emoji: "👍" };
  const reactions = await Promise.all([
    { kind: "pack_asset", packId: "release-pack", assetId: "ship-it", version: "2", label: "Ship it" },
    unicode,
  ].map(async reaction => ({
    targetKind: "discussion_message", targetId: "comment", author: "owner", actorId: "owner", mine: false,
    encryptedPayload: await envelope(reaction),
  })));
  const content = await envelope({ v: 1, parts: [{ t: "text", text: "Ready?" }], publicReview: { name: "Owner" } });
  const writes = vi.fn(async () => Response.json({ facts: reactions }));
  const client = createPublicShareReviewClient({
    origin: "https://viewer.example.test", lookupId: "link", guestSecret: "guest-secret", fragmentSecret,
    encrypted, review, randomBytes, consent: false,
    fetch: async (_target, options) => options?.method === "PUT" ? writes() : Response.json({
      ...review, guestActorId: "visitor", nextBeforeSeq: null,
      comments: [{ id: "comment", author: "owner", mine: false, createdAt: 1, content, reactions }],
    }),
  });
  const panel = document.createElement("aside");
  document.body.append(panel);
  const controller = new AbortController();
  try {
    mountPublicShareReviewPanel(panel, { client, review, encrypted, storage: null, signal: controller.signal });
    const pills = () => [...panel.querySelectorAll<HTMLButtonElement>("[data-reaction-pill]")];
    await vi.waitFor(() => expect(pills()).toHaveLength(2));
    pills().find(pill => pill.textContent === "👍")!.click();
    await vi.waitFor(() => expect(writes).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(pills().every(pill => !pill.disabled)).toBe(true));
    pills().find(pill => pill.textContent !== "👍")!.click();
    expect(panel.querySelector("dialog[open] [data-reactor]")?.textContent ?? "").toContain("Owner");
    expect(writes).toHaveBeenCalledTimes(1);
  } finally {
    controller.abort();
    panel.remove();
    Object.assign(HTMLDialogElement.prototype, { showModal, close });
  }
});

const openReview = {
  commentMode: "open" as const,
  commentVisibility: "everyone" as const,
  sealedDiscussionKey: null,
  email: { mode: "hidden" as const },
};

function plainComment(id: string, text: string, createdAt: number) {
  return {
    id,
    mine: true,
    createdAt,
    content: { t: "plain" as const, v: { v: 1, parts: [{ t: "text" as const, text }], publicReview: { name: "Guest" } } },
  };
}

function createPanelClient(fetch: typeof globalThis.fetch, review: Parameters<typeof createPublicShareReviewClient>[0]["review"] = openReview) {
  return createPublicShareReviewClient({
    origin: "https://viewer.example.test",
    lookupId: "link",
    guestSecret: "g".repeat(43),
    fragmentSecret: "",
    consent: false,
    encrypted: false,
    review,
    fetch,
    randomBytes: length => new Uint8Array(length),
  });
}

function clickButton(parent: ParentNode, label: string): void {
  const button = [...parent.querySelectorAll<HTMLButtonElement>("button")].find(candidate => candidate.textContent === label);
  expect(button).toBeDefined();
  button?.click();
}

async function mountServedReview(
  fetchComments: typeof globalThis.fetch,
  readReview: () => Parameters<typeof createPublicShareReviewClient>[0]["review"] = () => openReview,
) {
  const origin = "https://viewer.example.test";
  const root = document.body.appendChild(document.createElement("main"));
  root.id = "public-share-viewer";
  root.setAttribute("data-public-share-delivery", "isolated-origin");
  const location = { origin, pathname: "/s/lookup", hash: `#k=${"A".repeat(43)}` };
  const handlers = new Map<string, () => void>();
  const NodeUint8Array = new TextEncoder().encode("").constructor;
  vi.stubGlobal("Uint8Array", NodeUint8Array);
  onTestFinished(() => {
    location.hash = "";
    handlers.get("hashchange")?.();
    root.remove();
    vi.unstubAllGlobals();
  });
  const fetch: typeof globalThis.fetch = async (target, options) => {
    if (!String(target).includes("/content")) return fetchComments(target, options);
    return Response.json({
      subject: { kind: "artifact", id: "artifact" }, encryptionMode: "plain", encryptedDataKey: null,
      keyDerivation: "fragment_v1", isConsentRequired: false, networkOff: false, messagesAccessToken: null,
      review: readReview(),
      content: { kind: "artifact", headerVersion: 1, bodyVersion: 1,
        header: encodePlainArtifactStoredContent({ title: "Shared page" }),
        body: encodePlainArtifactStoredContent({ body: "Shared text" }),
      },
    });
  };
  const { bundlePublicShareViewerForVm } = await import("./publicShareViewerVmFixture");
  runInNewContext(await bundlePublicShareViewerForVm(), {
    document, location, fetch,
    URL, URLSearchParams, TextEncoder, TextDecoder, Uint8Array: NodeUint8Array, crypto: webcrypto,
    atob, btoa, AbortController, Event, NodeFilter, addEventListener: handlers.set.bind(handlers),
  }, { contextCodeGeneration: { strings: false, wasm: false } });
  return {
    root,
    navigate(pathname: string, hash: string) {
      Object.assign(location, { pathname, hash });
      handlers.get("hashchange")?.();
    },
  };
}

function typeIn(parent: ParentNode, selector: string, value: string) {
  const field = parent.querySelector<HTMLInputElement | HTMLTextAreaElement>(selector)!;
  field.value = value;
  field.dispatchEvent(new Event("input", { bubbles: true }));
}

const replyEditor = 'textarea[data-comment-draft="reply"]';
const sendReply = `${replyEditor} + div button[data-primary]`;
const consentRequired = () => Response.json({ error: "consent_required", requiresConsent: true }, { status: 403 });

it.each(["reopened for everyone", "reopened for yours and replies", "no interruption", "another link", "ended", "fresh off"] as const)(
  "keeps the guest comment scoped when returning from consent (%s)", async journey => {
    const commentField = 'textarea[aria-label="Comment"]';
    const draft = "My unsent comment";
    const original = { ...plainComment("original", "Original thread", 1), mine: false, author: "guest" };
    const kept = plainComment("kept", "Guest's own thread", 2);
    const newAudience = plainComment("admitted", "Currently admitted thread", 3);
    const changedAudience = journey === "reopened for yours and replies";
    const different = plainComment("different", "Different link thread", 3);
    const posted = plainComment("posted", draft, 4);
    const denied = Response.json({ error: "public_share_comments_disabled" }, { status: 403 });
    let mode: "open" | "off" = journey === "fresh off" ? "off" : "open";
    let visibility: "everyone" | "own_and_replies" = "everyone";
    let needsConsent = false;
    let ended = false;
    let reads = 0;
    const sent: string[] = [];
    let accepted = 0;
    const review = () => ({
      ...openReview, commentMode: mode, commentVisibility: visibility,
      email: changedAudience && mode !== "off" ? { mode: "plain" as const } : openReview.email,
    });
    const { root, navigate } = await mountServedReview(async (target, options) => {
      const url = new URL(String(target));
      const consent = url.searchParams.get("consent") === "true";
      const post = options?.method === "POST";
      if (post) sent.push(String(options.body));
      else reads++;
      if (needsConsent && !consent) return consentRequired();
      if (ended) return new Response(null, { status: 404 });
      if (mode === "off") return denied.clone();
      if (post) {
        accepted++;
        return Response.json({ comment: posted });
      }
      const earlier = url.searchParams.has("beforeSeq");
      const narrowed = visibility === "own_and_replies";
      const rows = url.pathname.includes("/different/") ? [different]
        : narrowed ? (earlier ? [kept] : [newAudience])
        : changedAudience ? [kept, original] : [original];
      return Response.json({
        ...review(), nextBeforeSeq: narrowed && !earlier ? 3 : null,
        comments: accepted && !earlier ? [posted, ...rows] : rows,
      });
    }, review);
    const text = () => root.querySelector<HTMLTextAreaElement>(commentField)?.value;
    const foreground = () => document.dispatchEvent(new Event("visibilitychange"));

    if (journey === "fresh off") {
      await vi.waitFor(() => expect(root.textContent).toContain("Shared text"));
      foreground();
      expect(reads).toBe(0);
      expect(root.querySelector("[data-public-share-comments]")).toBeNull();
      return;
    }
    await vi.waitFor(() => expect(root.textContent).toContain("Original thread"));
    typeIn(root, 'input[autocomplete="name"]', "Guest");
    typeIn(root, commentField, draft);
    clickButton(threadFor(root, "Original thread"), "Reply");
    typeIn(root, replyEditor, "An unsent reply");
    if (changedAudience) {
      typeIn(root, 'input[autocomplete="email"]', "guest@example.test");
      const prose = root.querySelector("[data-public-share-prose]")!;
      const range = document.createRange();
      range.selectNodeContents(prose);
      const selection = document.getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);
      prose.dispatchEvent(new Event("mouseup"));
      clickButton(root, "Comment on selection");
      selection.removeAllRanges();
      expect(root.textContent).toContain('On "Shared text"');
      clickButton(threadFor(root, "Guest's own thread"), "Reply");
      typeIn(root, replyEditor, "Reply to my thread");
      clickButton(threadFor(root, "Guest's own thread"), "Edit");
      typeIn(root, 'textarea[data-comment-draft="edit"]', "Edit to my thread");
    }

    needsConsent = true;
    clickButton(root, "Post");
    await vi.waitFor(() => expect(root.textContent).toContain("Continue"));
    expect(accepted).toBe(0);
    expect(sent).toHaveLength(1);
    if (journey !== "no interruption") mode = "off";
    clickButton(root, "Continue");
    await vi.waitFor(() => expect(root.textContent).toContain("Shared text"));

    if (mode === "off") {
      expect(text()).toBeUndefined();
      expect(root.querySelector(replyEditor)).toBeNull();
      expect(root.textContent).not.toContain("Original thread");
      expect(sent).toHaveLength(1);
      expect(accepted).toBe(0);
      if (journey === "ended") {
        ended = true;
        foreground();
        await vi.waitFor(() => expect(root.textContent).toContain("This link is no longer available."));
        expect(text()).toBeUndefined();
        return;
      }
      mode = "open";
      if (journey === "another link") {
        needsConsent = false;
        navigate("/s/different", `#k=${"B".repeat(43)}`);
      } else {
        if (changedAudience) visibility = "own_and_replies";
        foreground();
      }
    }

    if (journey === "another link") {
      await vi.waitFor(() => expect(root.textContent).toContain("Different link thread"));
      expect(text()).toBe("");
      expect(root.querySelector(replyEditor)).toBeNull();
      expect(root.querySelector('[data-comment-draft="withdrawn-reply"]')).toBeNull();
      expect(sent).toHaveLength(1);
      return;
    }
    await vi.waitFor(() => expect(text()).toBe(draft));
    if (changedAudience) {
      expect(root.textContent).toContain("Currently admitted thread");
      expect(root.textContent).not.toContain("Original thread");
      expect(root.querySelector<HTMLInputElement>('input[autocomplete="name"]')?.value).toBe("Guest");
      expect(root.querySelector<HTMLInputElement>('input[autocomplete="email"]')?.value).toBe("guest@example.test");
      expect(root.textContent).toContain('On "Shared text"');
      const own = root.querySelector('[data-comment-thread="kept"]');
      expect(own?.querySelector<HTMLTextAreaElement>(replyEditor)?.value).toBe("Reply to my thread");
      expect(own?.querySelector<HTMLTextAreaElement>('textarea[data-comment-draft="edit"]')?.value).toBe("Edit to my thread");
      const withdrawn = root.querySelector<HTMLTextAreaElement>('textarea[data-comment-draft="withdrawn-reply"]');
      expect(withdrawn?.value).toBe("An unsent reply");
      expect(withdrawn?.readOnly).toBe(true);
    } else {
      expect(root.querySelector<HTMLTextAreaElement>(replyEditor)?.value).toBe("An unsent reply");
    }
    expect(sent).toHaveLength(1);
    expect(accepted).toBe(0);
    clickButton(root, "Post");
    await vi.waitFor(() => expect(threadFor(root, draft).textContent).toContain(draft));
    expect(text()).toBe("");
    expect(accepted).toBe(1);
    expect(sent).toEqual([sent[0], sent[0]]);
  },
);

it.each(["read first", "write first", "newer draft", "write refused"] as const)(
  "settles an overlapping reply across paging and Continue (%s)", async order => {
    const parent = plainComment("parent", "Reply target", 2);
    const previous = plainComment("previous", "Older comment", 1);
    const posted = { ...plainComment("posted", "Sent reply", 3), replyTo: parent.id };
    const earlier = createDeferred<Response>();
    const pending = createDeferred<Response>();
    const followup = createDeferred<Response>();
    onTestFinished(() => followup.resolve(consentRequired()));
    const sent: string[] = [];
    let acknowledged = false;
    const fetch: typeof globalThis.fetch = async (target, options) => {
      const url = new URL(String(target));
      const consent = url.searchParams.get("consent") === "true";
      if (options?.method === "POST") {
        sent.push(String(options.body));
        if (!consent) return pending.promise;
        return Response.json({ comment: posted });
      }
      if (!consent && url.searchParams.has("beforeSeq")) return earlier.promise;
      if (!consent && acknowledged) return followup.promise;
      return Response.json({ ...openReview, nextBeforeSeq: consent ? null : 2,
        comments: consent ? [...(acknowledged ? [posted] : []), parent, previous] : [parent],
      });
    };
    const { root } = await mountServedReview(fetch);
    await vi.waitFor(() => expect(root.textContent).toContain("Reply target"));
    typeIn(root, 'input[autocomplete="name"]', "Guest");
    clickButton(threadFor(root, "Reply target"), "Reply");
    typeIn(root, replyEditor, "Sent reply");
    // The paging request is already in flight when the guest sends.
    clickButton(root, "Load earlier comments");
    root.querySelector<HTMLButtonElement>(sendReply)!.click();
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    if (order === "newer draft") typeIn(root, replyEditor, "A newer draft");

    const finishWrite = () => {
      acknowledged = order !== "write refused";
      pending.resolve(acknowledged ? Response.json({ comment: posted }) : consentRequired());
    };
    if (order === "write first") {
      finishWrite();
      await vi.waitFor(() => expect(root.textContent).toContain("Sent reply"));
    }
    earlier.resolve(consentRequired());
    await vi.waitFor(() => expect(root.textContent).toContain("Continue"));
    expect(root.querySelector("textarea")).toBeNull();
    clickButton(root, "Continue");
    if (order !== "write first") finishWrite();

    await vi.waitFor(() => expect(root.textContent).toContain("Older comment"));
    const draft = root.querySelector<HTMLTextAreaElement>(replyEditor);
    if (acknowledged) expect(root.querySelector("[data-comment-reply]")?.textContent).toContain("Sent reply");
    expect(sent).toHaveLength(1);
    if (order === "write refused") {
      expect(draft?.value).toBe("Sent reply");
      root.querySelector<HTMLButtonElement>(sendReply)!.click();
      await vi.waitFor(() => expect(sent).toHaveLength(2));
      expect(sent[1]).toBe(sent[0]);
    } else if (order === "newer draft") {
      expect(draft?.value).toBe("A newer draft");
    } else {
      expect(draft).toBeNull();
      clickButton(threadFor(root, "Reply target"), "Reply");
      expect(root.querySelector<HTMLTextAreaElement>(replyEditor)?.value).toBe("");
    }
  },
);

it("keeps copyable withdrawn drafts through Continue and respects Discard", async () => {
  const edit = plainComment("edit", "Owned comment", 1);
  const reply = plainComment("reply", "Reply target", 2);
  const cancel = plainComment("cancel", "Cancel target", 3);
  let rows = [edit, reply, cancel];
  let required = false;
  const fetch = vi.fn<typeof globalThis.fetch>(async url => {
    if (required && new URL(String(url)).searchParams.get("consent") !== "true") return consentRequired();
    return Response.json({ ...openReview, nextBeforeSeq: null, comments: rows });
  });
  const { root } = await mountServedReview(fetch);
  await vi.waitFor(() => expect(root.textContent).toContain("Owned comment"));
  clickButton(threadFor(root, "Owned comment"), "Edit");
  typeIn(root, 'textarea[data-comment-draft="edit"]', "Copy my edit");
  clickButton(threadFor(root, "Cancel target"), "Reply");
  typeIn(root, replyEditor, "Discard this reply");
  clickButton(threadFor(root, "Reply target"), "Reply");
  typeIn(root, replyEditor, "Copy my reply");

  rows = [];
  document.dispatchEvent(new Event("visibilitychange"));
  const recovery = (kind: string) => [...root.querySelectorAll<HTMLTextAreaElement>(`[data-comment-draft="withdrawn-${kind}"]`)];
  await vi.waitFor(() => expect(recovery("reply")).toHaveLength(2));
  expect(recovery("edit")[0]?.value).toBe("Copy my edit");
  clickButton(recovery("reply").find(area => area.value === "Discard this reply")!.parentElement!, "Discard");

  required = true;
  document.dispatchEvent(new Event("visibilitychange"));
  await vi.waitFor(() => expect(root.textContent).toContain("Continue"));
  clickButton(root, "Continue");
  await vi.waitFor(() => expect(root.textContent).toContain("No comments yet"));
  expect(recovery("edit").map(area => [area.value, area.readOnly])).toEqual([["Copy my edit", true]]);
  expect(recovery("reply").map(area => [area.value, area.readOnly])).toEqual([["Copy my reply", true]]);
  expect(root.querySelector("[data-comment-thread], [data-comment-draft=edit], [data-comment-draft=reply]")).toBeNull();
  expect(fetch.mock.calls.every(([, options]) => options?.method === "GET")).toBe(true);
});

it.each(["refresh", "send", "earlier page failure", "earlier page withdrawal"] as const)("keeps guest drafts when the open page requires consent on %s", async trigger => {
  const origin = "https://viewer.example.test";
  const root = document.body.appendChild(document.createElement("main"));
  root.id = "public-share-viewer";
  root.setAttribute("data-public-share-delivery", "isolated-origin");
  const content = {
    subject: { kind: "artifact", id: "artifact" }, encryptionMode: "plain", encryptedDataKey: null,
    keyDerivation: "fragment_v1", isConsentRequired: false, networkOff: false, messagesAccessToken: null,
    review: openReview,
    content: {
      kind: "artifact", headerVersion: 1, bodyVersion: 1,
      header: encodePlainArtifactStoredContent({ title: "Shared page" }),
      body: encodePlainArtifactStoredContent({ body: "Shared text" }),
    },
  };
  const existing = plainComment("existing", "Earlier comment", 1);
  const recent = plainComment("recent", "Recent comment", 10);
  const olderDraft = trigger !== "refresh";
  const recentPage = [
    recent,
    plainComment("bridge", "A comment between pages", 30),
  ];
  const olderPage = [
    plainComment("earlier", "An earlier comment", 20),
    existing,
  ];
  let required = false;
  let failEarlierPage = trigger === "earlier page failure";
  const sends: Array<{ text: string; consent: boolean }> = [];
  const guestSecrets = new Set<string | null>();
  const sentBodies = new Set<RequestInit["body"]>();
  let admitted = false;
  const fetch: typeof globalThis.fetch = async (target, options) => {
    const url = new URL(String(target));
    const consent = url.searchParams.get("consent") === "true";
    guestSecrets.add(new Headers(options?.headers).get("x-public-share-guest-secret"));
    const write = options?.method === "POST";
    if (write) {
      sentBodies.add(options.body);
      sends.push({ text: JSON.parse(String(options.body)).content.v.parts[0].text, consent });
    }
    if (required && !consent) return Response.json({ error: "consent_required", requiresConsent: true }, { status: 403 });
    if (url.pathname.endsWith("/content")) {
      admitted = consent;
      return Response.json({ ...content, isConsentRequired: required });
    }
    if (required && !admitted) throw new Error("Open the Artifact with consent before requesting its review.");
    if (write) return Response.json({ comment: { ...plainComment("reply", "Draft reply", 2), replyTo: existing.id } });
    if (olderDraft) {
      if (!url.searchParams.has("beforeSeq")) {
        return Response.json({ ...openReview, nextBeforeSeq: 30, comments: recentPage });
      }
      if (consent && failEarlierPage) {
        failEarlierPage = false;
        return new Response(null, { status: 503 });
      }
      const withdrawn = consent && trigger === "earlier page withdrawal";
      return Response.json({
        ...openReview,
        nextBeforeSeq: withdrawn ? 10 : 11,
        comments: withdrawn ? [olderPage[0]!, plainComment("older", "Another older comment", 10)] : olderPage,
      });
    }
    return Response.json({ ...openReview, nextBeforeSeq: null, comments: [existing] });
  };
  const viewerLocation = { origin, pathname: "/s/lookup", hash: `#k=${"A".repeat(43)}` };
  const handlers = new Map<string, () => void>();
  const NodeUint8Array = new TextEncoder().encode("").constructor;
  vi.stubGlobal("Uint8Array", NodeUint8Array);
  try {
    const { bundlePublicShareViewerForVm } = await import("./publicShareViewerVmFixture");
    const page = await bundlePublicShareViewerForVm();
    runInNewContext(page, {
      document, location: viewerLocation, fetch,
      URL, URLSearchParams, TextEncoder, TextDecoder, Uint8Array: NodeUint8Array, crypto: webcrypto,
      atob, btoa, AbortController, Event, addEventListener: handlers.set.bind(handlers),
    }, { contextCodeGeneration: { strings: false, wasm: false } });
    if (olderDraft) {
      await vi.waitFor(() => expect(root.textContent).toContain("Recent comment"));
      clickButton(root, "Load earlier comments");
    }
    await vi.waitFor(() => expect(root.textContent).toContain("Earlier comment"));
    const type = (selector: string, value: string) => {
      const field = root.querySelector<HTMLInputElement | HTMLTextAreaElement>(selector)!;
      field.value = value;
      field.dispatchEvent(new Event("input", { bubbles: true }));
    };
    type('input[autocomplete="name"]', "Guest");
    type('textarea[aria-label="Comment"]', "Draft comment");
    clickButton(threadFor(root, "Earlier comment"), "Reply");
    type('textarea[data-comment-draft="reply"]', "Draft reply");
    clickButton(threadFor(root, "Earlier comment"), "Edit");
    type('textarea[data-comment-draft="edit"]', "Draft edit");

    required = true;
    if (trigger === "send") root.querySelector<HTMLButtonElement>('textarea[data-comment-draft="reply"] + div button[data-primary]')!.click();
    else document.dispatchEvent(new Event("visibilitychange"));

    await vi.waitFor(() => expect([...root.querySelectorAll("button")].some(button => button.textContent === "Continue")).toBe(true));
    expect(root.textContent).not.toContain("Shared text");
    expect(root.textContent).not.toContain("Earlier comment");
    expect(root.querySelector("textarea")).toBeNull();
    clickButton(root, "Continue");
    if (trigger === "earlier page failure") {
      await vi.waitFor(() => expect(root.textContent).toContain("Try again"));
      clickButton(root, "Try again");
    }
    if (trigger === "earlier page withdrawal") {
      const area = (kind: string) => root.querySelector<HTMLTextAreaElement>(`[data-comment-draft="withdrawn-${kind}"]`);
      await vi.waitFor(() => expect(area("edit")?.value).toBe("Draft edit"));
      expect(area("edit")?.readOnly).toBe(true);
      expect(area("reply")?.value).toBe("Draft reply");
      expect(area("reply")?.readOnly).toBe(true);
      expect(root.textContent).toContain("Load earlier comments");
      clickButton(area("edit")!.parentElement!, "Discard");
      expect(area("edit")).toBeNull();
      expect(sends).toEqual([]);
      return;
    }

    await vi.waitFor(() => expect(root.querySelector<HTMLTextAreaElement>('textarea[data-comment-draft="edit"]')?.value).toBe("Draft edit"));
    expect(root.textContent).toContain("Shared text");
    expect(root.querySelector<HTMLTextAreaElement>('textarea[aria-label="Comment"]')?.value).toBe("Draft comment");
    expect(root.querySelector<HTMLTextAreaElement>('textarea[data-comment-draft="reply"]')?.value).toBe("Draft reply");
    const refused = trigger === "send" ? [{ text: "Draft reply", consent: false }] : [];
    expect(sends).toEqual(refused);
    root.querySelector<HTMLButtonElement>('textarea[data-comment-draft="reply"] + div button[data-primary]')!.click();
    await vi.waitFor(() => expect(sends).toEqual([...refused, { text: "Draft reply", consent: true }]));
    expect(sentBodies.size).toBe(1);
    expect([...guestSecrets]).toEqual([expect.any(String)]);
  } finally {
    viewerLocation.hash = "";
    handlers.get("hashchange")?.();
    root.remove();
    vi.unstubAllGlobals();
  }
});

function threadFor(panel: HTMLElement, text: string): HTMLElement {
  const thread = [...panel.querySelectorAll<HTMLElement>("[data-comment-thread]")]
    .find(candidate => candidate.textContent?.includes(text));
  expect(thread).toBeDefined();
  return thread!;
}

it("keeps each unsent guest reply while moving between threads on the same page", async () => {
  const panel = document.createElement("aside");
  document.body.append(panel);
  const controller = new AbortController();
  const fetch = vi.fn<typeof globalThis.fetch>(async () => Response.json({
    ...openReview, nextBeforeSeq: null, comments: [
      plainComment("first", "First comment", 1),
      plainComment("second", "Second comment", 2),
    ],
  }));
  const reply = (thread: string) => clickButton(threadFor(panel, thread), "Reply");
  const field = (thread: string) =>
    threadFor(panel, thread).querySelector<HTMLTextAreaElement>('textarea[aria-label="Reply"]')!;
  const write = (thread: string, value: string) => {
    const input = field(thread);
    input.value = value;
    input.dispatchEvent(new Event("input", { bubbles: true }));
  };
  try {
    mountPublicShareReviewPanel(panel, { client: createPanelClient(fetch), review: openReview,
      encrypted: false, storage: null, signal: controller.signal });
    await vi.waitFor(() => expect(panel.textContent).toContain("Second comment"));
    reply("First comment");
    write("First comment", "Keep this wording 🌱");
    reply("First comment");
    expect(field("First comment").value).toBe("Keep this wording 🌱");

    reply("Second comment");
    write("Second comment", "Another thought 🧭");
    reply("First comment");
    expect(field("First comment").value).toBe("Keep this wording 🌱");
    reply("Second comment");
    expect(field("Second comment").value).toBe("Another thought 🧭");

    clickButton(threadFor(panel, "Second comment"), "Cancel");
    reply("Second comment");
    expect(field("Second comment").value).toBe("");
    reply("First comment");
    expect(field("First comment").value).toBe("Keep this wording 🌱");
  } finally {
    controller.abort();
    panel.remove();
  }
});

it("sends the same reply again after a lost confirmation and a visit to another thread", async () => {
  const panel = document.createElement("aside");
  const controller = new AbortController();
  const sends: string[] = [];
  const fetch = vi.fn<typeof globalThis.fetch>(async (_url, init) => {
    if (init?.method === "POST") {
      sends.push(String(init.body));
      throw new TypeError("Response lost");
    }
    return Response.json({ ...openReview, nextBeforeSeq: null, comments: [
      plainComment("first", "First comment", 1), plainComment("second", "Second comment", 2),
    ] });
  });
  const open = (thread: string) => clickButton(threadFor(panel, thread), "Reply");
  const write = (thread: string, value: string) => {
    const input = threadFor(panel, thread).querySelector<HTMLTextAreaElement>('textarea[aria-label="Reply"]')!;
    input.value = value;
    input.dispatchEvent(new Event("input", { bubbles: true }));
  };
  const send = async (thread: string) => {
    const count = sends.length;
    threadFor(panel, thread).querySelector<HTMLButtonElement>("[data-primary]")!.click();
    await vi.waitFor(() => expect(sends).toHaveLength(count + 1));
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(panel.querySelector("[data-comments-status]")?.textContent).toContain("Try again");
  };
  try {
    mountPublicShareReviewPanel(panel, { client: createPanelClient(fetch), review: openReview,
      encrypted: false, storage: null, signal: controller.signal });
    await vi.waitFor(() => expect(panel.textContent).toContain("Second comment"));
    panel.querySelector<HTMLInputElement>('input[autocomplete="name"]')!.value = "Guest";
    open("First comment");
    write("First comment", "Reply one");
    await send("First comment");
    open("Second comment");
    write("Second comment", "Reply two");
    await send("Second comment");
    open("First comment");
    await send("First comment");
    open("Second comment");
    await send("Second comment");
    expect(sends[2]).toBe(sends[0]);
    expect(sends[3]).toBe(sends[1]);

    write("Second comment", "Reply two, changed");
    await send("Second comment");
    expect(JSON.parse(sends[4]!).localId).not.toBe(JSON.parse(sends[1]!).localId);
  } finally {
    controller.abort();
  }
});

it("focuses an open reply and preserves its prepared post when returning to the same comment", async () => {
  const panel = document.createElement("aside");
  document.body.append(panel);
  const controller = new AbortController();
  const root = plainComment("root", "Earlier comment", 1);
  const saved = { ...plainComment("reply", "Keep this reply", 2), replyTo: root.id };
  const page = (comments: readonly unknown[]) => Response.json({ ...openReview, nextBeforeSeq: null, comments });
  const fetch = vi.fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(page([root]))
    .mockRejectedValueOnce(new TypeError("Response lost"))
    .mockResolvedValueOnce(Response.json({ comment: saved }))
    .mockResolvedValueOnce(page([root, saved]));
  const thread = () => panel.querySelector<HTMLElement>('[data-comment-thread="root"]')!;
  const field = () => thread().querySelector<HTMLTextAreaElement>('textarea[aria-label="Reply"]')!;
  const send = () => thread().querySelector<HTMLButtonElement>("[data-primary]")!.click();
  try {
    mountPublicShareReviewPanel(panel, { client: createPanelClient(fetch), review: openReview,
      encrypted: false, storage: null, signal: controller.signal });
    await vi.waitFor(() => expect(thread()).not.toBeNull());
    const name = panel.querySelector<HTMLInputElement>('input[autocomplete="name"]')!;
    name.value = "Guest";
    clickButton(thread(), "Reply");
    field().value = "Keep this reply";
    field().dispatchEvent(new Event("input", { bubbles: true }));
    send();
    await vi.waitFor(() => expect(panel.querySelector("[data-comments-status]")?.textContent).toContain("Try again"));

    name.focus();
    clickButton(thread(), "Reply");
    expect(field().value).toBe("Keep this reply");
    expect(document.activeElement).toBe(field());
    send();
    await vi.waitFor(() => expect(thread().querySelector("[data-comment-reply]")?.textContent).toContain("Keep this reply"));
    const posts = fetch.mock.calls.filter(([, init]) => init?.method === "POST");
    expect(posts).toHaveLength(2);
    expect(posts[1]?.[1]?.body).toBe(posts[0]?.[1]?.body);
  } finally {
    controller.abort();
    panel.remove();
  }
});

it.each([
  { draft: "reply", change: "unchanged" },
  { draft: "edit", change: "unchanged" },
  { draft: "reply", change: "removed" },
  { draft: "reply", change: "narrowed" },
  { draft: "edit", change: "narrowed-own" },
  { draft: "reply", change: "narrowed-own" },
  { draft: "reply", change: "narrowed-owner-answer" },
] as const)("reconciles an older $draft draft after the $change review read", async ({ draft, change }) => {
  const panel = document.createElement("aside");
  const controller = new AbortController();
  const older = {
    ...plainComment("older", "Older topic", 1),
    mine: change !== "narrowed" && change !== "narrowed-owner-answer",
    ...(change === "narrowed-owner-answer" ? { author: "owner", replyTo: "my-original-comment" } : {}),
  };
  const latest = Array.from({ length: 30 }, (_, index) => ({
    ...plainComment(`latest-${index}`, `Recent topic ${index}`, index + 2),
    mine: !change.startsWith("narrowed") || index > 0,
  }));
  const observer = plainComment("later", "Later server comment", 32);
  const reply = { ...plainComment("reply", "Keep this draft", 33), replyTo: older.id };
  const initialReview = { ...openReview, commentVisibility: change.startsWith("narrowed") ? "everyone" as const : "own_and_replies" as const };
  const narrowed = { ...openReview, commentVisibility: "own_and_replies" as const };
  let review = initialReview;
  let earlier = change === "narrowed-owner-answer"
    ? [older, plainComment("my-original-comment", "My original comment", 0)] : [older];
  let newest = latest;
  let latestCursor: number | null = 2;
  const fetch = vi.fn<typeof globalThis.fetch>(async (url, init) => {
    if (init?.method === "POST") {
      newest = [...latest.slice(1), reply];
      latestCursor = 3;
      return Response.json({ comment: reply });
    }
    if (init?.method === "PATCH") return Response.json({ success: true });
    const paging = new URL(String(url)).searchParams.has("beforeSeq");
    const rows = paging && change === "narrowed-owner-answer" && review === initialReview ? [older] : earlier;
    return Response.json({ ...review, comments: paging ? rows : newest, nextBeforeSeq: paging ? null : latestCursor });
  });
  const thread = () => panel.querySelector<HTMLElement>('[data-comment-thread="older"]');
  const field = () => thread()?.querySelector<HTMLTextAreaElement>("textarea");
  const open = () => clickButton(thread()!, draft === "reply" ? "Reply" : "Edit");
  const returnToTab = () => document.dispatchEvent(new Event("visibilitychange"));
  try {
    mountPublicShareReviewPanel(panel, { client: createPanelClient(fetch), review: initialReview,
      encrypted: false, storage: null, signal: controller.signal });
    await vi.waitFor(() => expect(panel.querySelectorAll("[data-comment-thread]")).toHaveLength(latest.length));
    clickButton(panel, "Load earlier comments");
    await vi.waitFor(() => expect(thread()).not.toBeNull());
    panel.querySelector<HTMLInputElement>('input[autocomplete="name"]')!.value = "Guest";
    open();
    field()!.value = "Keep this draft";
    field()!.dispatchEvent(new Event("input", { bubbles: true }));

    if (change.startsWith("narrowed")) {
      review = narrowed;
      newest = latest.filter((_, index) => index > 0);
    }
    if (change === "removed") earlier = [];
    const readsBeforeRefresh = fetch.mock.calls.length;
    returnToTab();
    await vi.waitFor(() => expect(fetch.mock.calls.length).toBeGreaterThan(readsBeforeRefresh));
    if (change !== "unchanged") await vi.waitFor(() => expect(thread()).toBeNull());

    if (change === "narrowed-owner-answer") {
      expect(panel.textContent).not.toContain("Older topic");
      expect(panel.textContent).not.toContain("Recent topic 0");
      clickButton(panel, "Load earlier comments");
      const original = () => panel.querySelector<HTMLElement>('[data-comment-thread="my-original-comment"]');
      await vi.waitFor(() => expect(original()?.textContent).toContain("Older topic"));
      expect(original()?.querySelector<HTMLTextAreaElement>('textarea[aria-label="Reply"]')?.value).toBe("Keep this draft");
      expect(panel.textContent).not.toContain("Recent topic 0");
    } else if (change === "narrowed-own") {
      expect(panel.querySelector('[data-comment-thread="latest-0"]')).toBeNull();
      if (draft === "reply") {
        // The policy can change again before this Guest returns to the older page.
        review = initialReview;
        returnToTab();
        await vi.waitFor(() => expect(panel.querySelector("[data-comments-mode-short]")?.textContent).toBe("Everyone’s"));
        review = narrowed;
        returnToTab();
        await vi.waitFor(() => expect(panel.querySelector("[data-comments-mode-short]")?.textContent).toBe("Yours + replies"));
      }
      clickButton(panel, "Load earlier comments");
      await vi.waitFor(() => expect(field()?.value).toBe("Keep this draft"));
      expect(panel.querySelector('[data-comment-thread="latest-0"]')).toBeNull();
    } else if (change === "unchanged") {
      await vi.waitFor(() => expect(thread()).not.toBeNull());
      expect(field()?.value).toBe("Keep this draft");
      thread()!.querySelector<HTMLButtonElement>("[data-primary]")!.click();
      if (draft === "reply") {
        await vi.waitFor(() => expect(panel.textContent).toContain("Keep this draft"));
        const post = fetch.mock.calls.find(([, init]) => init?.method === "POST");
        expect(JSON.parse(String(post?.[1]?.body)).replyTo).toBe(older.id);
      } else {
        await vi.waitFor(() => expect(thread()?.textContent).toContain("Keep this draft"));
      }
    } else {
      if (change === "removed") await vi.waitFor(() => expect(panel.querySelector("[data-comments-more]")).toBeNull());
      expect(panel.querySelector<HTMLTextAreaElement>('[data-comment-draft="withdrawn-reply"]')?.value).toBe("Keep this draft");
      // Once new evidence admits the target again, the recovered text does not reattach.
      review = initialReview;
      newest = [older, observer];
      latestCursor = null;
      returnToTab();
      await vi.waitFor(() => expect(thread()).not.toBeNull());
      expect(field()).toBeNull();
      open();
      expect(field()?.value).toBe("");
      clickButton(thread()!, "Cancel");
      expect(field()).toBeNull();
    }
  } finally {
    controller.abort();
  }
});

it.each(["refused edit", "untouched edit"] as const)(
  "keeps only unsent edits copyable after a comment is withdrawn on %s", async change => {
    const panel = document.createElement("aside");
    const controller = new AbortController();
    const removed = plainComment("removed", "Original comment", 1);
    const kept = plainComment("kept", "Surviving comment", 2);
    let comments = [removed, kept];
    const fetch = vi.fn<typeof globalThis.fetch>(async (_, init) => {
      if (init?.method === "PATCH") return Response.json({ error: "discussion_not_found" }, { status: 404 });
      return Response.json({ ...openReview, nextBeforeSeq: null, comments });
    });
    const removedThread = () => panel.querySelector<HTMLElement>('[data-comment-thread="removed"]');
    const keptThread = () => panel.querySelector<HTMLElement>('[data-comment-thread="kept"]');
    const recovered = () => panel.querySelector<HTMLTextAreaElement>('textarea[data-comment-draft="withdrawn-edit"]');
    const enter = (area: HTMLTextAreaElement, value: string) => {
      area.value = value;
      area.dispatchEvent(new Event("input", { bubbles: true }));
    };
    const returnToTab = () => document.dispatchEvent(new Event("visibilitychange"));
    try {
      mountPublicShareReviewPanel(panel, { client: createPanelClient(fetch), review: openReview,
        encrypted: false, storage: null, signal: controller.signal });
      await vi.waitFor(() => expect(removedThread()).not.toBeNull());
      const rootDraft = panel.querySelector<HTMLTextAreaElement>('textarea[aria-label="Comment"]')!;
      enter(rootDraft, "Independent comment draft");
      clickButton(keptThread()!, "Reply");
      enter(keptThread()!.querySelector("textarea")!, "Waiting reply");
      clickButton(removedThread()!, "Edit");
      const edit = removedThread()!.querySelector("textarea")!;
      expect(edit.value).toBe("Original comment");
      if (change !== "untouched edit") enter(edit, "Unsent edit");

      comments = [kept];
      if (change === "refused edit") clickButton(removedThread()!, "Save");
      else returnToTab();
      await vi.waitFor(() => {
        expect(removedThread()).toBeNull();
        if (change !== "untouched edit") expect(recovered()?.value).toBe("Unsent edit");
      });
      if (change === "untouched edit") expect(recovered()).toBeNull();
      else {
        expect(recovered()!.readOnly).toBe(true);
        expect(recovered()!.parentElement?.querySelector("[data-primary]")).toBeNull();
      }
      expect(rootDraft.value).toBe("Independent comment draft");
      expect(keptThread()!.querySelector("textarea")?.value).toBe("Waiting reply");
      expect(fetch.mock.calls.map(([, init]) => init?.method)).toEqual(
        change === "refused edit" ? ["GET", "PATCH", "GET"] : ["GET", "GET"],
      );

      comments = [removed, kept];
      returnToTab();
      await vi.waitFor(() => expect(removedThread()).not.toBeNull());
      expect(removedThread()!.querySelector("textarea")).toBeNull();
      clickButton(removedThread()!, "Edit");
      expect(removedThread()!.querySelector("textarea")?.value).toBe("Original comment");
      if (change !== "untouched edit") {
        clickButton(recovered()!.parentElement!, "Discard");
        expect(recovered()).toBeNull();
      }
    } finally {
      controller.abort();
    }
  },
);

it.each(["comments off", "target removed while off", "target refused"] as const)(
  "keeps guest drafts and the admitted earlier page after %s", async outcome => {
    const panel = document.createElement("aside");
    const controller = new AbortController();
    onTestFinished(() => controller.abort());
    const latest = plainComment("latest", "Latest comment", 4);
    const removed = plainComment("removed", "Withdrawn comment", 3);
    const reply = plainComment("reply", "Reply target", 2);
    const kept = plainComment("kept", "Earlier comment", 1);
    let open = true;
    let changed = false;
    let replyRemoved = false;
    const fetch = vi.fn<typeof globalThis.fetch>(async (url, init) => {
      if (init?.method === "PATCH") return Response.json({ error: "discussion_not_found" }, { status: 404 });
      if (!open) return Response.json({ error: "public_share_comments_disabled" }, { status: 403 });
      const before = new URL(String(url)).searchParams.has("beforeSeq");
      return Response.json({ ...openReview, nextBeforeSeq: before ? null : 4,
        comments: before ? [kept, ...(replyRemoved ? [] : [reply]), ...(changed ? [] : [removed])] : [latest] });
    });
    const layer = mountPublicShareReviewPanel(panel, { client: createPanelClient(fetch), review: openReview,
      encrypted: false, storage: null, signal: controller.signal });
    await vi.waitFor(() => expect(panel.textContent).toContain("Latest comment"));
    clickButton(panel, "Load earlier comments");
    await vi.waitFor(() => expect(panel.textContent).toContain("Earlier comment"));
    layer.pick!({ frameId: "frame", nodeId: "node", x: 0.4, y: 0.7 }, "Selection");
    typeIn(panel, 'textarea[aria-label="Comment"]', "Root draft");
    clickButton(threadFor(panel, "Reply target"), "Reply");
    typeIn(panel, replyEditor, "Reply draft");
    clickButton(threadFor(panel, "Withdrawn comment"), "Edit");
    typeIn(panel, '[data-comment-draft="edit"]', "Edit draft");
    const returnToTab = () => document.dispatchEvent(new Event("visibilitychange"));

    if (outcome !== "target refused") {
      // Recover a draft, then turn comments off while a separate edit and reply remain open.
      changed = true;
      returnToTab();
      await vi.waitFor(() => expect(panel.querySelector<HTMLTextAreaElement>('[data-comment-draft="withdrawn-edit"]')?.value).toBe("Edit draft"));
      clickButton(threadFor(panel, "Earlier comment"), "Edit");
      typeIn(panel, '[data-comment-draft="edit"]', "Another edit draft");
      open = false;
      returnToTab();
      await vi.waitFor(() => expect(panel.textContent).toContain("The owner turned off new comments"));
      expect(panel.querySelector("[data-comments-composer]")).toBeNull();
      expect(panel.querySelector("[data-comment-thread]")).toBeNull();
      const recovered = panel.querySelector('[data-comment-draft="withdrawn-edit"]');
      expect(Boolean(recovered?.closest("[hidden]"))).toBe(true);
      replyRemoved = outcome === "target removed while off";
      open = true;
      returnToTab();
    } else {
      changed = true;
      clickButton(panel.querySelector<HTMLElement>('[data-comment-thread="removed"]')!, "Save");
    }

    await vi.waitFor(() => {
      expect(Boolean(panel.querySelector('[data-comment-thread="kept"]'))).toBe(true);
      expect(Boolean(panel.querySelector('[data-comment-thread="removed"]'))).toBe(false);
      const replyDraft = replyRemoved ? '[data-comment-draft="withdrawn-reply"]' : replyEditor;
      expect(panel.querySelector<HTMLTextAreaElement>(replyDraft)?.value).toBe("Reply draft");
      expect(panel.querySelector<HTMLTextAreaElement>('[data-comment-draft="withdrawn-edit"]')?.value).toBe("Edit draft");
    });
    expect(Boolean(panel.querySelector('[data-comment-draft="withdrawn-edit"]')?.closest("[hidden]"))).toBe(false);
    expect(panel.querySelector<HTMLTextAreaElement>('textarea[aria-label="Comment"]')?.value).toBe("Root draft");
    expect(panel.querySelector("[data-comments-context]")?.textContent).toContain("Selection");
    expect(panel.textContent).not.toContain("Withdrawn comment");
    if (outcome !== "target refused") {
      expect(panel.querySelector<HTMLTextAreaElement>('[data-comment-draft="edit"]')?.value).toBe("Another edit draft");
    }
  },
);

it("keeps a withdrawn reply draft without offering another send to its parent", async () => {
  const panel = document.createElement("aside");
  const controller = new AbortController();
  const first = { ...plainComment("first", "First topic", 1), mine: false };
  const second = plainComment("second", "Second topic", 2);
  const page = (comments: readonly (typeof first)[]) => Response.json({ ...openReview, nextBeforeSeq: null, comments });
  const fetch = vi.fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(page([first, second]))
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(Response.json({ error: "discussion_invalid_reply_target" }, { status: 400 }))
    .mockResolvedValueOnce(page([second]));
  const enter = (area: HTMLTextAreaElement, value: string) => {
    area.value = value;
    area.dispatchEvent(new Event("input", { bubbles: true }));
  };
  const replyTo = (topic: string) => threadFor(panel, topic);
  const submitReply = () => replyTo("First topic").querySelector<HTMLButtonElement>("[data-primary]")!.click();
  try {
    mountPublicShareReviewPanel(panel, { client: createPanelClient(fetch), review: openReview,
      encrypted: false, storage: null, signal: controller.signal });
    await vi.waitFor(() => expect(panel.querySelectorAll("[data-comment-thread]")).toHaveLength(2));
    panel.querySelector<HTMLInputElement>('input[autocomplete="name"]')!.value = "Guest";
    const rootDraft = panel.querySelector<HTMLTextAreaElement>('textarea[aria-label="Comment"]')!;
    enter(rootDraft, "Unsent comment");
    clickButton(replyTo("Second topic"), "Reply");
    enter(replyTo("Second topic").querySelector("textarea")!, "Other reply");
    clickButton(replyTo("First topic"), "Reply");
    enter(replyTo("First topic").querySelector("textarea")!, "Reply to keep");

    submitReply();
    await vi.waitFor(() => expect(panel.querySelector("[data-comments-status]")?.textContent).toContain("Try again"));
    expect(replyTo("First topic").querySelector("textarea")?.value).toBe("Reply to keep");
    submitReply();

    await vi.waitFor(() => expect(panel.textContent).toContain("That comment is no longer available."));
    expect(panel.querySelector('[data-comment-thread="first"]')).toBeNull();
    const recovered = panel.querySelector<HTMLTextAreaElement>('[data-comment-draft="withdrawn-reply"]')!;
    expect(recovered.value).toBe("Reply to keep");
    expect(recovered.readOnly).toBe(true);
    // On a phone only the kept text stands under the list until it is closed, so the comments stay readable.
    const phoneRules = [...renderPublicShareViewerLandingHtml({ entryUrl: "/viewer.js", delivery: "stored" })
      .matchAll(/@media \(max-width:639px\) \{\n([\s\S]*?)\n\}/g)].map(match => match[1]).join("\n");
    const phone = document.createElement("style");
    phone.textContent = phoneRules;
    panel.setAttribute("data-public-share-comments", "");
    document.body.append(phone, panel);
    onTestFinished(() => { phone.remove(); panel.remove(); });
    const shown = (node: Element | null): boolean => node === null || (getComputedStyle(node).display !== "none" && shown(node.parentElement));
    expect(shown(recovered)).toBe(true);
    expect(shown(rootDraft)).toBe(false);
    clickButton(recovered.parentElement!, "Discard");
    expect(shown(rootDraft)).toBe(true);
    expect(rootDraft.value).toBe("Unsent comment");
    clickButton(replyTo("Second topic"), "Reply");
    expect(replyTo("Second topic").querySelector("textarea")?.value).toBe("Other reply");
    expect(fetch.mock.calls.map(([, options]) => options?.method)).toEqual(["GET", "POST", "POST", "GET"]);
    const replies = fetch.mock.calls.filter(([, options]) => options?.method === "POST");
    expect(replies[1]?.[1]?.body).toBe(replies[0]?.[1]?.body);
  } finally {
    controller.abort();
  }
});

it.each(["pin", "reply", "identical root text"] as const)("preserves the next %s draft when a guest post finishes", async kind => {
  const submitted = createDeferred<Response>();
  const first = { ...plainComment("first", "First topic", 1), author: "guest" };
  const second = { ...plainComment("second", "Second topic", 2), author: "guest" };
  const posted = { ...plainComment("posted", "Sent draft", 3), author: "guest",
    ...(kind === "reply" ? { replyTo: first.id } : {}) };
  const page = (comments: readonly unknown[]) => Response.json({ ...openReview, nextBeforeSeq: null, comments });
  const fetch = vi.fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(page([first, second]))
    .mockReturnValueOnce(submitted.promise)
    .mockResolvedValueOnce(page([first, second, posted]));
  const panel = document.createElement("aside");
  const controller = new AbortController();
  const field = () => panel.querySelector<HTMLTextAreaElement>(`textarea[aria-label="${kind === "reply" ? "Reply" : "Comment"}"]`)!;
  const enter = (value: string) => {
    const area = field();
    area.value = value;
    area.dispatchEvent(new Event("input", { bubbles: true }));
  };
  try {
    const layer = mountPublicShareReviewPanel(panel, { client: createPanelClient(fetch), review: openReview,
      encrypted: false, storage: null, signal: controller.signal });
    await vi.waitFor(() => expect(panel.querySelectorAll("[data-comment-thread]")).toHaveLength(2));
    panel.querySelector<HTMLInputElement>('input[autocomplete="name"]')!.value = "Guest";
    if (kind !== "reply") {
      if (kind === "pin") layer.pick?.({ frameId: "frame", nodeId: "first", x: 0.25, y: 0.5 }, "First layer");
      enter("Sent draft");
      panel.querySelector("form")!.dispatchEvent(new Event("submit", { cancelable: true }));
    } else {
      const firstThread = threadFor(panel, "First topic");
      clickButton(firstThread, "Reply");
      enter("Sent draft");
      threadFor(panel, "First topic").querySelector<HTMLButtonElement>("[data-primary]")!.click();
    }
    await vi.waitFor(() => expect(fetch.mock.calls.map(([, options]) => options?.method)).toEqual(["GET", "POST"]));
    if (kind === "pin") layer.pick?.({ frameId: "frame", nodeId: "second", x: 0.5, y: 0.5 }, "Second layer");
    else if (kind === "reply") clickButton(threadFor(panel, "Second topic"), "Reply");
    if (kind === "identical root text") enter("");
    const nextDraft = kind === "identical root text" ? "Sent draft" : "Next draft";
    enter(nextDraft);

    const { author: _author, ...result } = posted;
    submitted.resolve(Response.json({ comment: result }));
    await vi.waitFor(() => expect(panel.textContent).toContain("Sent draft"));
    expect(field()?.value).toBe(nextDraft);
    if (kind === "pin") expect(panel.querySelector("[data-comments-context]")?.textContent).toContain("Second layer");
    else if (kind === "reply") expect(field().closest("[data-comment-thread]")?.getAttribute("data-comment-thread")).toBe("second");
  } finally {
    controller.abort();
  }
});

it.each(["posted", "edited before comments closed", "refused"] as const)(
  "restores only unsent pinned Design drafts when a pending post is %s", async outcome => {
    const panel = document.body.appendChild(document.createElement("aside"));
    const controller = new AbortController();
    onTestFinished(() => { controller.abort(); panel.remove(); });
    const post = createDeferred<Response>();
    const earlier = createDeferred<Response>();
    const latest = plainComment("latest", "Latest comment", 4);
    const pin = { frameId: "frame", nodeId: "headline", x: 0.25, y: 0.5 };
    const disabled = () => Response.json({ error: "public_share_comments_disabled" }, { status: 403 });
    const stored = [latest];
    let open = true;
    const fetch = vi.fn<typeof globalThis.fetch>(async (url, init) => {
      if (init?.method === "POST") {
        if (outcome !== "refused") {
          const { content } = JSON.parse(String(init.body));
          stored.push({ ...plainComment("posted", "", 5), content });
        }
        return post.promise;
      }
      if (new URL(String(url)).searchParams.has("beforeSeq")) return earlier.promise;
      if (!open) return disabled();
      return Response.json({ ...openReview, nextBeforeSeq: 4, comments: stored });
    });
    const layer = mountPublicShareReviewPanel(panel, { client: createPanelClient(fetch), review: openReview,
      encrypted: false, storage: null, signal: controller.signal });
    await vi.waitFor(() => expect(panel.textContent).toContain("Latest comment"));
    layer.pick!(pin, "Headline");
    typeIn(panel, 'input[autocomplete="name"]', "Guest");
    typeIn(panel, 'textarea[aria-label="Comment"]', "Move the headline");
    const field = panel.querySelector<HTMLTextAreaElement>('textarea[aria-label="Comment"]')!;
    clickButton(panel, "Post");
    await vi.waitFor(() => expect(fetch.mock.calls.some(([, init]) => init?.method === "POST")).toBe(true));
    if (outcome === "edited before comments closed") typeIn(panel, 'textarea[aria-label="Comment"]', "Keep this next note");
    clickButton(panel, "Load earlier comments");
    open = false;
    earlier.resolve(disabled());
    await vi.waitFor(() => expect(panel.querySelector("[data-comments-composer]")).toBeNull());
    const callsBeforeSettlement = fetch.mock.calls.length;
    post.resolve(outcome === "refused" ? disabled() : Response.json({ comment: stored[1] }));
    await vi.waitFor(() => expect(fetch.mock.calls.length).toBeGreaterThan(callsBeforeSettlement));

    open = true;
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.waitFor(() => expect(panel.querySelector("[data-comments-composer]")).not.toBeNull());
    expect(field.value).toBe(outcome === "posted" ? "" : outcome === "refused" ? "Move the headline" : "Keep this next note");
    expect(panel.querySelector<HTMLElement>("[data-comments-context]")?.hidden).toBe(outcome === "posted");
    expect(panel.querySelectorAll('[data-comment-thread="posted"]')).toHaveLength(outcome === "refused" ? 0 : 1);
  },
);

it.each(["pending confirmation", "lost response", "different paragraph"] as const)(
  "keeps the identity of the selected quote on %s", async journey => {
    const panel = document.createElement("aside");
    const controller = new AbortController();
    onTestFinished(() => controller.abort());
    const first = createDeferred<Response>();
    const quote = (prefix: string, start: number) => encodeMarkdownTextQuoteAnchor(
      { kind: "text_quote", exact: "Welcome", prefix }, { start, end: start + 7, totalLength: 80 },
    );
    type Post = { localId: string; content: ReturnType<typeof plainComment>["content"] };
    const posts: Post[] = [];
    const stored = new Map<string, ReturnType<typeof plainComment>>();
    const fetch = vi.fn<typeof globalThis.fetch>(async (_, init) => {
      if (init?.method !== "POST") return Response.json({ ...openReview, nextBeforeSeq: null, comments: [...stored.values()] });
      const body: Post = JSON.parse(String(init.body));
      posts.push(body);
      const comment = stored.get(body.localId) ?? { ...plainComment(`posted-${stored.size}`, "", stored.size + 1), content: body.content };
      stored.set(body.localId, comment);
      if (posts.length === 1) return first.promise;
      return Response.json({ comment });
    });
    const layer = mountPublicShareReviewPanel(panel, { client: createPanelClient(fetch), review: openReview,
      encrypted: false, storage: null, signal: controller.signal });
    await vi.waitFor(() => expect(panel.textContent).toContain("No comments yet"));
    const form = panel.querySelector("form")!;
    const composer = form.querySelector("textarea")!;
    const send = () => form.dispatchEvent(new Event("submit", { cancelable: true }));
    const enter = () => typeIn(form, "textarea", "Check this greeting");
    typeIn(form, 'input[autocomplete="name"]', "Guest");
    layer.pick!(quote("First paragraph: ", 17), "Welcome");
    enter();
    send();
    await vi.waitFor(() => expect(posts).toHaveLength(1));

    if (journey === "pending confirmation") {
      layer.pick!(quote("First paragraph: ", 17), "Welcome");
      first.resolve(Response.json({ comment: [...stored.values()][0] }));
    } else {
      first.reject(new TypeError("Response lost after Home saved the comment"));
      await vi.waitFor(() => expect(panel.textContent).toContain("Happier could not be reached"));
      layer.pick!(journey === "lost response" ? quote("First paragraph: ", 17) : quote("Second paragraph: ", 50), "Welcome");
      send();
    }

    await vi.waitFor(() => expect(composer.value).toBe(""));
    expect(stored.size).toBe(journey === "different paragraph" ? 2 : 1);
    if (journey === "lost response") expect(posts[1]).toEqual(posts[0]);
    if (journey === "different paragraph") expect(posts[1]?.localId).not.toBe(posts[0]?.localId);
    if (journey === "different paragraph") return;

    layer.pick!(quote("First paragraph: ", 17), "Welcome");
    enter();
    send();
    await vi.waitFor(() => expect(composer.value).toBe(""));
    expect(stored.size).toBe(2);
    expect(posts.at(-1)?.localId).not.toBe(posts[0]?.localId);
  },
);

it("keeps the next edit when an earlier one finishes, and says the panel is open after choosing a pin", async () => {
  const saved = createDeferred<Response>();
  const pin = { frameId: "frame", nodeId: "first", x: 0.25, y: 0.5 };
  const first = plainComment("first", "First topic", 1);
  const second = plainComment("second", "Second topic", 2);
  const fetch = vi.fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(Response.json({ ...openReview, nextBeforeSeq: null, comments: [first, second] }))
    .mockReturnValueOnce(saved.promise);
  const panel = document.createElement("aside");
  const controller = new AbortController();
  const area = () => panel.querySelector<HTMLTextAreaElement>('textarea[aria-label="Edit comment"]')!;
  const enter = (value: string) => { const field = area(); field.value = value; field.dispatchEvent(new Event("input", { bubbles: true })); };
  try {
    const layer = mountPublicShareReviewPanel(panel, { client: createPanelClient(fetch), review: openReview,
      encrypted: false, storage: null, signal: controller.signal });
    await vi.waitFor(() => expect(panel.querySelectorAll("[data-comment-thread]")).toHaveLength(2));
    clickButton(threadFor(panel, "First topic"), "Edit");
    enter("First, saved");
    clickButton(area().closest<HTMLElement>("[data-comment-thread]")!, "Save");
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    clickButton(threadFor(panel, "Second topic"), "Edit");
    enter("Second, still being written");
    saved.resolve(Response.json({ success: true }));
    await vi.waitFor(() => expect(panel.textContent).toContain("First, saved"));
    expect(area()?.value).toBe("Second, still being written");

    const toggle = panel.querySelector<HTMLButtonElement>("[data-comments-toggle]")!;
    toggle.click();
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    layer.pick?.(pin, "First layer");
    expect(panel.hasAttribute("data-collapsed")).toBe(false);
    expect([toggle.getAttribute("aria-expanded"), toggle.textContent]).toEqual(["true", "Hide"]);
  } finally {
    controller.abort();
  }
});

it.each([
  "recovered", "unreachable", "withdrawn", "comments off", "withdrawn with failed read", "comments off with failed read",
] as const)(
  "reconciles an unavailable reaction target when the correcting read is %s", async outcome => {
    const panel = document.createElement("aside");
    const controller = new AbortController();
    const source = plainComment("a", "Reply source", 1);
    const removed = plainComment("b", "Removed reaction target", 2);
    const page = (...comments: ReturnType<typeof plainComment>[]) => Response.json({
      ...openReview, guestActorId: "guest-actor", nextBeforeSeq: null, comments,
    });
    const correction = () => {
      switch (outcome) {
        case "recovered": return page(source);
        case "unreachable":
        case "withdrawn with failed read":
        case "comments off with failed read": return new Response(null, { status: 503 });
        case "withdrawn": return Response.json({ error: "public_share_unavailable" }, { status: 404 });
        case "comments off": return Response.json({ error: "public_share_comments_disabled" }, { status: 403 });
      }
    };
    const writeRefusal = outcome === "withdrawn with failed read"
      ? Response.json({ error: "public_share_unavailable" }, { status: 404 })
      : outcome === "comments off with failed read"
        ? Response.json({ error: "public_share_comments_disabled" }, { status: 403 })
        : Response.json({ error: "discussion_not_found" }, { status: 404 });
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(page(removed, source))
      .mockResolvedValueOnce(writeRefusal)
      .mockResolvedValueOnce(correction())
      .mockResolvedValueOnce(page(source));
    const field = () => panel.querySelector<HTMLTextAreaElement>('textarea[aria-label="Reply"]');
    const status = () => panel.querySelector("[data-comments-status]")?.textContent;
    try {
      mountPublicShareReviewPanel(panel, { client: createPanelClient(fetch), review: openReview,
        encrypted: false, storage: null, signal: controller.signal });
      await vi.waitFor(() => expect(panel.textContent).toContain("Removed reaction target"));
      clickButton(threadFor(panel, "Reply source"), "Reply");
      field()!.value = "Keep my reply";
      field()!.dispatchEvent(new Event("input", { bubbles: true }));
      panel.querySelector<HTMLButtonElement>('[data-comment-react="b"]')!.click();
      panel.querySelector<HTMLButtonElement>("[data-reaction-add]")!.click();

      await vi.waitFor(() => expect(status()).toBeTruthy());
      expect(fetch.mock.calls.map(([, init]) => init?.method)).toEqual(["GET", "PUT", "GET"]);
      if (outcome === "withdrawn" || outcome === "withdrawn with failed read" || outcome === "comments off") {
        expect(status()).toBe(outcome === "comments off" ? "The owner turned off new comments on this link." : "This link is no longer available.");
        expect(field()).toBeNull();
        expect(panel.querySelector("[data-comments-composer]")).toBeNull();
        expect(panel.textContent).not.toContain("Reply source");
        expect(panel.textContent).not.toContain("Removed reaction target");
        return;
      }
      expect(field()?.value).toBe("Keep my reply");
      expect(status()).not.toContain("This link is no longer available.");
      if (outcome === "recovered") {
        expect(status()).toBe("That comment is no longer available.");
        document.dispatchEvent(new Event("visibilitychange"));
      } else {
        if (outcome === "comments off with failed read") {
          expect(panel.querySelector("[data-comments-composer]")).toBeNull();
          expect(panel.querySelector("[data-comment-react]")).toBeNull();
        }
        expect(status()?.match(/try again/gi)).toHaveLength(1);
        clickButton(panel, "Try again");
      }
      await vi.waitFor(() => expect(status()).toBe(""));
      expect(panel.textContent).not.toContain("Removed reaction target");
      expect(field()?.value).toBe("Keep my reply");
    } finally {
      controller.abort();
    }
  },
);

it.each(["React", "Delete"] as const)("keeps drafts copyable when %s reports a missing comment", async action => {
  const panel = document.createElement("aside");
  const controller = new AbortController();
  onTestFinished(() => controller.abort());
  const target = plainComment("gone", "Withdrawn comment", 1);
  const survivor = plainComment("other", "Other comment", 2);
  const fetch = vi.fn<typeof globalThis.fetch>(async (_url, init) => {
    if (init?.method !== "GET") return Response.json({ error: "discussion_not_found" }, { status: 404 });
    if (fetch.mock.calls.length === 1) return Response.json({
      ...openReview, guestActorId: "visitor", nextBeforeSeq: null, comments: [target, survivor],
    });
    return action === "React"
      ? new Response(null, { status: 503 })
      : Response.json({ ...openReview, nextBeforeSeq: 2, comments: [survivor] });
  });
  const row = () => panel.querySelector<HTMLElement>('[data-comment-thread="gone"]');
  mountPublicShareReviewPanel(panel, { client: createPanelClient(fetch), review: openReview,
    encrypted: false, storage: null, signal: controller.signal });
  await vi.waitFor(() => expect(row()).not.toBeNull());
  clickButton(row()!, "Edit");
  typeIn(row()!, 'textarea[aria-label="Edit comment"]', "Keep this edit");
  clickButton(threadFor(panel, "Other comment"), "Edit");
  clickButton(row()!, "Reply");
  typeIn(row()!, replyEditor, "Keep this reply");

  if (action === "React") {
    row()!.querySelector<HTMLButtonElement>("[data-comment-react]")!.click();
    row()!.querySelector<HTMLButtonElement>("[data-reaction-add]")!.click();
  } else {
    clickButton(row()!, "Delete");
    row()!.querySelector<HTMLButtonElement>("[data-danger]")!.click();
  }

  await vi.waitFor(() => {
    if (action === "React") {
      expect(panel.querySelector("[data-comments-status]")?.textContent).toContain("Try again");
    } else {
      expect(panel.querySelector<HTMLButtonElement>("[data-comments-more]")?.disabled).toBe(false);
    }
  });
  const recovered = [...panel.querySelectorAll<HTMLTextAreaElement>('textarea[data-comment-draft^="withdrawn-"]')];
  expect(recovered.map(area => [area.value, area.readOnly])).toEqual([["Keep this edit", true], ["Keep this reply", true]]);
  expect(row()).toBeNull();
  expect(panel.querySelector<HTMLTextAreaElement>('[data-comment-thread="other"] textarea')?.value).toBe("Other comment");
  expect(fetch.mock.calls.map(([, options]) => options?.method)).toEqual(["GET", action === "React" ? "PUT" : "DELETE", "GET"]);
});

it("uses the same unavailable copy when a real next-action client receives public_share_unavailable", async () => {
  const fetch = vi.fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(Response.json({ ...openReview, nextBeforeSeq: null, comments: [] }))
    .mockResolvedValueOnce(Response.json({ error: "public_share_unavailable" }, { status: 404 }))
    .mockResolvedValueOnce(Response.json({ error: "public_share_unavailable" }, { status: 404 }));
  const panel = document.createElement("aside");
  const controller = new AbortController();
  try {
    mountPublicShareReviewPanel(panel, { client: createPanelClient(fetch), review: openReview, encrypted: false, storage: null, signal: controller.signal });
    await vi.waitFor(() => expect(panel.querySelector("[data-comments-composer]")).not.toBeNull());

    const text = panel.querySelector<HTMLTextAreaElement>('textarea[aria-label="Comment"]')!;
    const name = panel.querySelector<HTMLInputElement>('input[autocomplete="name"]')!;
    text.value = "Will this survive?";
    name.value = "Guest";
    text.dispatchEvent(new Event("input", { bubbles: true }));
    name.dispatchEvent(new Event("input", { bubbles: true }));
    panel.querySelector<HTMLFormElement>("[data-comments-composer]")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));

    await vi.waitFor(() => expect(panel.querySelector("[data-comments-status]")?.textContent).toBe("This link is no longer available."));
    expect(panel.querySelector("[data-comments-composer]")).toBeNull();
    expect(fetch.mock.calls.map(([, init]) => init?.method)).toEqual(["GET", "POST", "GET"]);
  } finally {
    controller.abort();
  }
});

it.each(["retry the root", "add a trailing space to the root", "change and restore a reply", "change the email and restore it", "cancel and reopen the reply"] as const)("keeps each guest post identity when they %s", async journey => {
  const panel = document.createElement("aside");
  const controller = new AbortController();
  const existing = { ...plainComment("existing", "Earlier comment", 1), author: "guest" };
  const review = { ...openReview, email: { mode: "plain" as const } };
  type Post = { localId: string; content: typeof existing.content; replyTo?: string };
  const posts: Post[] = [];
  const saved = new Map<string, typeof existing & { replyTo?: string }>();
  const finalRead = createDeferred<Response>();
  const page = () => Response.json({ ...review, nextBeforeSeq: null, comments: [existing, ...saved.values()] });
  const fetch = vi.fn<typeof globalThis.fetch>(async (_url, init) => {
    if (init?.method !== "POST") return posts.length === 3 ? finalRead.promise : page();
    const body: Post = JSON.parse(String(init.body));
    posts.push(body);
    let row = saved.get(body.localId);
    if (!row) {
      row = { id: `saved-${saved.size + 1}`, content: body.content, ...(body.replyTo ? { replyTo: body.replyTo } : {}),
        author: "guest", mine: true, createdAt: saved.size + 2 };
      saved.set(body.localId, row);
    }
    if (posts.length === 1) throw new TypeError("Response lost after Home saved the comment");
    const { author: _author, ...comment } = row;
    return Response.json({ comment });
  });
  try {
    mountPublicShareReviewPanel(panel, { client: createPanelClient(fetch, review), review, encrypted: false, storage: null, signal: controller.signal });
    await vi.waitFor(() => expect(panel.textContent).toContain("Earlier comment"));
    const change = (field: HTMLTextAreaElement | HTMLInputElement, value: string) => {
      field.value = value;
      field.dispatchEvent(new Event("input", { bubbles: true }));
    };
    const name = panel.querySelector<HTMLInputElement>('input[autocomplete="name"]')!;
    change(name, "Guest");
    const root = panel.querySelector<HTMLTextAreaElement>('textarea[aria-label="Comment"]')!;
    const submitRoot = () => panel.querySelector("form")!.dispatchEvent(new Event("submit", { cancelable: true }));
    const earlier = () => threadFor(panel, "Earlier comment");
    const openReply = () => {
      clickButton(earlier(), "Reply");
      change(earlier().querySelector<HTMLTextAreaElement>('textarea[aria-label="Reply"]')!, "Follow-up");
    };
    const submitReply = () => earlier().querySelector<HTMLButtonElement>("[data-primary]")!.click();
    const lostResponse = () => vi.waitFor(() => expect(panel.querySelector("[data-comments-status]")?.textContent).toContain("Try again"));
    if (journey !== "cancel and reopen the reply" && journey !== "change and restore a reply") {
      const email = panel.querySelector<HTMLInputElement>('input[autocomplete="email"]')!;
      change(email, "guest@example.test");
      change(root, "New root");
      submitRoot();
      await lostResponse();
      openReply();
      submitReply();
      await vi.waitFor(() => expect(earlier().textContent).toContain("Follow-up"));
      expect(root.value).toBe("New root");
      await vi.waitFor(() => expect(panel.querySelectorAll('[data-comment-thread="saved-1"]')).toHaveLength(1));
      if (journey === "add a trailing space to the root") change(root, "New root ");
      if (journey === "change the email and restore it") {
        change(email, "other@example.test");
        change(email, "guest@example.test");
      }
      submitRoot();
      await vi.waitFor(() => expect(root.value).toBe(""));
      expect(saved.size).toBe(2);
      expect(posts[2]).toEqual(posts[0]);
      expect(panel.querySelectorAll('[data-comment-thread="saved-1"]')).toHaveLength(1);
      finalRead.resolve(page());
    } else {
      openReply();
      submitReply();
      await lostResponse();
      if (journey === "cancel and reopen the reply") {
        clickButton(earlier(), "Cancel");
        openReply();
      } else {
        typeIn(earlier(), replyEditor, "Different follow-up");
        typeIn(earlier(), replyEditor, "Follow-up");
      }
      submitReply();
      await vi.waitFor(() => expect(earlier().querySelector('textarea[aria-label="Reply"]')).toBeNull());
      if (journey === "cancel and reopen the reply") {
        expect(saved.size).toBe(2);
        expect(posts[1]?.localId).not.toBe(posts[0]?.localId);
      } else {
        expect(saved.size).toBe(1);
        expect(posts[1]).toEqual(posts[0]);
      }
    }
  } finally {
    controller.abort();
    finalRead.resolve(page());
  }
});

it("keeps Reply, Edit, and Delete drafts cancellable after a real comments-disabled response without another write", async () => {
  let resolveEarlierPage!: (response: Response) => void;
  const earlierPage = new Promise<Response>(resolve => {
    resolveEarlierPage = resolve;
  });
  const fetch = vi.fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(Response.json({ ...openReview, nextBeforeSeq: 5, comments: [
      plainComment("reply-root", "Reply source", 1),
      plainComment("edit-root", "Edit source", 2),
      plainComment("delete-root", "Delete source", 3),
    ] }))
    .mockReturnValueOnce(earlierPage)
    .mockResolvedValueOnce(Response.json({ error: "public_share_comments_disabled" }, { status: 403 }))
    .mockResolvedValueOnce(Response.json({ ...openReview, commentMode: "view_only", nextBeforeSeq: null, comments: [
      plainComment("reply-root", "Reply source", 1),
      plainComment("edit-root", "Edit source", 2),
      plainComment("delete-root", "Delete source", 3),
    ] }))
    .mockResolvedValueOnce(Response.json({ ...openReview, nextBeforeSeq: null, comments: [
      plainComment("reopened", "Comments reopened", 1),
    ] }));
  const panel = document.createElement("aside");
  const controller = new AbortController();
  try {
    mountPublicShareReviewPanel(panel, { client: createPanelClient(fetch), review: openReview, encrypted: false, storage: null, signal: controller.signal });
    await vi.waitFor(() => expect(panel.querySelectorAll("[data-comment-thread]")).toHaveLength(3));

    const name = panel.querySelector<HTMLInputElement>('input[autocomplete="name"]')!;
    name.value = "Guest";
    name.dispatchEvent(new Event("input", { bubbles: true }));

    clickButton(threadFor(panel, "Reply source"), "Reply");
    const reply = panel.querySelector<HTMLTextAreaElement>('textarea[aria-label="Reply"]')!;
    reply.value = "Reply draft";
    reply.dispatchEvent(new Event("input", { bubbles: true }));

    clickButton(threadFor(panel, "Edit source"), "Edit");
    const edit = panel.querySelector<HTMLTextAreaElement>('textarea[aria-label="Edit comment"]')!;
    edit.value = "Edit draft";
    edit.dispatchEvent(new Event("input", { bubbles: true }));

    clickButton(threadFor(panel, "Delete source"), "Delete");
    clickButton(panel, "Load earlier comments");
    const replySubmit = [...threadFor(panel, "Reply source").querySelectorAll<HTMLButtonElement>("button")]
      .filter(button => button.textContent === "Reply").at(-1);
    expect(replySubmit).toBeDefined();
    replySubmit?.click();

    await vi.waitFor(() => expect(panel.querySelector("[data-comments-status]")?.textContent)
      .toBe("The owner turned off new comments on this link."));
    resolveEarlierPage(Response.json({ ...openReview, nextBeforeSeq: 2, comments: [
      plainComment("earlier", "Earlier admitted comment", 1),
    ] }));
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(panel.textContent).not.toContain("Earlier admitted comment");

    expect(panel.querySelector<HTMLTextAreaElement>('textarea[aria-label="Reply"]')?.value).toBe("Reply draft");
    expect(panel.querySelector<HTMLTextAreaElement>('textarea[aria-label="Edit comment"]')?.value).toBe("Edit draft");
    expect(threadFor(panel, "Delete source").textContent).toContain("Delete this comment?");
    expect([...panel.querySelectorAll<HTMLButtonElement>("button")].filter(button => button.textContent === "Cancel")).toHaveLength(3);
    const buttonLabels = [...panel.querySelectorAll<HTMLButtonElement>("button")].map(button => button.textContent);
    expect(buttonLabels).not.toContain("Reply");
    expect(buttonLabels).not.toContain("Save");
    expect(buttonLabels).not.toContain("Delete");

    for (let index = 0; index < 3; index += 1) clickButton(panel, "Cancel");
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.waitFor(() => {
      expect(panel.textContent).toContain("Comments reopened");
      expect(panel.querySelector("[data-comments-composer]")).not.toBeNull();
    });
    expect(fetch.mock.calls.map(([, init]) => init?.method)).toEqual(["GET", "GET", "POST", "GET", "GET"]);
  } finally {
    controller.abort();
  }
});

it.each(["read first", "post first"] as const)("keeps a confirmed post when the return-to-tab read settles %s", async order => {
  const panel = document.createElement("aside");
  const controller = new AbortController();
  const stale = createDeferred<Response>();
  const write = createDeferred<Response>();
  const existing = { ...plainComment("existing", "Earlier comment", 1), author: "guest" };
  const posted = plainComment("posted", "Comment just posted", 2);
  const answer = { ...plainComment("answer", "Owner answer", 3), author: "owner", mine: false, replyTo: posted.id };
  const page = (comments: readonly unknown[]) => Response.json({ ...openReview, nextBeforeSeq: null, comments });
  const fetch = vi.fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(page([existing]))
    .mockReturnValueOnce(stale.promise)
    .mockReturnValueOnce(write.promise)
    .mockResolvedValueOnce(page([existing, { ...posted, author: "guest" }, answer]));
  try {
    mountPublicShareReviewPanel(panel, { client: createPanelClient(fetch), review: openReview,
      encrypted: false, storage: null, signal: controller.signal });
    await vi.waitFor(() => expect(panel.textContent).toContain("Earlier comment"));
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    panel.querySelector<HTMLInputElement>('input[autocomplete="name"]')!.value = "Guest";
    panel.querySelector<HTMLTextAreaElement>('textarea[aria-label="Comment"]')!.value = "Comment just posted";
    panel.querySelector("form")!.dispatchEvent(new Event("submit", { cancelable: true }));
    await vi.waitFor(() => expect(fetch.mock.calls.at(-1)?.[1]?.method).toBe("POST"));

    if (order === "read first") {
      stale.resolve(page([existing]));
      await new Promise(resolve => setTimeout(resolve, 0));
      write.resolve(Response.json({ comment: posted }));
    } else {
      write.resolve(Response.json({ comment: posted }));
      await vi.waitFor(() => expect(panel.textContent).toContain("Comment just posted"));
      stale.resolve(page([existing]));
    }
    await vi.waitFor(() => {
      expect(panel.querySelectorAll('[data-comment-thread="posted"]')).toHaveLength(1);
      expect(threadFor(panel, "Comment just posted").textContent).toContain("Owner answer");
    });
  } finally {
    controller.abort();
  }
});

describe.each(["read first", "write first", "refresh during write", "no refresh"] as const)("guest review settling the %s", order => {
  it.each(["edit", "delete", "add reaction", "remove reaction"] as const)("keeps a confirmed %s over the older tab read", async change => {
    const panel = document.createElement("aside");
    const controller = new AbortController();
    const stale = createDeferred<Response>();
    const write = createDeferred<Response>();
    const fresh = createDeferred<Response>();
    const target = plainComment("target", "Original comment", 1);
    const updated = plainComment(target.id, "Edited comment", 1);
    const untouched = plainComment("untouched", "Unrelated comment", 2);
    const newer = plainComment("newer", "A later server change", 3);
    const reaction = { kind: "unicode", emoji: "🚀" } as const;
    const reactionTarget = { targetKind: "discussion_message", targetId: target.id, actorId: "visitor" } as const;
    const fact = { ...reactionTarget, author: "guest", mine: true, encryptedPayload: { t: "plain", v: reaction },
      equalityToken: deriveMessageReactionEqualityTokenV1(reactionTarget, reaction, null) };
    const withReaction = { ...target, reactions: [fact] };
    const before = change === "remove reaction" ? withReaction : target;
    const after = change === "edit" ? [updated] : change === "delete" ? []
      : change === "add reaction" ? [withReaction] : [target];
    const page = (comments: readonly unknown[]) => Response.json({
      ...openReview, nextBeforeSeq: null, guestActorId: "visitor", comments,
    });
    let reads = 0;
    const operations: string[] = [];
    const fetch = vi.fn<typeof globalThis.fetch>(async (_url, init) => {
      if (init?.method === "GET") {
        reads += 1;
        if (reads === 1) return page([untouched, before]);
        if (reads === 2 && (order === "read first" || order === "write first")) return stale.promise;
        return fresh.promise;
      }
      if (init?.method === "PUT") operations.push(JSON.parse(String(init.body)).operation);
      if (operations.length > 1) return Response.json({ facts: change === "add reaction" ? [] : [fact] });
      return write.promise;
    });
    const row = () => panel.querySelector<HTMLElement>('[data-comment-thread="target"]');
    const pill = () => row()?.querySelector<HTMLButtonElement>("[data-reaction-pill]");
    const chooseRocket = () => {
      row()!.querySelector<HTMLButtonElement>("[data-comment-react]")!.click();
      row()!.querySelector<HTMLButtonElement>('[data-reaction-add="🚀"]')!.click();
    };
    const assertWritten = () => {
      if (change === "edit") expect(row()?.textContent).toContain("Edited comment");
      else if (change === "delete") expect(row()).toBeNull();
      else if (change === "add reaction") expect(pill()?.getAttribute("aria-pressed")).toBe("true");
      else { expect(row()).not.toBeNull(); expect(pill()).toBeNull(); }
      expect(panel.textContent).toContain("Unrelated comment");
    };
    const returnToTab = () => document.dispatchEvent(new Event("visibilitychange"));
    try {
      mountPublicShareReviewPanel(panel, { client: createPanelClient(fetch), review: openReview,
        encrypted: false, storage: null, signal: controller.signal });
      await vi.waitFor(() => expect(row()?.textContent).toContain("Original comment"));
      if (order === "read first" || order === "write first") {
        returnToTab();
        await vi.waitFor(() => expect(reads).toBe(2));
      }

      if (change === "edit") {
        clickButton(row()!, "Edit");
        const area = row()!.querySelector<HTMLTextAreaElement>("textarea")!;
        area.value = "Edited comment";
        area.dispatchEvent(new Event("input", { bubbles: true }));
        clickButton(row()!, "Save");
      } else if (change === "delete") {
        clickButton(row()!, "Delete");
        row()!.querySelector<HTMLButtonElement>("[data-danger]")!.click();
        clickButton(row()!, "Cancel");
        const edit = [...row()!.querySelectorAll<HTMLButtonElement>("button")]
          .find(button => button.textContent === "Edit");
        edit?.click();
        expect.soft(row()!.querySelector("textarea")).toBeNull();
      } else if (change === "add reaction") chooseRocket();
      else pill()!.click();
      await vi.waitFor(() => expect(fetch.mock.calls.some(([, init]) => init?.method !== "GET")).toBe(true));

      if (order === "refresh during write") {
        returnToTab();
        returnToTab();
        expect(reads).toBe(1);
      }
      if (order === "read first") {
        stale.resolve(page([untouched, before]));
        await new Promise(resolve => setTimeout(resolve, 0));
      }
      write.resolve(Response.json(change.endsWith("reaction")
        ? { facts: change === "add reaction" ? [fact] : [] } : { success: true }));
      await vi.waitFor(assertWritten);
      if (order === "write first") {
        stale.resolve(page([untouched, before]));
        await new Promise(resolve => setTimeout(resolve, 0));
      }
      assertWritten();

      if (order === "no refresh") {
        expect(reads).toBe(1);
        return;
      }
      if (order !== "refresh during write") returnToTab();
      fresh.resolve(page([untouched, ...after, newer]));
      await vi.waitFor(() => expect(panel.textContent).toContain("A later server change"));
      if (order === "refresh during write") expect(reads).toBe(2);
      assertWritten();
      if (change === "add reaction" || change === "remove reaction") {
        if (change === "add reaction") pill()!.click();
        else chooseRocket();
        await vi.waitFor(() => expect(operations).toEqual(change === "add reaction" ? ["add", "remove"] : ["remove", "add"]));
      }
    } finally {
      controller.abort();
    }
  });
});

it.each(["no edit", "parked edit"] as const)(
  "holds the active deletion across two owned rows and recovers a %s", async scenario => {
    const panel = document.createElement("aside");
    const controller = new AbortController();
    const removal = createDeferred<Response>();
    const first = plainComment("first", "First owned comment", 1);
    const second = plainComment("second", "Second owned comment", 2);
    const fetch = vi.fn<typeof globalThis.fetch>(async (_url, init) => {
      if (init?.method === "DELETE") return removal.promise;
      return Response.json({ ...openReview, nextBeforeSeq: null, comments: [second, first] });
    });
    const row = (id: string) => panel.querySelector<HTMLElement>(`[data-comment-thread="${id}"]`);
    const confirmation = (id: string) => row(id)?.querySelector<HTMLButtonElement>("[data-danger]");
    const edit = '[data-comment-draft="edit"]';
    const withdrawn = () => panel.querySelector<HTMLTextAreaElement>('[data-comment-draft="withdrawn-edit"]');
    try {
      mountPublicShareReviewPanel(panel, { client: createPanelClient(fetch), review: openReview,
        encrypted: false, storage: null, signal: controller.signal });
      await vi.waitFor(() => expect(row(first.id)).not.toBeNull());
      if (scenario === "parked edit") {
        clickButton(row(first.id)!, "Edit");
        typeIn(row(first.id)!, edit, "Text from the first edit");
        clickButton(row(second.id)!, "Edit");
      }
      clickButton(row(first.id)!, "Delete");
      confirmation(first.id)!.click();
      await vi.waitFor(() => expect(fetch.mock.calls.filter(([, init]) => init?.method === "DELETE")).toHaveLength(1));

      if (scenario === "no edit") {
        clickButton(row(second.id)!, "Delete");
        expect.soft(confirmation(first.id)).toBeDefined();
        expect.soft(confirmation(second.id)).toBeNull();
        expect.soft([...row(first.id)!.querySelectorAll("button")].some(button => button.textContent === "Edit")).toBe(false);
      }
      removal.resolve(Response.json({ success: true }));
      await vi.waitFor(() => expect(row(first.id)).toBeNull());
      if (scenario === "parked edit") {
        expect(withdrawn()?.readOnly).toBe(true);
        expect(withdrawn()?.value).toBe("Text from the first edit");
        expect(withdrawn()?.parentElement?.textContent).toContain("Copy");
        clickButton(row(second.id)!, "Cancel");
      } else {
        expect(withdrawn()).toBeNull();
      }
      clickButton(row(second.id)!, "Delete");
      expect(confirmation(second.id)?.disabled).toBe(false);
      expect(fetch.mock.calls.filter(([, init]) => init?.method === "DELETE")).toHaveLength(1);
    } finally {
      controller.abort();
    }
  },
);

it("does not restore a deleted comment from a duplicate earlier-page read", async () => {
  const panel = document.createElement("aside");
  const controller = new AbortController();
  const stale = createDeferred<Response>();
  const newest = plainComment("newest", "Latest comment", 2);
  const old = plainComment("old", "Earlier comment", 1);
  const page = (comments: readonly unknown[], nextBeforeSeq: number | null) =>
    Response.json({ ...openReview, nextBeforeSeq, comments });
  const fetch = vi.fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(page([newest], 2))
    .mockResolvedValueOnce(page([old], null))
    .mockReturnValueOnce(stale.promise)
    .mockResolvedValueOnce(Response.json({ success: true }));
  const oldRow = () => panel.querySelector<HTMLElement>('[data-comment-thread="old"]');
  try {
    mountPublicShareReviewPanel(panel, { client: createPanelClient(fetch), review: openReview,
      encrypted: false, storage: null, signal: controller.signal });
    await vi.waitFor(() => expect(panel.textContent).toContain("Latest comment"));
    clickButton(panel, "Load earlier comments");
    clickButton(panel, "Load earlier comments");
    await vi.waitFor(() => expect(oldRow()).not.toBeNull());
    clickButton(oldRow()!, "Delete");
    oldRow()!.querySelector<HTMLButtonElement>("[data-danger]")!.click();
    await vi.waitFor(() => expect(oldRow()).toBeNull());
    stale.resolve(page([old], null));
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(oldRow()).toBeNull();
    expect(panel.textContent).toContain("Latest comment");
  } finally {
    controller.abort();
  }
});

it("keeps a confirmed edit when paging restarts the newest read under a changed audience", async () => {
  const panel = document.createElement("aside");
  const controller = new AbortController();
  const stale = createDeferred<Response>();
  const root = plainComment("target", "Original comment", 2);
  const narrowed = { ...openReview, commentVisibility: "own_and_replies" as const };
  const page = (comments: readonly unknown[], nextBeforeSeq: number | null, review: typeof openReview | typeof narrowed = openReview) =>
    Response.json({ ...review, nextBeforeSeq, comments });
  const fetch = vi.fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(page([root], 2))
    .mockResolvedValueOnce(page([], null, narrowed))
    .mockReturnValueOnce(stale.promise)
    .mockResolvedValueOnce(Response.json({ success: true }))
    .mockResolvedValueOnce(page([plainComment(root.id, "Edited comment", 2)], null, narrowed));
  try {
    mountPublicShareReviewPanel(panel, { client: createPanelClient(fetch), review: openReview,
      encrypted: false, storage: null, signal: controller.signal });
    await vi.waitFor(() => expect(panel.textContent).toContain("Original comment"));
    clickButton(panel, "Load earlier comments");
    await vi.waitFor(() => expect(fetch.mock.calls.map(([, request]) => request?.method)).toEqual(["GET", "GET", "GET"]));
    clickButton(panel, "Edit");
    const area = panel.querySelector<HTMLTextAreaElement>('textarea[aria-label="Edit comment"]')!;
    area.value = "Edited comment";
    area.dispatchEvent(new Event("input", { bubbles: true }));
    clickButton(panel, "Save");
    await vi.waitFor(() => expect(panel.textContent).toContain("Edited comment"));
    stale.resolve(page([root], null, narrowed));
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(panel.textContent).toContain("Edited comment");
    await vi.waitFor(() => expect(panel.querySelector("[data-comments-mode-short]")?.textContent).toBe("Yours + replies"));
  } finally {
    controller.abort();
  }
});

it("asks for a valid optional email before sending a guest comment", async () => {
  const panel = document.createElement("aside");
  const controller = new AbortController();
  onTestFinished(() => controller.abort());
  const review = { ...openReview, email: { mode: "plain" as const } };
  const posts: unknown[] = [];
  const fetch = vi.fn<typeof globalThis.fetch>(async (_, init) => {
    if (init?.method !== "POST") return Response.json({ ...review, nextBeforeSeq: null, comments: [] });
    posts.push(JSON.parse(String(init.body)).email);
    return Response.json({ comment: plainComment(`posted-${posts.length}`, "Ready", posts.length) });
  });
  mountPublicShareReviewPanel(panel, { client: createPanelClient(fetch, review), review,
    encrypted: false, storage: null, signal: controller.signal });
  await vi.waitFor(() => expect(panel.textContent).toContain("No comments yet"));
  const email = panel.querySelector<HTMLInputElement>('input[autocomplete="email"]')!;
  const form = panel.querySelector("form")!;
  typeIn(form, 'input[autocomplete="name"]', "Guest");
  typeIn(form, "textarea", "Ready");
  typeIn(form, 'input[autocomplete="email"]', "guest@localhost");
  form.requestSubmit();
  expect(email.validity.valid).toBe(false);
  expect(posts).toHaveLength(0);
  typeIn(form, 'input[autocomplete="email"]', "guest@example.test");
  form.requestSubmit();
  await vi.waitFor(() => expect(form.querySelector("textarea")?.value).toBe(""));
  expect(posts).toEqual([{ t: "plain", v: "guest@example.test" }]);
  typeIn(form, "textarea", "Ready");
  typeIn(form, 'input[autocomplete="email"]', "");
  form.requestSubmit();
  await vi.waitFor(() => expect(posts).toEqual([{ t: "plain", v: "guest@example.test" }, undefined]));
});

it("retries the first comments read without clearing the guest's draft", async () => {
  const panel = document.createElement("aside");
  const controller = new AbortController();
  const firstRead = createDeferred<Response>();
  const fetch = vi.fn<typeof globalThis.fetch>()
    .mockReturnValueOnce(firstRead.promise)
    .mockResolvedValueOnce(Response.json({
      ...openReview, nextBeforeSeq: null, comments: [plainComment("existing", "Recovered comment", 1)],
    }));
  try {
    mountPublicShareReviewPanel(panel, { client: createPanelClient(fetch), review: openReview,
      encrypted: false, storage: null, signal: controller.signal });
    const text = panel.querySelector<HTMLTextAreaElement>("[data-comments-composer] textarea")!;
    text.value = "My first draft";
    text.dispatchEvent(new Event("input", { bubbles: true }));
    const count = () => panel.querySelector("[data-comments-head] em")?.textContent;
    expect(count()).toBe("");
    firstRead.resolve(new Response(null, { status: 503 }));
    await vi.waitFor(() => expect(panel.querySelector("[data-comments-status]")?.textContent).toContain("Try again"));
    // Nothing was read, so the list neither claims to be empty nor counts; the failure stands in its place.
    expect(panel.textContent).not.toContain("No comments yet");
    expect(count()).toBe("");
    const failure = panel.querySelector("[data-comments-status]")!;
    expect(failure.nextElementSibling).toBe(panel.querySelector("[data-comments-list]"));

    clickButton(panel, "Try again");
    await vi.waitFor(() => expect(panel.textContent).toContain("Recovered comment"));
    expect(count()).toBe("1");
    expect(failure.isConnected).toBe(false);
    expect(panel.querySelector<HTMLTextAreaElement>("[data-comments-composer] textarea")?.value).toBe("My first draft");
  } finally {
    controller.abort();
  }
});

it("shows a failed post beside the composer while the comments are still unread", async () => {
  const panel = document.createElement("aside");
  const controller = new AbortController();
  onTestFinished(() => controller.abort());
  const fetch: typeof globalThis.fetch = async () => new Response(null, { status: 503 });
  mountPublicShareReviewPanel(panel, { client: createPanelClient(fetch), review: openReview,
    encrypted: false, storage: null, signal: controller.signal });
  const lines = () => [...panel.querySelectorAll<HTMLElement>("[data-comments-status]")]
    .filter(node => !node.hidden).map(node => node.textContent);
  await vi.waitFor(() => expect(lines()).toHaveLength(1));
  typeIn(panel, 'input[autocomplete="name"]', "Guest");
  typeIn(panel, 'textarea[aria-label="Comment"]', "Keep this draft");
  panel.querySelector("form")!.dispatchEvent(new Event("submit", { cancelable: true }));
  await vi.waitFor(() => expect(lines()).toHaveLength(2));
  expect(panel.lastElementChild?.textContent).toContain("Happier could not be reached.");
  expect(panel.querySelector<HTMLTextAreaElement>('textarea[aria-label="Comment"]')?.value).toBe("Keep this draft");
});

it("says in the list's place that the link ended instead of calling the list empty", async () => {
  const panel = document.createElement("aside");
  const controller = new AbortController();
  onTestFinished(() => controller.abort());
  const fetch: typeof globalThis.fetch = async () => Response.json({ error: "public_share_unavailable" }, { status: 404 });
  mountPublicShareReviewPanel(panel, { client: createPanelClient(fetch), review: openReview,
    encrypted: false, storage: null, signal: controller.signal });
  await vi.waitFor(() => expect(panel.querySelector("[data-comments-status]")?.textContent).toBe("This link is no longer available."));
  expect(panel.textContent).not.toContain("No comments yet");
  expect(panel.querySelector("[data-comments-head] em")?.textContent).toBe("");
  expect(panel.querySelector("[data-comments-status]")?.nextElementSibling).toBe(panel.querySelector("[data-comments-list]"));
});

it.each(["allowed", "refused"] as const)("lets a guest take a withdrawn reply along with clipboard access %s", async access => {
  const panel = document.body.appendChild(document.createElement("aside"));
  const controller = new AbortController();
  const writeText = vi.fn(async (_text: string) => { if (access === "refused") throw new Error("Clipboard refused"); });
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  onTestFinished(() => {
    controller.abort();
    panel.remove();
    Reflect.deleteProperty(navigator, "clipboard");
  });
  let comments = [plainComment("target", "Reply target", 1)];
  const fetch: typeof globalThis.fetch = async () => Response.json({ ...openReview, nextBeforeSeq: null, comments });
  mountPublicShareReviewPanel(panel, { client: createPanelClient(fetch), review: openReview,
    encrypted: false, storage: null, signal: controller.signal });
  await vi.waitFor(() => expect(panel.textContent).toContain("Reply target"));
  clickButton(threadFor(panel, "Reply target"), "Reply");
  typeIn(panel, replyEditor, "Take this along");
  comments = [];
  document.dispatchEvent(new Event("visibilitychange"));
  const kept = () => panel.querySelector<HTMLTextAreaElement>('[data-comment-draft="withdrawn-reply"]');
  await vi.waitFor(() => expect(kept()).not.toBeNull());
  const area = kept()!;
  const labels = () => [...area.parentElement!.querySelectorAll("button")].map(button => button.textContent);
  expect(labels()).toEqual(["Copy", "Discard"]);

  clickButton(area.parentElement!, "Copy");
  expect(writeText).toHaveBeenCalledWith("Take this along");
  if (access === "allowed") {
    await vi.waitFor(() => expect(labels()).toEqual(["Copied", "Discard"]));
  } else {
    // The text is selected, ready for the browser's own copy.
    await vi.waitFor(() => expect(document.activeElement).toBe(area));
    expect([area.selectionStart, area.selectionEnd]).toEqual([0, area.value.length]);
    expect(labels()).toEqual(["Copy", "Discard"]);
  }
  expect(kept()?.value).toBe("Take this along");
  clickButton(area.parentElement!, "Discard");
  expect(kept()).toBeNull();
});

it("keeps a failed reply notice across a successful reread until the same reply is retried", async () => {
  const panel = document.createElement("aside");
  const controller = new AbortController();
  onTestFinished(() => controller.abort());
  const parent = plainComment("parent", "Reply target", 1);
  const posted = { ...plainComment("posted", "Send this reply", 2), replyTo: parent.id };
  const sent: string[] = [];
  let reread = false;
  const fetch: typeof globalThis.fetch = async (_url, options) => {
    if (options?.method === "POST") {
      sent.push(String(options.body));
      return sent.length === 1 ? new Response(null, { status: 503 }) : Response.json({ comment: posted });
    }
    return Response.json({ ...openReview, nextBeforeSeq: null,
      comments: [parent, ...(sent.length > 1 ? [posted] : reread ? [plainComment("new", "Newly read comment", 3)] : [])],
    });
  };
  mountPublicShareReviewPanel(panel, { client: createPanelClient(fetch), review: openReview,
    encrypted: false, storage: null, signal: controller.signal });
  await vi.waitFor(() => expect(panel.textContent).toContain("Reply target"));
  typeIn(panel, 'input[autocomplete="name"]', "Guest");
  clickButton(threadFor(panel, "Reply target"), "Reply");
  typeIn(panel, replyEditor, "Send this reply");
  panel.querySelector<HTMLButtonElement>(sendReply)!.click();
  const status = panel.querySelector<HTMLElement>("[data-comments-status]")!;
  await vi.waitFor(() => expect(status.hidden).toBe(false));

  reread = true;
  document.dispatchEvent(new Event("visibilitychange"));
  await vi.waitFor(() => expect(panel.textContent).toContain("Newly read comment"));
  expect(status.hidden).toBe(false);
  expect(panel.querySelector<HTMLTextAreaElement>(replyEditor)?.value).toBe("Send this reply");
  panel.querySelector<HTMLButtonElement>(sendReply)!.click();
  await vi.waitFor(() => expect(panel.querySelector("[data-comment-reply]")?.textContent).toContain("Send this reply"));
  expect(sent).toEqual([sent[0], sent[0]]);
  expect(status.hidden).toBe(true);
});

it.each([false, true])("reconciles an open reaction roster when paging adds a signature (%s)", async addsName => {
  const showModal = HTMLDialogElement.prototype.showModal;
  const close = HTMLDialogElement.prototype.close;
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute("open", ""); };
  HTMLDialogElement.prototype.close = function () { this.dispatchEvent(new Event("close")); };
  const panel = document.body.appendChild(document.createElement("aside"));
  const controller = new AbortController();
  onTestFinished(() => {
    controller.abort();
    panel.remove();
    Object.assign(HTMLDialogElement.prototype, { showModal, close });
  });
  const earlier = createDeferred<Response>();
  const parent = { ...plainComment("parent", "Recent comment", 2), reactions: [
    { targetKind: "discussion_message", targetId: "parent", author: "owner", actorId: "owner", mine: false,
      encryptedPayload: { t: "plain", v: { kind: "unicode", emoji: "👍" } } },
  ] };
  const old = plainComment("old", "Earlier comment", 1);
  const older = addsName ? { ...old, author: "owner", mine: false,
    content: { ...old.content, v: { ...old.content.v, publicReview: { name: "Mika" } } } } : old;
  const fetch: typeof globalThis.fetch = async url => new URL(String(url)).searchParams.has("beforeSeq")
    ? earlier.promise : Response.json({ ...openReview, nextBeforeSeq: 2, comments: [parent] });
  mountPublicShareReviewPanel(panel, { client: createPanelClient(fetch), review: openReview,
    encrypted: false, storage: null, signal: controller.signal });
  const pill = () => panel.querySelector<HTMLButtonElement>("[data-reaction-pill]");
  await vi.waitFor(() => expect(pill()?.title).toContain("Owner"));
  clickButton(panel, "Load earlier comments");
  pill()!.click();
  const dialog = panel.querySelector("dialog");
  expect(dialog?.querySelector("[data-reactor-name]")?.textContent).toBe("Owner");
  earlier.resolve(Response.json({ ...openReview, nextBeforeSeq: null, comments: [older] }));
  await vi.waitFor(() => expect(panel.textContent).toContain("Earlier comment"));
  if (addsName) {
    expect(pill()?.title).toContain("Mika");
    expect(panel.querySelector("dialog")).toBeNull();
    pill()!.click();
    expect(panel.querySelector("[data-reactor-name]")?.textContent).toBe("Mika");
  } else {
    expect(panel.querySelector("dialog")).toBe(dialog);
  }
});

it.each([false, true])("clears a recovered earlier page's outage (independent write outage: %s)", async writeFailed => {
  const panel = document.createElement("aside");
  const controller = new AbortController();
  const newest = plainComment("newest", "Newest comment", 3);
  const earlier = plainComment("earlier", "Earlier comment", 2);
  const oldest = plainComment("oldest", "Oldest comment", 1);
  const recoveredPage = createDeferred<Response>();
  const earlierPage = vi.fn()
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockReturnValueOnce(recoveredPage.promise);
  const fetch = vi.fn<typeof globalThis.fetch>(async (url, init) => {
    if (init?.method === "POST") return new Response(null, { status: 503 });
    switch (new URL(String(url)).searchParams.get("beforeSeq")) {
      case null: return Response.json({ ...openReview, nextBeforeSeq: 3, comments: [newest] });
      case "3": return earlierPage();
      case "2": return Response.json({ ...openReview, nextBeforeSeq: null, comments: [oldest] });
      default: throw new Error("Unexpected comments cursor");
    }
  });
  try {
    mountPublicShareReviewPanel(panel, { client: createPanelClient(fetch), review: openReview,
      encrypted: false, storage: null, signal: controller.signal });
    await vi.waitFor(() => expect(panel.textContent).toContain("Newest comment"));
    const status = panel.querySelector<HTMLElement>("[data-comments-status]")!;
    clickButton(panel, "Load earlier comments");
    await vi.waitFor(() => expect(status.hidden).toBe(false));

    clickButton(panel, "Load earlier comments");
    const name = panel.querySelector<HTMLInputElement>('input[autocomplete="name"]')!;
    name.value = "Guest";
    name.dispatchEvent(new Event("input", { bubbles: true }));
    const draft = panel.querySelector<HTMLTextAreaElement>('textarea[aria-label="Comment"]')!;
    draft.value = "Keep this draft";
    draft.dispatchEvent(new Event("input", { bubbles: true }));
    if (writeFailed) {
      panel.querySelector("form")!.dispatchEvent(new Event("submit", { cancelable: true }));
      await vi.waitFor(() => expect(status.hidden).toBe(false));
    }
    recoveredPage.resolve(Response.json({ ...openReview, nextBeforeSeq: 2, comments: [earlier] }));
    await vi.waitFor(() => expect(panel.textContent).toContain("Earlier comment"));
    expect(panel.textContent).toContain("Newest comment");
    expect(draft.value).toBe("Keep this draft");
    expect(status.hidden).toBe(!writeFailed);
    clickButton(panel, "Load earlier comments");
    await vi.waitFor(() => expect(panel.textContent).toContain("Oldest comment"));
    expect(panel.querySelector("[data-comments-more]")).toBeNull();
    expect(status.hidden).toBe(!writeFailed);
  } finally {
    controller.abort();
  }
});

it("offers a guest a retry after a refused tab refresh and keeps their reply", async () => {
  const panel = document.createElement("aside");
  const controller = new AbortController();
  const comment = plainComment("existing", "Existing comment", 1);
  const updated = plainComment("new", "New comment", 2);
  const page = (comments: readonly unknown[]) => Response.json({
    ...openReview, nextBeforeSeq: null, comments,
  });
  const fetch = vi.fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(page([comment]))
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(page([comment, updated]));
  try {
    mountPublicShareReviewPanel(panel, { client: createPanelClient(fetch), review: openReview,
      encrypted: false, storage: null, signal: controller.signal });
    await vi.waitFor(() => expect(panel.textContent).toContain("Existing comment"));
    clickButton(panel, "Reply");
    const reply = () => panel.querySelector<HTMLTextAreaElement>('textarea[aria-label="Reply"]')!;
    reply().value = "My draft";
    reply().dispatchEvent(new Event("input", { bubbles: true }));

    document.dispatchEvent(new Event("visibilitychange"));
    await vi.waitFor(() => expect(
      [...panel.querySelectorAll("button")].find(button => button.textContent === "Try again")?.hidden,
    ).toBe(false));
    expect(panel.textContent).toContain("Existing comment");
    expect(reply().value).toBe("My draft");

    clickButton(panel, "Try again");
    await vi.waitFor(() => expect(panel.textContent).toContain("New comment"));
    expect(reply().value).toBe("My draft");
  } finally {
    controller.abort();
  }
});

it.each(["page", "tab refresh", "unchanged tab refresh"] as const)(
  "keeps the admitted rows and pins when %s cannot complete",
  async path => {
    const panel = document.createElement("aside");
    const controller = new AbortController();
    const pin = { frameId: "frame", nodeId: "node", x: 0.25, y: 0.5 };
    const pinned = (id: string, createdAt: number, mine: boolean) => {
      const row = plainComment(id, id, createdAt);
      return { ...row, mine, content: { ...row.content, v: {
        ...row.content.v, publicReview: { name: "Guest", pin },
      } } };
    };
    const theirs = pinned("other-guest", 31, false);
    const mine = pinned("my-earlier-pin", 1, true);
    const reply = { ...plainComment("my-earlier-reply", "My earlier reply", 2), replyTo: theirs.id };
    const recent = [...Array.from({ length: 29 }, (_, index) =>
      plainComment(`recent-${index}`, `Recent ${index}`, index + 3)), theirs];
    const narrowed = { ...openReview, commentVisibility: "own_and_replies" as const };
    let failed = false;
    let active = false;
    const fetch: typeof globalThis.fetch = async url => {
      const earlier = new URL(String(url)).searchParams.has("beforeSeq");
      if (!active) return Response.json({ ...openReview, comments: earlier ? [reply, mine] : recent, nextBeforeSeq: earlier ? null : 3 });
      if (path === "unchanged tab refresh" ? earlier : failed) {
        failed = true;
        return new Response(null, { status: 504 });
      }
      if (!earlier) return Response.json({ ...openReview, comments: recent, nextBeforeSeq: path === "page" ? 33 : 3 });
      failed = true;
      return Response.json({ ...narrowed, comments: [reply, mine], nextBeforeSeq: null });
    };
    // A held earlier page lets its response report a narrower policy before the restart fails.
    const manualPage = createDeferred<Response>();
    const resumedFetch: typeof globalThis.fetch = (url, init) => path === "page" && active
      && new URL(String(url)).searchParams.has("beforeSeq") ? manualPage.promise : fetch(url, init);
    const layer = mountPublicShareReviewPanel(panel, { client: createPanelClient(resumedFetch), review: openReview,
      encrypted: false, storage: null, signal: controller.signal });
    let pins: readonly { id: string; selected: boolean }[] = [];
    layer.observePins(value => { pins = value; });
    const row = (id: string) => panel.querySelector<HTMLElement>(`[data-comment-thread="${id}"]`);
    try {
      await vi.waitFor(() => expect(row(theirs.id)).not.toBeNull());
      if (path !== "page") {
        clickButton(panel, "Load earlier comments");
        await vi.waitFor(() => expect(row(mine.id)).not.toBeNull());
      }
      row(theirs.id)!.click();
      expect(pins.find(pin => pin.id === theirs.id)?.selected).toBe(true);
      active = true;
      if (path === "page") {
        clickButton(panel, "Load earlier comments");
        manualPage.resolve(Response.json({ ...narrowed, comments: [reply, mine], nextBeforeSeq: null }));
        failed = true;
      } else {
        document.dispatchEvent(new Event("visibilitychange"));
      }
      await vi.waitFor(() => expect(failed).toBe(true));
      await new Promise(resolve => setTimeout(resolve, 0));
      expect(row(mine.id)).not.toBeNull();
      expect(panel.textContent).toContain("My earlier reply");
      expect(pins.some(pin => pin.id === mine.id)).toBe(true);
      if (path === "unchanged tab refresh") {
        expect(row(theirs.id)).not.toBeNull();
        expect(pins.find(pin => pin.id === theirs.id)?.selected).toBe(true);
      } else {
        expect(row(theirs.id)).toBeNull();
        expect(panel.textContent).toContain("Yours + replies");
        expect(pins.some(pin => pin.selected || pin.id === theirs.id)).toBe(false);
      }
    } finally {
      controller.abort();
    }
  },
);

it.each(["earlier page", "retained range", "newest page"] as const)(
  "applies View only from a %s before the next read finishes", async source => {
    const panel = document.createElement("aside");
    const controller = new AbortController();
    const failure = createDeferred<Response>();
    onTestFinished(() => {
      controller.abort();
      failure.resolve(new Response(null, { status: 503 }));
    });
    const first = plainComment("first", "First comment", 1);
    const latest = plainComment("latest", "Latest comment", 2);
    const newest = { ...openReview, comments: [latest], nextBeforeSeq: 2 };
    const earlier = { ...openReview, comments: [first], nextBeforeSeq: null };
    const viewOnly = { commentMode: "view_only" as const };
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(Response.json(newest));
    if (source !== "earlier page") fetch.mockResolvedValueOnce(Response.json(earlier));
    if (source === "retained range") fetch.mockResolvedValueOnce(Response.json(newest));
    fetch.mockResolvedValueOnce(Response.json({ ...(source === "newest page" ? newest : earlier), ...viewOnly }))
      .mockReturnValueOnce(failure.promise)
      .mockResolvedValueOnce(Response.json({ ...openReview, comments: [latest, first], nextBeforeSeq: null }));
    const layer = mountPublicShareReviewPanel(panel, { client: createPanelClient(fetch), review: openReview,
      encrypted: false, storage: null, signal: controller.signal });
    const picking = vi.fn();
    layer.connect({ setPickingEnabled: picking, describe: point => point.frameId, reveal: () => {} });
    const composer = () => panel.querySelector<HTMLTextAreaElement>('textarea[aria-label="Comment"]');

    await vi.waitFor(() => expect(panel.textContent).toContain("Latest comment"));
    if (source !== "earlier page") {
      clickButton(panel, "Load earlier comments");
      await vi.waitFor(() => expect(panel.textContent).toContain("First comment"));
    }
    typeIn(panel, 'textarea[aria-label="Comment"]', "Keep this draft");
    clickButton(threadFor(panel, "Latest comment"), "Reply");
    typeIn(panel, replyEditor, "Keep this reply");
    expect(picking).toHaveBeenLastCalledWith(true);
    if (source === "earlier page") clickButton(panel, "Load earlier comments");
    else document.dispatchEvent(new Event("visibilitychange"));

    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(source === "earlier page" ? 3 : source === "newest page" ? 4 : 5));
    expect(composer()).toBeNull();
    expect(picking).toHaveBeenLastCalledWith(false);
    expect(panel.querySelector<HTMLTextAreaElement>(replyEditor)?.value).toBe("Keep this reply");
    expect(panel.querySelector<HTMLTextAreaElement>(replyEditor)?.readOnly).toBe(true);
    expect(panel.textContent).toContain("Latest comment");
    expect(panel.querySelector(sendReply)).toBeNull();

    failure.resolve(new Response(null, { status: 503 }));
    await vi.waitFor(() => expect(panel.textContent).toContain("Try again"));
    expect(composer()).toBeNull();
    expect(picking).toHaveBeenLastCalledWith(false);
    clickButton(panel, "Try again");
    await vi.waitFor(() => expect(composer()?.value).toBe("Keep this draft"));
    expect(panel.querySelector<HTMLTextAreaElement>(replyEditor)?.value).toBe("Keep this reply");
    expect(panel.querySelector<HTMLTextAreaElement>(replyEditor)?.readOnly).toBe(false);
    expect(picking).toHaveBeenLastCalledWith(true);
  },
);

it("keeps reading comments when a refused post overtook the first read", async () => {
  const panel = document.createElement("aside");
  const controller = new AbortController();
  const first = createDeferred<Response>();
  const theirs = { ...plainComment("theirs", "Another guest", 1), mine: false };
  const viewOnly = { ...openReview, commentMode: "view_only" as const };
  let reads = 0;
  const fetch: typeof globalThis.fetch = async (_url, init) => {
    if (init?.method === "POST") return Response.json({ error: "public_share_comments_disabled" }, { status: 403 });
    reads += 1;
    if (reads === 1) return first.promise;
    return Response.json(reads === 2 ? { ...viewOnly, nextBeforeSeq: null, comments: [theirs] }
      : { ...viewOnly, commentVisibility: "own_and_replies", nextBeforeSeq: null, comments: [] });
  };
  try {
    mountPublicShareReviewPanel(panel, { client: createPanelClient(fetch), review: openReview,
      encrypted: false, storage: null, signal: controller.signal });
    const form = panel.querySelector("form")!;
    form.querySelector<HTMLInputElement>('input[autocomplete="name"]')!.value = "Guest";
    form.querySelector("textarea")!.value = "Too late";
    form.dispatchEvent(new Event("submit", { cancelable: true }));
    await vi.waitFor(() => expect(panel.textContent).toContain("Another guest"));
    first.resolve(Response.json({ ...openReview, nextBeforeSeq: null, comments: [theirs] }));
    await vi.waitFor(() => expect(panel.querySelector("[data-comments-list]")?.getAttribute("aria-busy")).toBe("false"));

    document.dispatchEvent(new Event("visibilitychange"));
    await vi.waitFor(() => expect(panel.textContent).not.toContain("Another guest"));
  } finally {
    controller.abort();
  }
});

it.each(["narrowed on tab return", "narrowed while paging", "closed", "view only", "unchanged", "missing the last reaction"] as const)(
  "reconciles an open reactor list when the link is %s", async change => {
  const { showModal, close } = HTMLDialogElement.prototype;
  HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) { this.setAttribute("open", ""); };
  HTMLDialogElement.prototype.close = function (this: HTMLDialogElement) { this.dispatchEvent(new Event("close")); };
  const panel = document.body.appendChild(document.createElement("aside"));
  const controller = new AbortController();
  const theirs = { ...plainComment("theirs", "Another guest", 2), mine: false, reactions: [{
    targetKind: "discussion_message", targetId: "theirs", author: "owner", actorId: "owner", mine: false,
    encryptedPayload: { t: "plain", v: { kind: "unicode", emoji: "👍" } },
  }] };
  const narrowed = { ...openReview, commentVisibility: "own_and_replies" as const };
  let changed = false;
  const sameAudience = change === "view only" || change === "unchanged" || change === "missing the last reaction";
  const fetch: typeof globalThis.fetch = async () => !changed
    ? Response.json({ ...openReview, nextBeforeSeq: 2, comments: [theirs] })
    : change === "closed" ? new Response(null, { status: 404 })
    : sameAudience ? Response.json({ ...openReview, commentMode: change === "view only" ? "view_only" : "open", nextBeforeSeq: null, comments: [
      { ...theirs, reactions: change === "missing the last reaction" ? [] : theirs.reactions },
    ] })
    : Response.json({ ...narrowed, nextBeforeSeq: null, comments: [] });
  try {
    mountPublicShareReviewPanel(panel, { client: createPanelClient(fetch), review: openReview,
      encrypted: false, storage: null, signal: controller.signal });
    await vi.waitFor(() => expect(panel.textContent).toContain("Another guest"));
    clickButton(panel, "Reactions");
    expect(panel.querySelector("dialog[open] [data-reactor]")).not.toBeNull();
    changed = true;
    if (change === "narrowed while paging") clickButton(panel, "Load earlier comments");
    else document.dispatchEvent(new Event("visibilitychange"));
    await vi.waitFor(() => expect(panel.textContent).not.toContain("Load earlier comments"));
    if (sameAudience) expect(panel.textContent).toContain("Another guest");
    else expect(panel.textContent).not.toContain("Another guest");
    if (change === "unchanged") expect(panel.querySelector("dialog[open] [data-reactor]")).not.toBeNull();
    else expect(panel.querySelector("dialog")).toBeNull();
  } finally {
    controller.abort();
    panel.remove();
    Object.assign(HTMLDialogElement.prototype, { showModal, close });
  }
});

it("keeps the failed comments read retry when the guest tries to react to their acknowledged post", async () => {
  const panel = document.body.appendChild(document.createElement("aside"));
  const controller = new AbortController();
  const posted = plainComment("posted", "Comment just posted", 1);
  const emoji = { kind: "unicode", emoji: "🚀" } as const;
  const target = { targetKind: "discussion_message", targetId: posted.id, actorId: "visitor" } as const;
  const fact = { ...target, author: "guest", mine: true, encryptedPayload: { t: "plain", v: emoji },
    equalityToken: deriveMessageReactionEqualityTokenV1(target, emoji, null) };
  const fetch = vi.fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(Response.json({ comment: posted }))
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(Response.json({ ...openReview, nextBeforeSeq: null, guestActorId: "visitor", comments: [posted] }))
    .mockResolvedValueOnce(Response.json({ facts: [fact] }));
  const react = () => {
    const picker = panel.querySelector<HTMLButtonElement>("[data-comment-react]")!;
    if (picker.getAttribute("aria-expanded") !== "true") picker.click();
    panel.querySelector<HTMLButtonElement>('[data-reaction-add="🚀"]')!.click();
  };
  const retry = () => [...panel.querySelectorAll<HTMLButtonElement>("[data-comments-status] button")]
    .find(button => button.textContent === "Try again");
  try {
    mountPublicShareReviewPanel(panel, { client: createPanelClient(fetch), review: openReview,
      encrypted: false, storage: null, signal: controller.signal });
    await vi.waitFor(() => expect(retry()).toBeDefined());
    const form = panel.querySelector("form")!;
    form.querySelector<HTMLInputElement>('input[autocomplete="name"]')!.value = "Guest";
    const text = form.querySelector("textarea")!;
    text.value = "Comment just posted";
    text.dispatchEvent(new Event("input", { bubbles: true }));
    form.querySelector<HTMLButtonElement>('button[type="submit"]')!.click();
    await vi.waitFor(() => {
      expect(panel.textContent).toContain("Comment just posted");
      expect(retry()).toBeDefined();
      expect(fetch.mock.calls.map(([, options]) => options?.method)).toEqual(["GET", "POST", "GET"]);
    });

    react();
    await vi.waitFor(() => expect(panel.querySelector<HTMLButtonElement>("[data-comment-react]")?.disabled).toBe(false));
    expect(retry()).toBeDefined();
    expect(fetch.mock.calls.map(([, options]) => options?.method)).toEqual(["GET", "POST", "GET"]);
    retry()!.click();
    await vi.waitFor(() => expect(retry()).toBeUndefined());
    react();
    await vi.waitFor(() => expect(panel.querySelector("[data-reaction-pill]")?.getAttribute("aria-pressed")).toBe("true"));
    expect(fetch.mock.calls.map(([, options]) => options?.method)).toEqual(["GET", "POST", "GET", "GET", "PUT"]);
  } finally {
    controller.abort();
    panel.remove();
  }
});

it("disables a second comment action while a reply is being sent", async () => {
  const panel = document.createElement("aside");
  const controller = new AbortController();
  const write = createDeferred<Response>();
  const first = plainComment("first", "First comment", 1);
  const second = plainComment("second", "Second comment", 2);
  const reply = { ...plainComment("reply", "A reply", 3), replyTo: first.id };
  const emoji = { kind: "unicode", emoji: "🚀" } as const;
  const target = { targetKind: "discussion_message", targetId: second.id, actorId: "visitor" } as const;
  const fact = { ...target, author: "guest", mine: true, encryptedPayload: { t: "plain", v: emoji },
    equalityToken: deriveMessageReactionEqualityTokenV1(target, emoji, null) };
  let acknowledged = false;
  let reacted = false;
  const fetch = vi.fn<typeof globalThis.fetch>(async (_url, init) => {
    if (init?.method === "POST") return write.promise;
    if (init?.method === "PUT") {
      reacted = true;
      return Response.json({ facts: [fact] });
    }
    return Response.json({ ...openReview, nextBeforeSeq: null, guestActorId: "visitor",
      comments: [first, reacted ? { ...second, reactions: [fact] } : second, ...(acknowledged ? [reply] : [])] });
  });
  const firstThread = () => threadFor(panel, "First comment");
  const secondThread = () => threadFor(panel, "Second comment");
  const react = () => secondThread().querySelector<HTMLButtonElement>("[data-comment-react]")!;
  try {
    mountPublicShareReviewPanel(panel, { client: createPanelClient(fetch), review: openReview,
      encrypted: false, storage: null, signal: controller.signal });
    await vi.waitFor(() => expect(panel.textContent).toContain("Second comment"));
    panel.querySelector<HTMLInputElement>('input[autocomplete="name"]')!.value = "Guest";
    clickButton(firstThread(), "Reply");
    const area = firstThread().querySelector<HTMLTextAreaElement>("textarea")!;
    area.value = "A reply";
    area.dispatchEvent(new Event("input", { bubbles: true }));
    firstThread().querySelector<HTMLButtonElement>("[data-primary]")!.click();
    await vi.waitFor(() => expect(fetch.mock.calls.some(([, init]) => init?.method === "POST")).toBe(true));
    expect(react().disabled).toBe(true);
    react().click();
    expect(secondThread().querySelector("[data-reaction-add]")).toBeNull();

    acknowledged = true;
    write.resolve(Response.json({ comment: reply }));
    await vi.waitFor(() => {
      expect(firstThread().textContent).toContain("A reply");
      expect(react().disabled).toBe(false);
    });
    react().click();
    secondThread().querySelector<HTMLButtonElement>('[data-reaction-add="🚀"]')!.click();
    await vi.waitFor(() => expect(secondThread().querySelector("[data-reaction-pill]")?.getAttribute("aria-pressed")).toBe("true"));
    expect(fetch.mock.calls.filter(([, init]) => init?.method === "PUT")).toHaveLength(1);
  } finally {
    controller.abort();
  }
});

it("shows the first comments and says so when a post fails while they are read", async () => {
  const panel = document.createElement("aside");
  const controller = new AbortController();
  const first = createDeferred<Response>();
  const post = createDeferred<Response>();
  const theirs = { ...plainComment("theirs", "Another guest", 1), mine: false };
  const fetch: typeof globalThis.fetch = async (_url, init) => init?.method === "POST" ? post.promise : first.promise;
  try {
    mountPublicShareReviewPanel(panel, { client: createPanelClient(fetch), review: openReview,
      encrypted: false, storage: null, signal: controller.signal });
    const form = panel.querySelector("form")!;
    form.querySelector<HTMLInputElement>('input[autocomplete="name"]')!.value = "Guest";
    const text = form.querySelector("textarea")!;
    text.value = "Not sent yet";
    form.dispatchEvent(new Event("submit", { cancelable: true }));
    first.resolve(Response.json({ ...openReview, nextBeforeSeq: null, comments: [theirs] }));
    await new Promise(resolve => setTimeout(resolve, 0));
    post.resolve(Response.json({ error: "gateway_timeout" }, { status: 504 }));
    await vi.waitFor(() => expect(panel.textContent).toContain("Another guest"));
    expect(panel.textContent).toContain("Happier could not be reached");
    expect(text.value).toBe("Not sent yet");
  } finally {
    controller.abort();
  }
});

it.each(["post", "edit", "delete"] as const)("keeps a confirmed %s when the first comments read arrives later", async change => {
  const panel = document.createElement("aside");
  const controller = new AbortController();
  const first = createDeferred<Response>();
  const fresh = createDeferred<Response>();
  const earlier = plainComment("existing", "Earlier comment", 1);
  const posted = plainComment("posted", "Comment just posted", 2);
  const edited = plainComment("posted", "Updated comment", 2);
  const page = (comments: readonly (typeof posted)[]) => Response.json({ ...openReview, nextBeforeSeq: null, comments });
  let reads = 0;
  const fetch: typeof globalThis.fetch = async (_url, init) => {
    if (init?.method === "POST") {
      const body = JSON.parse(String(init.body));
      return Response.json({ comment: { ...posted, content: body.content } });
    }
    if (init?.method === "PATCH" || init?.method === "DELETE") return Response.json({ success: true });
    return ++reads === 1 ? first.promise : fresh.promise;
  };
  const row = () => panel.querySelector<HTMLElement>('[data-comment-thread="posted"]');
  const expectAcknowledged = () => {
    if (change === "delete") expect(row()).toBeNull();
    else expect(row()?.textContent).toContain(change === "edit" ? "Updated comment" : "Comment just posted");
  };
  try {
    mountPublicShareReviewPanel(panel, { client: createPanelClient(fetch), review: openReview,
      encrypted: false, storage: null, signal: controller.signal });
    const form = panel.querySelector("form")!;
    form.querySelector<HTMLInputElement>('input[autocomplete="name"]')!.value = "Guest";
    const text = form.querySelector("textarea")!;
    text.value = "Comment just posted";
    form.dispatchEvent(new Event("submit", { cancelable: true }));
    await vi.waitFor(() => expect(text.value).toBe(""));
    if (change === "edit") {
      clickButton(row()!, "Edit");
      const area = row()!.querySelector("textarea")!;
      area.value = "Updated comment";
      area.dispatchEvent(new Event("input", { bubbles: true }));
      clickButton(row()!, "Save");
    } else if (change === "delete") {
      clickButton(row()!, "Delete");
      row()!.querySelector<HTMLButtonElement>("[data-danger]")!.click();
    }
    await vi.waitFor(expectAcknowledged);
    first.resolve(page(change === "post" ? [earlier] : [posted, earlier]));
    await new Promise(resolve => setTimeout(resolve, 0));
    expectAcknowledged();

    fresh.resolve(page(change === "edit" ? [edited, earlier] : change === "delete" ? [earlier] : [posted, earlier]));
    await vi.waitFor(() => expect(panel.textContent).toContain("Earlier comment"));
    expectAcknowledged();
    expect(panel.querySelectorAll('[data-comment-thread="posted"]')).toHaveLength(change === "delete" ? 0 : 1);
  } finally {
    controller.abort();
  }
});

it("keeps an unsaved edit when another edit is opened in between", async () => {
  const panel = document.createElement("aside");
  const controller = new AbortController();
  const fetch: typeof globalThis.fetch = async () => Response.json({ ...openReview, nextBeforeSeq: null,
    comments: [plainComment("a", "First row", 1), plainComment("b", "Second row", 2)] });
  const row = (id: string) => panel.querySelector<HTMLElement>(`[data-comment-thread="${id}"]`)!;
  try {
    mountPublicShareReviewPanel(panel, { client: createPanelClient(fetch), review: openReview,
      encrypted: false, storage: null, signal: controller.signal });
    await vi.waitFor(() => expect(row("a")).not.toBeNull());
    clickButton(row("a"), "Edit");
    const area = row("a").querySelector("textarea")!;
    area.value = "Keep this unfinished edit";
    area.dispatchEvent(new Event("input", { bubbles: true }));
    clickButton(row("b"), "Edit");
    clickButton(row("a"), "Edit");
    expect(row("a").querySelector("textarea")?.value).toBe("Keep this unfinished edit");
    clickButton(row("a"), "Cancel");
    clickButton(row("a"), "Edit");
    expect(row("a").querySelector("textarea")?.value).toBe("First row");
  } finally {
    controller.abort();
  }
});

it("keeps a reply draft on its target when the earlier parent joins the thread", async () => {
  const panel = document.createElement("aside");
  const controller = new AbortController();
  const parent = plainComment("parent", "Earlier parent", 1);
  const target = { ...plainComment("target", "Visible reply", 2), replyTo: parent.id };
  let replyTo: string | undefined;
  let stored: unknown;
  const fetch: typeof globalThis.fetch = async (url, init) => {
    if (init?.method === "POST") {
      const request = JSON.parse(String(init.body));
      replyTo = request.replyTo;
      stored = { ...plainComment("follow-up", "My draft to the reply", 32), content: request.content, replyTo };
      return Response.json({ comment: stored });
    }
    const earlier = new URL(String(url)).searchParams.has("beforeSeq");
    const recent = Array.from({ length: 29 }, (_, index) => plainComment(`new-${index}`, "Newer", index + 3));
    return Response.json({ ...openReview, nextBeforeSeq: earlier ? null : stored ? 3 : 2,
      comments: earlier ? (stored ? [target, parent] : [parent]) : stored ? [stored, ...recent] : [...recent, target] });
  };
  try {
    mountPublicShareReviewPanel(panel, { client: createPanelClient(fetch), review: openReview,
      encrypted: false, storage: null, signal: controller.signal });
    await vi.waitFor(() => expect(panel.textContent).toContain("Visible reply"));
    panel.querySelector<HTMLInputElement>('input[autocomplete="name"]')!.value = "Guest";
    clickButton(threadFor(panel, "Visible reply"), "Reply");
    const area = panel.querySelector<HTMLTextAreaElement>('textarea[aria-label="Reply"]')!;
    area.value = "My draft to the reply";
    area.dispatchEvent(new Event("input", { bubbles: true }));
    clickButton(panel, "Load earlier comments");
    await vi.waitFor(() => expect(panel.textContent).toContain("Earlier parent"));
    const joined = threadFor(panel, "Earlier parent");
    expect(joined.querySelector<HTMLTextAreaElement>('textarea[aria-label="Reply"]')?.value).toBe("My draft to the reply");
    joined.querySelector<HTMLButtonElement>("[data-primary]")!.click();
    await vi.waitFor(() => expect(joined.isConnected ? joined.textContent : threadFor(panel, "Earlier parent").textContent)
      .toContain("My draft to the reply"));
    expect(replyTo).toBe(target.id);
  } finally {
    controller.abort();
  }
});

it("keeps focus and caret in the comment composer through a tab refresh", async () => {
  const panel = document.body.appendChild(document.createElement("aside"));
  const controller = new AbortController();
  let reads = 0;
  const fetch: typeof globalThis.fetch = async () => Response.json({ ...openReview, nextBeforeSeq: null,
    comments: [plainComment("root", ++reads === 1 ? "Before refresh" : "After refresh", 1)] });
  try {
    mountPublicShareReviewPanel(panel, { client: createPanelClient(fetch), review: openReview,
      encrypted: false, storage: null, signal: controller.signal });
    await vi.waitFor(() => expect(panel.textContent).toContain("Before refresh"));
    const field = panel.querySelector<HTMLTextAreaElement>('textarea[aria-label="Comment"]')!;
    field.value = "Keep this draft";
    field.dispatchEvent(new Event("input", { bubbles: true }));
    field.focus();
    field.setSelectionRange(2, 5, "backward");
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.waitFor(() => expect(panel.textContent).toContain("After refresh"));
    expect(document.activeElement).toBe(field);
    expect([field.value, field.selectionStart, field.selectionEnd, field.selectionDirection])
      .toEqual(["Keep this draft", 2, 5, "backward"]);
  } finally {
    controller.abort();
    panel.remove();
  }
});

it.each([
  { pageSize: 2, change: "same audience" },
  { pageSize: 20, change: "same audience" },
  { pageSize: 2, change: "failed earlier read" },
  { pageSize: 2, change: "narrowed audience" },
] as const)("keeps the reply reachable on a disjoint newest page ($pageSize rows, $change)", async ({ pageSize, change }) => {
  const panel = document.body.appendChild(document.createElement("aside"));
  const controller = new AbortController();
  onTestFinished(() => { controller.abort(); panel.remove(); });
  const makeRow = (seq: number) => ({ ...plainComment(`comment-${seq}`, `Comment ${seq}.`, seq), seq });
  const oldest = makeRow(3);
  const removed = { ...makeRow(4), mine: false, author: "guest" };
  const initial = Array.from({ length: pageSize * 2 + 2 }, (_, idx) => makeRow(idx + 1))
    .map(row => row.seq === removed.seq ? removed : row);
  const newRows = Array.from({ length: pageSize }, (_, idx) => makeRow(pageSize * 2 + idx + 3));
  let foregrounded = false;
  let failEarlier = change === "failed earlier read";
  const reads: (number | null)[] = [];
  const fetch: typeof globalThis.fetch = async target => {
    const raw = new URL(String(target)).searchParams.get("beforeSeq");
    const cursor = raw === null ? null : Number(raw);
    reads.push(cursor);
    if (foregrounded && cursor !== null && failEarlier) {
      failEarlier = false;
      return new Response(null, { status: 503 });
    }
    const narrowed = foregrounded && change === "narrowed audience";
    const rows = (foregrounded ? [...initial.filter(row => row.id !== removed.id), ...newRows] : initial)
      .filter(row => cursor === null || row.seq < cursor).sort((a, b) => b.seq - a.seq);
    const comments = rows.slice(0, pageSize);
    return Response.json({
      ...openReview, commentVisibility: narrowed ? "own_and_replies" : "everyone",
      comments: comments.map(({ seq: _seq, ...comment }) => comment),
      nextBeforeSeq: rows.length > pageSize ? comments.at(-1)!.seq : null,
    });
  };
  mountPublicShareReviewPanel(panel, { client: createPanelClient(fetch), review: openReview,
    encrypted: false, storage: null, signal: controller.signal });
  await vi.waitFor(() => expect(panel.textContent).toContain(`Comment ${pageSize * 2 + 2}.`));
  clickButton(panel, "Load earlier comments");
  await vi.waitFor(() => expect(panel.textContent).toContain("Comment 3."));
  clickButton(threadFor(panel, `Comment ${oldest.seq}.`), "Reply");
  typeIn(panel, replyEditor, "An unfinished reply");
  // Both targets were admitted before the foreground read.
  expect(panel.textContent).toContain("Comment 4.");

  foregrounded = true;
  document.dispatchEvent(new Event("visibilitychange"));
  if (change === "failed earlier read") {
    await vi.waitFor(() => expect(panel.textContent).toContain("Try again"));
    expect(panel.querySelector<HTMLTextAreaElement>(replyEditor)?.value).toBe("An unfinished reply");
    clickButton(panel, "Try again");
  }

  await vi.waitFor(() => expect(panel.textContent).toContain(`Comment ${pageSize * 3 + 2}.`));
  expect(panel.textContent).not.toContain("Comment 4.");
  if (change === "narrowed audience") {
    expect(panel.textContent).not.toContain("Comment 3.");
    expect(reads).toEqual([null, pageSize + 3, null]);
  } else {
    expect(threadFor(panel, `Comment ${oldest.seq}.`).querySelector<HTMLTextAreaElement>(replyEditor)?.value).toBe("An unfinished reply");
    expect(panel.textContent).toContain("Load earlier comments");
    expect(reads).toEqual([null, pageSize + 3,
      ...(change === "failed earlier read" ? [null, pageSize * 2 + 3] : []),
      null, pageSize * 2 + 3, pageSize + 3,
    ]);
  }
});

it("keeps the earlier pin on tab return when only own comments overlap", async () => {
  const panel = document.createElement("aside");
  const controller = new AbortController();
  const oldest = plainComment("oldest", "Earlier pin", 1);
  const pin = { frameId: "frame", nodeId: "node", x: 0.25, y: 0.5 };
  const earlier = { ...oldest, content: { ...oldest.content, v: { ...oldest.content.v, publicReview: { name: "Guest", pin } } } };
  const recent = Array.from({ length: 30 }, (_, index) => plainComment(`recent-${index}`, "Recent", index + 2));
  let reads = 0;
  const fetch: typeof globalThis.fetch = async url => {
    if (new URL(String(url)).searchParams.has("beforeSeq")) {
      return Response.json({ ...openReview, nextBeforeSeq: null, comments: [earlier] });
    }
    const latest = ++reads === 1 ? recent : [...recent.slice(1), plainComment("newest", "Newest comment", 32)];
    return Response.json({ ...openReview, nextBeforeSeq: reads === 1 ? 2 : 3, comments: latest });
  };
  try {
    const layer = mountPublicShareReviewPanel(panel, { client: createPanelClient(fetch), review: openReview,
      encrypted: false, storage: null, signal: controller.signal });
    let pins: readonly { id: string }[] = [];
    layer.observePins(value => { pins = value; });
    await vi.waitFor(() => expect(panel.querySelectorAll("[data-comment-thread]")).toHaveLength(30));
    clickButton(panel, "Load earlier comments");
    await vi.waitFor(() => expect(pins.map(pin => pin.id)).toEqual([earlier.id]));
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.waitFor(() => expect(panel.textContent).toContain("Newest comment"));
    expect(panel.textContent).toContain("Earlier pin");
    expect(pins.map(pin => pin.id)).toEqual([earlier.id]);
  } finally {
    controller.abort();
  }
});

it("removes a revealed Markdown highlight as soon as paging narrows the audience", async () => {
  const root = document.body.appendChild(document.createElement("main"));
  const text = "These words were selected.";
  const pin = encodeMarkdownTextQuoteAnchor({ kind: "text_quote", exact: "words were selected" });
  const row = plainComment("theirs", "Their selection", 2);
  const theirs = { ...row, mine: false, content: { ...row.content, v: {
    ...row.content.v, publicReview: { ...row.content.v.publicReview, pin },
  } } };
  const mine = plainComment("mine", "My earlier comment", 1);
  const earlier = createDeferred<Response>();
  const restart = createDeferred<Response>();
  const fetch = vi.fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(Response.json({ ...openReview, comments: [theirs], nextBeforeSeq: 2 }))
    .mockReturnValueOnce(earlier.promise)
    .mockReturnValueOnce(restart.promise);
  try {
    renderPublicShareViewer(root, { status: "ready", title: "Markdown", text, nextBeforeSeq: null,
      messagesAccessToken: null, review: { open: openReview, lookupId: "link", fragmentSecret: "",
        guestSecret: "guest-secret", consent: false },
    }, undefined, { review: { origin: "https://viewer.example.test", fetch, storage: null,
      randomBytes: length => new Uint8Array(length) } });
    await vi.waitFor(() => expect(root.querySelector("[data-comment-thread=theirs]")).not.toBeNull());
    threadFor(root, "Their selection").click();
    expect(root.querySelector("mark[data-markdown-review-highlight]")?.textContent).toBe("words were selected");
    clickButton(root, "Load earlier comments");
    earlier.resolve(Response.json({ ...openReview, commentVisibility: "own_and_replies", comments: [mine], nextBeforeSeq: null }));
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(3));
    expect(root.querySelector("mark[data-markdown-review-highlight]")).toBeNull();
    expect(root.querySelector("[data-comment-thread=mine]")).not.toBeNull();
    restart.resolve(new Response(null, { status: 504 }));
  } finally {
    disposePublicShareViewerContent(root);
    root.remove();
  }
});

it("keeps a guest reply and its prepared ID when the lazy preview falls back", async () => {
  const root = document.body.appendChild(document.createElement("main"));
  const preview = createDeferred<never>();
  const parent = plainComment("parent", "Review this version", 2);
  type Post = { localId: string; replyTo: string; content: typeof parent.content };
  const saved = new Map<string, typeof parent & { replyTo: string }>();
  const posts: Post[] = [];
  const fetch = vi.fn<typeof globalThis.fetch>(async (_url, init) => {
    if (init?.method !== "POST") {
      return Response.json({ ...openReview, nextBeforeSeq: null, comments: [parent, ...saved.values()] });
    }
    const post: Post = JSON.parse(String(init.body));
    posts.push(post);
    const reply = saved.get(post.localId) ?? {
      id: `reply-${saved.size + 1}`, mine: true, createdAt: 3, replyTo: post.replyTo, content: post.content,
    };
    saved.set(post.localId, reply);
    if (posts.length === 1) throw new TypeError("Reply response lost after saving");
    return Response.json({ comment: reply });
  });
  const result = {
    status: "ready", title: "Shared preview", text: "Preview source",
    artifact: { kind: "design_preview", header: {}, body: { kind: "text", text: "Preview source" } },
    nextBeforeSeq: null, messagesAccessToken: null,
    review: { open: openReview, lookupId: "link", fragmentSecret: "", guestSecret: "guest-secret", consent: false },
  } as const;
  const options = { loadArtifactViewer: () => preview.promise, review: {
    origin: "https://viewer.example.test", fetch, storage: null, randomBytes: (length: number) => new Uint8Array(length),
  } };
  try {
    renderPublicShareViewer(root, result, undefined, options);
    await vi.waitFor(() => expect(root.querySelector("[data-comment-thread=parent]")).not.toBeNull());
    expect(root.querySelector("[data-public-share-opening]")).not.toBeNull();
    const thread = () => threadFor(root, "Review this version");
    clickButton(thread(), "Reply");
    const name = root.querySelector<HTMLInputElement>('input[autocomplete="name"]')!;
    name.value = "Guest";
    name.dispatchEvent(new Event("input", { bubbles: true }));
    const reply = thread().querySelector<HTMLTextAreaElement>('textarea[aria-label="Reply"]')!;
    reply.value = "My unconfirmed reply";
    reply.dispatchEvent(new Event("input", { bubbles: true }));
    const submit = () => thread().querySelector<HTMLButtonElement>("[data-primary]")!.click();
    submit();
    await vi.waitFor(() => expect(root.querySelector("[data-comments-status]")?.textContent).toContain("Try again"));

    preview.reject(new Error("Preview module unavailable"));
    await vi.waitFor(() => expect(root.querySelector("[data-public-share-reading] pre")?.textContent).toBe("Preview source"));
    expect(root.querySelector<HTMLTextAreaElement>('textarea[aria-label="Reply"]')?.value).toBe("My unconfirmed reply");
    submit();
    await vi.waitFor(() => expect(thread().querySelector("[data-comment-reply]")?.textContent).toContain("My unconfirmed reply"));
    expect(posts).toHaveLength(2);
    expect(posts[1]).toEqual(posts[0]);
    expect(saved.size).toBe(1);

    renderPublicShareViewer(root, { ...result, review: { ...result.review, lookupId: "another-link" } }, undefined, {
      review: { ...options.review, fetch: async () => Response.json({ ...openReview, comments: [], nextBeforeSeq: null }) },
    });
    expect(root.querySelector("[data-comment-thread=parent]")).toBeNull();
  } finally {
    disposePublicShareViewerContent(root);
    root.remove();
  }
});

async function forceGcAndSettle(): Promise<void> {
  for (let i = 0; i < 4; i += 1) {
    global.gc?.();
    await new Promise<void>((resolve) => setTimeout(resolve, 10));
  }
  global.gc?.();
}

describe("S1: publicShareReviewPanel lifecycle listener & detached DOM cleanup", () => {
  it("does not accumulate abort listeners or retain detached comment DOM subtrees across re-renders", async () => {
    Element.prototype.scrollIntoView = () => {};
    const controller = new AbortController();
    const signal = controller.signal;
    let activeAbortListeners = 0;
    const origAdd = signal.addEventListener.bind(signal);
    const origRemove = signal.removeEventListener.bind(signal);
    signal.addEventListener = ((type: string, listener: EventListenerOrEventListenerObject, options?: boolean | AddEventListenerOptions) => {
      if (type === "abort") activeAbortListeners += 1;
      return origAdd(type, listener, options);
    }) as typeof signal.addEventListener;
    signal.removeEventListener = ((type: string, listener: EventListenerOrEventListenerObject, options?: boolean | EventListenerOptions) => {
      if (type === "abort") activeAbortListeners -= 1;
      return origRemove(type, listener, options);
    }) as typeof signal.removeEventListener;

    const comments: PublicShareGuestComment[] = Array.from({ length: 15 }, (_, idx) => ({
      id: `comment-${idx}`,
      seq: idx + 1,
      replyTo: null,
      createdAt: 1_700_000_000_000 + idx * 1000,
      mine: true,
      reactions: [],
      opened: {
        name: `Guest ${idx}`,
        text: `Review comment ${idx} ${"x".repeat(512)}`,
        pins: [{ frameId: "text_quote", nodeId: `node-${idx}`, x: 0.1, y: 0.2 }],
      },
    }));

    const review = {
      commentMode: "open" as const,
      commentVisibility: "everyone" as const,
      sealedDiscussionKey: null,
      email: { mode: "hidden" as const },
    };

    const client: PublicShareReviewClient = {
      readable: true,
      canAddReaction: true,
      discardPostDraft() {},
      list: async () => ({ ok: true as const, value: { review, comments, nextBeforeSeq: null } }),
      post: async () => ({ ok: false as const, failure: "invalid" as const }),
      edit: async () => ({ ok: false as const, failure: "invalid" as const }),
      remove: async () => ({ ok: false as const, failure: "invalid" as const }),
      react: async () => ({ ok: false as const, failure: "invalid" as const }),
    };

    const panel = document.createElement("aside");
    document.body.appendChild(panel);
    const layer = mountPublicShareReviewPanel(panel, {
      client,
      review,
      encrypted: true,
      storage: null,
      signal,
    });
    // Allow initial async load() to finish and render the 15 comments.
    await new Promise<void>((resolve) => setTimeout(resolve, 25));

    const anchors = { describe: () => null, reveal: vi.fn() };
    layer.connect(anchors);
    function checkSelection() {
      const threads = Array.from(panel.querySelectorAll<HTMLElement>('[data-comment-thread]'));
      const firstThread = threads[0]!;
      const selectedPins: string[][] = [];
      const stopObserving = layer.observePins(pins => selectedPins.push(pins.filter(pin => pin.selected).map(pin => pin.id)));
      firstThread.focus();
      firstThread.click();
      layer.selectPin('comment-0');
      expect(threads.filter(thread => !thread.isConnected)).toHaveLength(0);
      expect(firstThread.getAttribute('aria-current')).toBe('true');
      expect(document.activeElement).toBe(firstThread);
      expect(anchors.reveal).toHaveBeenCalledTimes(2);
      expect(selectedPins).toEqual([[], ['comment-0']]);
      const secondThread = threads[1]!;
      secondThread.focus();
      secondThread.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      expect(threads.filter(thread => !thread.isConnected)).toHaveLength(0);
      expect(firstThread.hasAttribute('aria-current')).toBe(false);
      expect(secondThread.getAttribute('aria-current')).toBe('true');
      expect(document.activeElement).toBe(secondThread);
      expect(selectedPins).toEqual([[], ['comment-0'], ['comment-1']]);
      stopObserving();
    }
    checkSelection();

    const listenersAfterInitialLoad = activeAbortListeners;
    const detachedNodeRefs: WeakRef<Element>[] = [];
    const RENDERS = 40;

    const captureAndRerender = () => {
      const currentItem = panel.querySelector("[data-comment-thread]");
      if (currentItem) detachedNodeRefs.push(new WeakRef(currentItem));
      const buttons = [...panel.querySelectorAll('button')];
      buttons.find(button => button.textContent === 'Reply')!.click();
      [...panel.querySelectorAll('button')].find(button => button.textContent === 'Cancel')!.click();
    };
    for (let r = 0; r < RENDERS; r += 1) {
      captureAndRerender();
    }

    await forceGcAndSettle();
    const listenersAfterRenders = activeAbortListeners;
    const listenerGrowth = listenersAfterRenders - listenersAfterInitialLoad;
    // Clear any single-entry jsdom selector cache before GC
    void panel.querySelector("[data-comment-thread]");
    await forceGcAndSettle();
    const aliveIndices = detachedNodeRefs.map((ref, idx) => (ref.deref() !== undefined ? idx : -1)).filter((idx) => idx >= 0);
    const retainedDetached = aliveIndices.length;
    console.log(
      `[METRIC][S1] renders=${RENDERS} initialListeners=${listenersAfterInitialLoad} afterListeners=${listenersAfterRenders} listenerGrowth=${listenerGrowth} retainedDetached=${retainedDetached}`,
    );

    expect(listenerGrowth).toBe(0);
    if (typeof global.gc === "function") {
      expect(retainedDetached).toBe(0);
    }

    controller.abort();
    panel.remove();
  });
});

it.each(["confirmed", "lost reply"] as const)("sends the photos a guest ticked with one answer after a %s", async outcome => {
  const panel = document.createElement("aside");
  const controller = new AbortController();
  const posts: unknown[] = [];
  const saved = new Map<string, unknown>();
  const fetch = vi.fn<typeof globalThis.fetch>(async (_url, init) => {
    if (init?.method === "POST") {
      const body = JSON.parse(String(init.body));
      posts.push(body);
      if (!saved.has(body.localId)) saved.set(body.localId, {
        id: `guest-photo-comment-${saved.size + 1}`, mine: true, createdAt: saved.size + 1, content: body.content,
      });
      if (outcome === "lost reply" && posts.length === 1) throw new TypeError("Response lost after Home saved the answer");
      return Response.json({ comment: saved.get(body.localId) });
    }
    return Response.json({ ...openReview, nextBeforeSeq: null, comments: [...saved.values()] });
  });
  const photos = ["first", "second", "third", "fourth"].map(frameId => ({
    frameId, nodeId: "image", title: frameId, mount: () => undefined,
  }));
  try {
    const layer = mountPublicShareReviewPanel(panel, { client: createPanelClient(fetch), review: openReview,
      encrypted: false, storage: null, signal: controller.signal });
    layer.connect({ album: photos, describe: point => point.frameId, reveal: () => {} });
    const tile = (title: string) => panel.querySelector<HTMLButtonElement>(`button[aria-label="${title}"]`)!;
    const ticked = () => [...panel.querySelectorAll('[aria-pressed=true]')].map(photo => photo.getAttribute('aria-label'));
    tile("fourth").click();
    tile("second").click();
    tile("first").click();
    tile("third").click();
    tile("fourth").click();
    expect(ticked()).toEqual(["first", "second", "third"]);
    panel.querySelector<HTMLInputElement>("input[autocomplete=name]")!.value = "Ada";
    panel.querySelector<HTMLTextAreaElement>('textarea[aria-label="Your answer"]')!.value = "All three";
    expect(panel.querySelector("button[data-primary]")!.textContent).toBe("Send");
    panel.querySelector("form")!.dispatchEvent(new Event("submit", { cancelable: true }));
    if (outcome === "lost reply") {
      await vi.waitFor(() => expect(panel.querySelector("[data-comments-status]")?.textContent).toContain("Try again"));
      tile("fourth").click();
      tile("fourth").click();
      panel.querySelector("form")!.dispatchEvent(new Event("submit", { cancelable: true }));
      await vi.waitFor(() => expect(posts).toHaveLength(2));
      expect(posts[1]).toEqual(posts[0]);
    }
    await vi.waitFor(() => {
      expect(saved.size).toBe(1);
      expect(ticked()).toEqual([]);
      expect(panel.querySelector('[data-comment-where]')?.textContent).toBe('first, second, third');
      expect([...panel.querySelectorAll('[data-album-answers="1"]')]).toHaveLength(3);
    });
    expect(posts[0]).toMatchObject({ content: { v: { publicReview: {
      pin: { frameId: "first" }, pins: [{ frameId: "first" }, { frameId: "second" }, { frameId: "third" }],
    } } } });
  } finally {
    controller.abort();
  }
});

it.each([
  ["who can only look the whole photo they press", "view_only", "second"],
  ["who can answer the whole photo from its own button", "open", "Show whole photo: second"],
] as const)("shows a guest %s", async (_case, commentMode, opener) => {
  const page = document.createElement("div");
  const viewer = document.createElement("div");
  viewer.setAttribute("data-artifact-viewer", "");
  const panel = document.createElement("aside");
  page.append(viewer, panel);
  document.body.append(page);
  const controller = new AbortController();
  const review = { ...openReview, commentMode };
  const fetch = vi.fn<typeof globalThis.fetch>(async () => Response.json({ ...review, nextBeforeSeq: null, comments: [] }));
  const revealed: string[] = [];
  const setPickingEnabled = vi.fn();
  try {
    const layer = mountPublicShareReviewPanel(panel, { client: createPanelClient(fetch), review,
      encrypted: false, storage: null, signal: controller.signal });
    layer.connect({ album: ["first", "second"].map(frameId => ({ frameId, nodeId: "image", title: frameId, mount: () => undefined })),
      describe: point => point.frameId, reveal: point => { revealed.push(point.frameId); }, setPickingEnabled });
    expect(setPickingEnabled).toHaveBeenLastCalledWith(false);
    const button = panel.querySelector<HTMLButtonElement>(`button[aria-label="${opener}"]`)!;
    expect(button.disabled).toBe(false);
    expect(panel.querySelectorAll("button[data-album-whole]:not([hidden])")).toHaveLength(commentMode === "open" ? 2 : 0);
    button.click();
    expect(panel.querySelector("[aria-pressed=true]")).toBeNull();
    expect(revealed).toEqual(["second"]);
    expect(viewer.getAttribute("role")).toBe("dialog");
    viewer.querySelector<HTMLButtonElement>('button[aria-label="Close"]')!.click();
    expect(viewer.hasAttribute("role")).toBe(false);
    expect(document.activeElement).toBe(button);
  } finally {
    controller.abort();
    page.remove();
  }
});

it.each([
  ["a question", { sharerName: "Nora", reviewQuestion: "Which of these would you take again?" }, "Nora asks you", "Your answer", "Send to Nora"],
  ["no question", { sharerName: "Nora" }, "Nora shows you", "Write something about them", "Send to Nora"],
  ["no name", {}, undefined, "Write something about them", "Send"],
] as const)("says on a set of photos who sent it: %s", (_case, asked, from, placeholder, send) => {
  const root = document.createElement("main");
  renderPublicShareViewer(root, { status: "ready", title: "Market photos", text: "Photos", nextBeforeSeq: null, messagesAccessToken: null,
    artifact: { kind: "design_preview", header: {}, body: { kind: "text", text: "Photos" } }, ...asked },
  undefined, { loadArtifactViewer: () => new Promise(() => {}) });
  expect(root.querySelector("[data-public-share-from]")?.lastElementChild?.textContent).toBe(from);
  expect(root.querySelector("[data-public-share-question]")?.textContent).toBe("reviewQuestion" in asked ? asked.reviewQuestion : undefined);
  const panel = document.createElement("aside");
  const controller = new AbortController();
  try {
    mountPublicShareReviewPanel(panel, { client: createPanelClient(vi.fn(async () => Response.json({ ...openReview, nextBeforeSeq: null, comments: [] }))),
      review: openReview, encrypted: false, storage: null, signal: controller.signal, asked })
      .connect({ album: [{ frameId: "first", nodeId: "image", title: "first", mount: () => undefined }], describe: () => "", reveal: () => {} });
    expect(panel.querySelector("textarea")?.placeholder).toBe(placeholder);
    expect(panel.querySelector("button[type=submit]")?.textContent).toBe(send);
  } finally {
    controller.abort();
  }
});

it.each(["Edit comment", "Reply"])("keeps an active %s draft selectable when comments become view-only", async label => {
  const panel = document.createElement("aside");
  const controller = new AbortController();
  const comment = plainComment("mine", "My comment", 1);
  const page = (commentMode: "open" | "view_only") =>
    Response.json({ ...openReview, commentMode, comments: [comment], nextBeforeSeq: null });
  const fetch = vi.fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(page("open"))
    .mockResolvedValueOnce(page("view_only"))
    .mockResolvedValueOnce(page("open"));
  const field = () => panel.querySelector<HTMLTextAreaElement>(`textarea[aria-label="${label}"]`);
  try {
    mountPublicShareReviewPanel(panel, { client: createPanelClient(fetch), review: openReview,
      encrypted: false, storage: null, signal: controller.signal });
    await vi.waitFor(() => expect(panel.querySelector("[data-comment-thread=mine]")).not.toBeNull());
    clickButton(panel, label === "Reply" ? "Reply" : "Edit");
    expect(field()?.readOnly).toBe(false);
    field()!.value = "Unsent draft";
    field()!.dispatchEvent(new Event("input", { bubbles: true }));
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.waitFor(() => expect(panel.querySelector("[data-comments-composer]")).toBeNull());
    expect(field()?.value).toBe("Unsent draft");
    expect(field()?.readOnly).toBe(true);
    expect(panel.querySelector("[data-comment-thread=mine] [data-primary]")).toBeNull();
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.waitFor(() => expect(panel.querySelector("[data-comments-composer]")).not.toBeNull());
    expect(field()?.value).toBe("Unsent draft");
    expect(field()?.readOnly).toBe(false);
    expect(fetch.mock.calls.map(([, init]) => init?.method)).toEqual(["GET", "GET", "GET"]);
  } finally {
    controller.abort();
  }
});

it("shows a refused Send alongside a failed refresh and keeps the draft for Retry", async () => {
  const panel = document.body.appendChild(document.createElement("aside"));
  const controller = new AbortController();
  onTestFinished(() => { controller.abort(); panel.remove(); });
  const existing = plainComment("existing", "Earlier comment", 1);
  const page = (commentMode: "open" | "view_only") =>
    Response.json({ ...openReview, commentMode, comments: [existing], nextBeforeSeq: null });
  const fetch = vi.fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(page("open"))
    .mockResolvedValueOnce(Response.json({ error: "public_share_comments_disabled" }, { status: 403 }))
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(page("view_only"))
    .mockResolvedValueOnce(page("open"));
  mountPublicShareReviewPanel(panel, { client: createPanelClient(fetch), review: openReview,
    encrypted: false, storage: null, signal: controller.signal });
  await vi.waitFor(() => expect(panel.textContent).toContain("Earlier comment"));
  typeIn(panel, 'input[autocomplete="name"]', "Guest");
  typeIn(panel, 'textarea[aria-label="Comment"]', "My unsent comment");
  clickButton(panel, "Post");

  const refusal = "The owner turned off new comments on this link.";
  const refreshFailure = "Happier could not be reached.";
  await vi.waitFor(() => expect(panel.textContent).toContain("Try again"));
  expect(panel.textContent).toContain(refusal);
  expect(panel.textContent).toContain(refreshFailure);
  expect(panel.querySelector("form")).toBeNull();
  clickButton(panel, "Try again");
  await vi.waitFor(() => expect(panel.textContent).not.toContain(refreshFailure));
  expect(panel.textContent).toContain(refusal);
  expect(panel.querySelector("form")).toBeNull();

  document.dispatchEvent(new Event("visibilitychange"));
  await vi.waitFor(() => expect(panel.querySelector<HTMLTextAreaElement>("form textarea")?.value).toBe("My unsent comment"));
  expect(panel.textContent).not.toContain(refusal);
  expect(fetch.mock.calls.map(([, options]) => options?.method)).toEqual(["GET", "POST", "GET", "GET", "GET"]);
});

it("keeps the view-only tab read when an overlapping post fails", async () => {
  const panel = document.createElement("aside");
  const controller = new AbortController();
  const newest = createDeferred<Response>();
  const write = createDeferred<Response>();
  const existing = plainComment("existing", "Earlier comment", 1);
  const page = (commentMode: "open" | "view_only") =>
    Response.json({ ...openReview, commentMode, comments: [existing], nextBeforeSeq: null });
  onTestFinished(() => {
    controller.abort();
    newest.resolve(page("view_only"));
    write.resolve(new Response(null, { status: 503 }));
  });
  const fetch = vi.fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(page("open"))
    .mockReturnValueOnce(newest.promise)
    .mockReturnValueOnce(write.promise);
  mountPublicShareReviewPanel(panel, { client: createPanelClient(fetch), review: openReview,
    encrypted: false, storage: null, signal: controller.signal });
  await vi.waitFor(() => expect(panel.textContent).toContain("Earlier comment"));
  document.dispatchEvent(new Event("visibilitychange"));
  await vi.waitFor(() => expect(fetch.mock.calls).toHaveLength(2));
  typeIn(panel, 'input[autocomplete="name"]', "Guest");
  typeIn(panel, 'textarea[aria-label="Comment"]', "Draft for later");
  const composer = panel.querySelector<HTMLFormElement>("form")!;
  composer.dispatchEvent(new Event("submit", { cancelable: true }));
  await vi.waitFor(() => expect(fetch.mock.calls.map(([, options]) => options?.method)).toEqual(["GET", "GET", "POST"]));

  newest.resolve(page("view_only"));
  await new Promise<void>(resolve => setImmediate(resolve));
  write.resolve(new Response(null, { status: 503 }));

  await vi.waitFor(() => expect(panel.querySelector("[data-comments-composer]")).toBeNull());
  expect(panel.querySelector("[data-comment-react]")).toBeNull();
  expect(panel.textContent).toContain("Earlier comment");
  const reopened = createDeferred<Response>();
  fetch.mockReturnValueOnce(reopened.promise);
  document.dispatchEvent(new Event("visibilitychange"));
  reopened.resolve(page("open"));
  await vi.waitFor(() => expect(panel.querySelector<HTMLTextAreaElement>('textarea[aria-label="Comment"]')?.value).toBe("Draft for later"));
});
