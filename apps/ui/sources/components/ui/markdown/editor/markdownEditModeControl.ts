import * as React from 'react';
import type { HappierMarkdownEditorModeControl } from '@happier-dev/plugin-ui/presentation';

import type { MarkdownRichIneligibleReason } from './core/eligibility/markdownRichEligibility';
import type { MarkdownEditMode } from './markdownEditorTypes';

/**
 * What a Rich / Raw toggle placed away from its editor shows and does: the editor's own mode state
 * (`useMarkdownEditMode`), published through the author's control object. There is no second mode state:
 * the toggle reads this projection and its press calls the editor's own `onToggle`.
 */
export type MarkdownEditModeControlState = Readonly<{
  mode: MarkdownEditMode;
  richEligible: boolean;
  richDisabledReason?: MarkdownRichIneligibleReason;
  onChange: (mode: MarkdownEditMode) => void;
}>;

type Channel = {
  state: MarkdownEditModeControlState | null;
  readonly listeners: Set<() => void>;
};

const channels = new WeakMap<HappierMarkdownEditorModeControl, Channel>();

function channelOf(control: HappierMarkdownEditorModeControl): Channel {
  let channel = channels.get(control);
  if (!channel) {
    channel = { state: null, listeners: new Set() };
    channels.set(control, channel);
  }
  return channel;
}

function publish(
  control: HappierMarkdownEditorModeControl,
  state: MarkdownEditModeControlState | null,
): void {
  const channel = channelOf(control);
  if (channel.state === state) return;
  channel.state = state;
  for (const listener of channel.listeners) listener();
}

/** The editor publishes its mode while it offers the choice, and withdraws it when it unmounts or stops offering it. */
export function usePublishMarkdownEditModeControl(
  control: HappierMarkdownEditorModeControl | undefined,
  state: MarkdownEditModeControlState | null,
): void {
  React.useLayoutEffect(() => {
    if (!control) return;
    publish(control, state);
  }, [control, state]);
  React.useLayoutEffect(() => {
    if (!control) return;
    return () => publish(control, null);
  }, [control]);
}

/** The toggle's read of the editor's published mode; `null` while no editor offers the choice. */
export function useMarkdownEditModeControlState(
  control: HappierMarkdownEditorModeControl,
): MarkdownEditModeControlState | null {
  const channel = channelOf(control);
  const subscribe = React.useCallback(
    (listener: () => void) => {
      channel.listeners.add(listener);
      return () => {
        channel.listeners.delete(listener);
      };
    },
    [channel],
  );
  return React.useSyncExternalStore(
    subscribe,
    () => channel.state,
    () => channel.state,
  );
}
