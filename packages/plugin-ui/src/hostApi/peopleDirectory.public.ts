import { useOptionalPluginUiPresentationHost } from '../presentationHost/context.js';

/** One Happier person a plugin may offer to pick: their Account, the name Happier shows, and their handle. */
export type HostPerson = Readonly<{
  accountId: string;
  name: string;
  /** The display label is a host placeholder for an Account without a name. */
  nameIsFallback?: true;
  /** Supporting identity ("@ada", "You"), kept apart from the name. */
  handle?: string;
  /** The Task's access line for this person, as currently read by the host. */
  note?: string;
  /** Choosing this person on the Task page can grant edit access. */
  gainsAccess?: true;
}>;

export type HostPeopleDirectoryRequest = Readonly<{
  /** The viewer's Home and Account; never inferred from the active tab. */
  scope: Readonly<{ serverId: string; accountId: string }>;
  /** Read only while a picker demands it; nothing is read before. */
  enabled: boolean;
  query?: string;
  /** The Task the picked person gets. `opened` counts how often the picker was opened: who can open the Task is read each time. */
  task?: Readonly<{ taskId: string; ownerAccountId: string; opened: number }>;
}>;

/** The people the viewer can name (themselves and the people they collaborate with), as the host reads them. */
export type HostPeopleDirectory = Readonly<{
  status: 'idle' | 'loading' | 'ready' | 'failed';
  people: readonly HostPerson[];
  searchable?: true;
  continuation?: Readonly<{ label: string; loading: boolean; load(): void }>;
  retry(): void;
  /** The Home's readiness reason after it refused an Ask for this Task. */
  readTaskAccessNote?(accountId: string): Promise<string | undefined>;
  /** Offer access to the person already named as Responsible, then ask them if they can open it. */
  giveTask?(accountId: string): Promise<string | null>;
  /** After applying a different assignment, restores the old recipient’s recorded access. Returns any access warning. */
  endTaskOfferAccess?(entry: Readonly<{ accountId: string; accessBefore: 'none' | 'view' }>): Promise<string | null>;
}>;

/**
 * The host's collaboration people directory (the one the share sheet uses). Absent/older hosts return null; a
 * picker then says it cannot list people. A hook: call it unconditionally from a component.
 */
export function useHostPeopleDirectory(
  request: HostPeopleDirectoryRequest,
): HostPeopleDirectory | null {
  return (
    useOptionalPluginUiPresentationHost()?.usePeopleDirectory?.(request) ?? null
  );
}
