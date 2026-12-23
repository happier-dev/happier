import * as React from 'react';

import type { IconName } from '@/components/ui/icons/Icon';
import type { WidgetSummaryProps } from './WidgetSummary';

/**
 * Header projection only: a mounted body lends the one quiet fact that names what it shows ("Tokens by
 * agent · last 30 days") to its nearest shared frame. The placement still decides precedence (a
 * followed group value wins), and the body never renders a second header.
 */
export const WidgetFrameBodyCaptionContext = React.createContext<
  ((caption: string | null) => void) | null
>(null);

/**
 * Heard only by a host that holds its frame's source line before the body reads (WidgetArea's `sourceHeld`): a body
 * that names nothing in this placement says so, and its frame stops reserving a line no caption will fill (fix 19).
 */
export const WidgetFrameBodyCaptionHeldContext = React.createContext<
  ((held: boolean) => void) | null
>(null);

/**
 * `null` while the body has nothing to name yet (its frame keeps the line it holds); `false` when it names nothing in
 * this placement (a Session's own page already says "This session").
 */
export function useWidgetFrameBodyCaption(caption: string | null | false): void {
  const lend = React.useContext(WidgetFrameBodyCaptionContext);
  const hold = React.useContext(WidgetFrameBodyCaptionHeldContext);
  const named = caption === false ? null : caption;
  // Before paint too: a body that names its source when it mounts would otherwise paint (and have its frame measure
  // and hold) the held line for one frame, leaving that line as blank room once the caption settles on the title line.
  React.useLayoutEffect(() => {
    lend?.(named);
    return () => lend?.(null);
  }, [named, lend]);
  const none = caption === false;
  // Before paint, so the held line never shows under a card that has no caption.
  React.useLayoutEffect(() => {
    if (!none) return;
    hold?.(false);
    return () => hold?.(true);
  }, [none, hold]);
}

/** A framed placement can take the body's admitted reading in its summary slot. */
export type WidgetSummaryReading = Pick<WidgetSummaryProps, 'figure' | 'unit' | 'sentence' | 'tone'>;
export const WidgetFrameBodySummaryContext = React.createContext<
  ((reading: WidgetSummaryReading | null) => void) | null
>(null);

/** Lend the body's headline to its frame. True when the frame shows it: the body then leaves that figure out. */
export function useWidgetFrameBodySummary(reading: WidgetSummaryReading | null): boolean {
  const lend = React.useContext(WidgetFrameBodySummaryContext);
  const { figure, unit, sentence, tone } = reading ?? {};
  React.useLayoutEffect(() => {
    if (!lend || figure === undefined) return;
    lend({ figure, unit, sentence, tone });
    return () => lend(null);
  }, [figure, unit, sentence, tone, lend]);
  return lend !== null && figure !== undefined;
}

/**
 * The same lending for the header's meta slot: a mounted body's one live fact ("1 needs you",
 * "2 working"), at the frame's end. Pass an identity-stable node: a new one re-lends it.
 */
export const WidgetFrameBodyMetaContext = React.createContext<
  ((meta: React.ReactNode) => void) | null
>(null);

export function useWidgetFrameBodyMeta(meta: React.ReactNode): void {
  const lend = React.useContext(WidgetFrameBodyMetaContext);
  React.useEffect(() => {
    lend?.(meta);
    return () => lend?.(null);
  }, [meta, lend]);
}

/**
 * The same lending for the state of what a body follows ("Offline · Last seen 4 days ago"). Only a group whose
 * header names that followed value takes it: the header says it once for every widget that follows the value, and
 * those bodies read `true` from `useWidgetFrameSubjectStateSaidAbove` and leave their own copy of that state out
 * (O2, WAVE-ACCEPT-1118D). Anywhere else nothing takes it and a body says its state itself.
 */
export type WidgetFrameSubjectState = Readonly<{
  text: string;
  /** The short form a phone header keeps beside the title ("Offline"); wider words would crowd the title out. */
  compactText?: string;
}>;
export const WidgetFrameBodySubjectStateContext = React.createContext<
  Readonly<{ lend: (state: WidgetFrameSubjectState | null) => void; saidAbove: boolean }> | null
>(null);

/** Pass an identity-stable value: a new one re-lends it. */
export function useWidgetFrameBodySubjectState(state: WidgetFrameSubjectState | null): void {
  const lend = React.useContext(WidgetFrameBodySubjectStateContext)?.lend;
  React.useEffect(() => {
    lend?.(state);
    return () => lend?.(null);
  }, [state, lend]);
}

export function useWidgetFrameSubjectStateSaidAbove(): boolean {
  return React.useContext(WidgetFrameBodySubjectStateContext)?.saidAbove === true;
}

/**
 * The same lending for the header's name: a body whose widget is named by what it shows (a Metric by its
 * metric: "CPU" with the CPU mark) lends that name and mark in place of its definition's generic ones. A name the
 * person gave the widget always wins, so a host applies this only to an unnamed instance. Without a mark the
 * definition's own mark stays. Pass an
 * identity-stable value: a new one re-lends it.
 */
export type WidgetFrameBodyIdentity = Readonly<{ title: string; mark?: IconName }>;
export const WidgetFrameBodyIdentityContext = React.createContext<
  ((identity: WidgetFrameBodyIdentity | null) => void) | null
>(null);

export function useWidgetFrameBodyIdentity(identity: WidgetFrameBodyIdentity | null): void {
  const lend = React.useContext(WidgetFrameBodyIdentityContext);
  React.useEffect(() => {
    lend?.(identity);
    return () => lend?.(null);
  }, [identity, lend]);
}

/**
 * The same lending for the footer: a mounted body names the page it comes from and opens it ("Tasks"), so the
 * frame's one footer link reads "Open Tasks" and leads to everything the glance leaves out. The frame itself
 * provides it, on every placement, and keeps a failed refresh or a pending change in that row first. Pass an
 * identity-stable value: a new one re-lends it.
 */
export type WidgetFrameBodyOpen = Readonly<{ destination: string; onPress: () => void; attention?: string }>;

/** The host’s own header action, alongside any meta supplied by the widget body. */
export const WidgetFrameHeaderActionContext = React.createContext<((action: React.ReactNode) => void) | null>(null);
export const WidgetFrameBodyOpenContext = React.createContext<
  ((open: WidgetFrameBodyOpen | null) => void) | null
>(null);

export function useWidgetFrameBodyOpen(open: WidgetFrameBodyOpen | null): void {
  const lend = React.useContext(WidgetFrameBodyOpenContext);
  React.useEffect(() => {
    lend?.(open);
    return () => lend?.(null);
  }, [open, lend]);
}

/**
 * The host's one sentence (and, when no Machine exists, its next step) about a body that cannot reach the Machine it runs on ("This operation is
 * unavailable on Studio Mac. Reconnect it or choose another machine with Run on."). The mount that
 * was refused lends how to word it now (`undefined` once the Machine answers again), and the shared
 * widget surface says it once, whichever plugin the widget is.
 */
export type WidgetFrameBodyNotice = Readonly<{
  sentence: string;
  /** No Machine exists to run it, so retrying cannot help: the way forward is adding one. */
  addMachine?: true;
  /** Machines exist but none runs this plugin: retrying cannot help, so the way forward is the plugin's own page. */
  managePluginId?: string;
}>;
export type WidgetFrameBodyNoticeSource = () => WidgetFrameBodyNotice | undefined;
export const WidgetFrameBodyNoticeContext = React.createContext<
  ((notice: WidgetFrameBodyNoticeSource | null) => void) | null
>(null);
