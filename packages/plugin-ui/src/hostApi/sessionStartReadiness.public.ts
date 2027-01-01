import type { ReactNode } from 'react';
import { useOptionalPluginUiPresentationHost } from '../presentationHost/context.js';

/** The Machine a Session would start on: the one this page runs on, or one chosen for the start. */
export type HostSessionStartMachine = 'page' | Readonly<{ serverId: string; machineId: string }> | null;

/** What the host's start window says about that Machine now. */
export type HostSessionStartReadiness = Readonly<{
  /** `unknown` while the host doesn't know it yet; `unavailable` for every other refusal, with its `reason`. */
  status: 'ready' | 'unknown' | 'asleep' | 'waking' | 'offline' | 'unavailable';
  machineName: string;
  /** Why, in the app's words, when that is known. */
  reason?: string;
  /** The next step for a Machine that sleeps; `starts` when the press starts it, absent when it opens a page. */
  wake?: Readonly<{ label: string; onPress(): void; starts?: true }>;
  /** The host's own way to get a computer, while this Home has no other one that could take the work. */
  addMachine?: Readonly<{ label: string; onPress(): void }>;
}>;

/**
 * Whether a Session could start on this Machine, as the start window itself decides it, before anybody presses Start.
 * `null` asks nothing; absent/older hosts return null, and the start window then says it after the press. A hook: call
 * it unconditionally from a component.
 */
export function useHostSessionStartReadiness(machine: HostSessionStartMachine): HostSessionStartReadiness | null {
  return useOptionalPluginUiPresentationHost()?.useSessionStartReadiness?.(machine) ?? null;
}

/** A Launch Profile and the explicit override for this start, if any. */
export type HostSessionStartSetup = Readonly<{
  profileId: string;
  machine: Exclude<HostSessionStartMachine, 'page'>;
}>;

export type HostSessionStartSetupBlock = Readonly<{
  code: 'secret_requirement_unsatisfied' | 'saved_secret_selection_unavailable' | 'profile_requirement_missing'
    | 'notInstalled' | 'signedOut' | 'connected_service_credential_reconnect_required';
  reason: string;
  /** A named requirement with a host-owned repair that keeps its draft inside the host. */
  inlineRepair?: Readonly<{ name: string; content: ReactNode }>;
  repair?: Readonly<{ label: string; onPress(): void }>;
}>;

const NO_SETUP_BLOCKS: readonly HostSessionStartSetupBlock[] = Object.freeze([]);

/** Known blockers only. A null setup or an older host reports none. */
export function useHostSessionStartSetupReadiness(setup: HostSessionStartSetup | null): readonly HostSessionStartSetupBlock[] {
  return useOptionalPluginUiPresentationHost()?.useSessionStartSetupReadiness?.(setup) ?? NO_SETUP_BLOCKS;
}
