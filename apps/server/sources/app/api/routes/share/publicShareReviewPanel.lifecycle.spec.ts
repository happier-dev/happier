// @vitest-environment jsdom

import { describe, expect, it, vi } from "vitest";
import { createPublicShareReviewClient, type PublicShareGuestComment, type PublicShareReviewClient } from "./publicShareReviewClient";
import { mountPublicShareReviewPanel } from "./publicShareReviewPanel";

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
      comment("owner-reply", "Owner", "owner", "original"),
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
      const ownerReply = replies.find(reply => reply.textContent?.includes("Reply from Owner"));
      expect(ownerReply?.querySelector("[data-guest-badge]")).toBeNull();
    });
  } finally {
    controller.abort();
  }
});

it("lists who reacted by the names people signed with, and lets only the guest's own reaction go", async () => {
  // jsdom draws no top layer; the platform dialog is the only piece stood in for here.
  HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) { this.setAttribute("open", ""); };
  HTMLDialogElement.prototype.close = function (this: HTMLDialogElement) { this.dispatchEvent(new Event("close")); };
  const review = { commentMode: "open" as const, commentVisibility: "everyone" as const, sealedDiscussionKey: null, email: { mode: "hidden" as const } };
  const pill = (emoji: string, people: PublicShareGuestComment["reactions"][number]["people"]) => ({
    key: `u:${emoji}`, reaction: { kind: "unicode" as const, emoji }, count: people.length,
    mine: people.some(person => person.mine), viewerToken: people.some(person => person.mine) ? "my-token" : null, people,
  });
  const comment = (id: string, name: string, extra: Partial<PublicShareGuestComment>): PublicShareGuestComment => ({
    id, replyTo: null, mine: false, createdAt: 1, opened: { name, text: name, pin: null }, reactions: [], ...extra,
  });
  const react = vi.fn<PublicShareReviewClient["react"]>(async () => ({ ok: true, value: [] }));
  const client: PublicShareReviewClient = {
    readable: true, react,
    list: async () => ({ ok: true, value: { review, nextBeforeSeq: null, comments: [
      comment("root", "Jules Roche", { mine: true, author: "guest", guestActorId: "me", reactions: [
        pill("❤️", [{ actorId: "owner", author: "owner", mine: false }, { actorId: "ben", author: "guest", mine: false }]),
        pill("🎉", [{ actorId: "quiet", author: "guest", mine: false }, { actorId: "me", author: "guest", mine: true }]),
        // Two signed-in people share one anonymous identity and still read as two.
        pill("👀", [{ actorId: "account", author: "account", mine: false }, { actorId: "account", author: "account", mine: false }]),
      ] }),
      comment("ben-note", "Ben Li", { author: "guest", guestActorId: "ben" }),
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
    people()!.click();
    const names = () => [...panel.querySelectorAll<HTMLElement>("[data-reactor]:not([hidden]) b")].map(node => node.textContent);
    expect(names()).toEqual(["You", "Mika", "Ben Li", "Guest", "Signed-in person", "Signed-in person"]);
    panel.querySelectorAll<HTMLElement>("[role=tab]")[2]!.click();
    expect(names()).toEqual(["You", "Guest"]);
    const removable = panel.querySelectorAll<HTMLElement>("[data-reactor-glyphs] button");
    expect(removable).toHaveLength(1);
    removable[0]!.click();
    expect(react).toHaveBeenCalledWith("root", { operation: "remove", equalityToken: "my-token" });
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
        pin: { frameId: "text_quote", nodeId: `node-${idx}`, x: 0.1, y: 0.2 },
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

    const listenersAfterInitialLoad = activeAbortListeners;
    const detachedNodeRefs: WeakRef<Element>[] = [];
    const RENDERS = 40;

    const captureAndSelect = (r: number) => {
      const currentItem = panel.querySelector("[data-comment-thread]");
      if (currentItem) detachedNodeRefs.push(new WeakRef(currentItem));
      layer.selectPin(`comment-${r % comments.length}`);
    };
    for (let r = 0; r < RENDERS; r += 1) {
      captureAndSelect(r);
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
