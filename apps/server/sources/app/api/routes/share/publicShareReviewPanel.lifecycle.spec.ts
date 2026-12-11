// @vitest-environment jsdom

import { describe, expect, it } from "vitest";
import type { PublicShareGuestComment, PublicShareReviewClient } from "./publicShareReviewClient";
import { mountPublicShareReviewPanel } from "./publicShareReviewPanel";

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
