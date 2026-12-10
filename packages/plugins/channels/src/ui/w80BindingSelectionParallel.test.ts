// @vitest-environment jsdom
import * as React from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";

let capturedOnAction: ((verb: string, keys: readonly string[]) => void) | undefined;

vi.mock("@happier-dev/plugin-ui", () => ({
  Action: { Failure: () => null },
  List: {
    SelectionActionBar: (props: { onAction: (verb: string, keys: readonly string[]) => void }) => {
      capturedOnAction = props.onAction;
      return null;
    },
  },
  Stack: ({ children }: { children?: React.ReactNode }) => React.createElement(React.Fragment, null, children),
  Status: () => null,
  Text: () => null,
  isPluginActionConfirmationDeclined: () => false,
  projectPluginActionRejectionV1: () => ({ status: "error", message: "failed" }),
  usePluginHostApi: () => ({ confirm: async () => true }),
  usePluginTranslation: () => (_key: string, fallback?: string) => fallback ?? "",
}));

vi.mock("./useExplicitFreshRereadAfterUnknownOutcome.js", () => ({
  useExplicitFreshRereadAfterUnknownOutcome: () => () => {},
}));

import { BindingSelectionActions } from "./bindingSelectionActions.js";
import type { ChannelsBinding } from "./conversationRows.js";

describe("W80 Channels BindingSelectionActions parallel bulk update cost contract", () => {
  it("dispatches pause/resume/unlink actions concurrently across all selected bindings", async () => {
    const bindings = Array.from({ length: 6 }, (_, i) => ({
      bindingId: `b-${i}`,
      revision: i + 1,
      connectionId: "conn-1",
      enabled: true,
      deletionState: "none",
      endpoint: { kind: "direct", audience: "direct", id: `ep-${i}`, label: `Chat ${i}` },
      target: { kind: "session", sessionId: `s-${i}` },
    })) as unknown as readonly ChannelsBinding[];

    let inFlight = 0;
    let peak = 0;
    const setEnabled = vi.fn(async () => {
      inFlight += 1;
      if (inFlight > peak) peak = inFlight;
      await new Promise((resolve) => setTimeout(resolve, 20));
      inFlight -= 1;
      return { status: "success" as const };
    });

    let doneResolve!: () => void;
    const done = new Promise<void>((resolve) => {
      doneResolve = resolve;
    });
    const onRefresh = vi.fn(() => doneResolve());
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    try {
      await act(async () => {
        root.render(
          React.createElement(BindingSelectionActions, {
            bindings,
            setEnabled,
            resource: { status: "ready", refreshRevision: 1 } as never,
            onRefresh,
            onReconciled: () => {},
          }),
        );
      });
      await act(async () => {
        capturedOnAction!("pause", bindings.map((b) => b.bindingId));
        await done;
      });
    } finally {
      await act(async () => {
        root.unmount();
      });
      container.remove();
    }

    expect(setEnabled).toHaveBeenCalledTimes(6);
    expect(onRefresh).toHaveBeenCalledTimes(1);
    expect(peak).toBe(6);
  });
});
