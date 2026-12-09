import type { SessionListQueryV1 } from '@happier-dev/protocol';

export function createManagedCheckoutOccupancyQuery(cursor?: string, workspaceId?: string): SessionListQueryV1 {
  return {
    v: 1, storage: 'active', includeInactive: true, scope: 'all_accessible', attention: 'any',
    audiences: { include: [], exclude: [] }, tagIds: { include: [], exclude: [] },
    includeAttention: false, ...(cursor ? { cursor } : {}), ...(workspaceId ? { workspaceId } : {}),
  };
}

type ActiveSession = Readonly<{ id: string; workspaceId?: string | null; computerMachineBinding?: Readonly<{ machineId: string }> | null }>;
type ActiveSessionPage = Readonly<{
  sessions: readonly ActiveSession[];
  hasNext: boolean;
  nextCursor?: string | null;
  membershipUnavailableReason?: string;
}>;
type ActiveSessionUse = Readonly<{ id: string; managedId: string | null }>;

/** One reconnect pass owns these completed Account snapshots; archive wakes use fresh reads. */
export type ManagedCheckoutAccountUsePass = Map<string, Promise<readonly ActiveSessionUse[] | null>>;

export function createManagedCheckoutAccountUsePass(): ManagedCheckoutAccountUsePass {
  return new Map();
}

/** The Home selects exact-or-null before pagination. A null/omitted row needs the broad legacy proof. */
async function readExactCheckoutUse(input: Readonly<{
  sessionId: string;
  workspaceId: string;
  fetchExactPage(cursor?: string): Promise<ActiveSessionPage>;
}>): Promise<boolean | null> {
  let cursor: string | undefined;
  const seen = new Set<string>();
  try {
    for (;;) {
      const page = await input.fetchExactPage(cursor);
      if (page.membershipUnavailableReason) return null;
      for (const session of page.sessions) {
        if (session.workspaceId !== input.workspaceId) return null;
        if (session.id !== input.sessionId) return true;
      }
      if (!page.hasNext) return false;
      if (!page.nextCursor || seen.has(page.nextCursor)) return null;
      cursor = page.nextCursor;
      seen.add(cursor);
    }
  } catch {
    // Older strict Homes refuse the new selector; the broad owner remains safe.
    return null;
  }
}

const READ_MANAGED_ID_CONCURRENCY = 8;

async function readCompleteAccountUse(input: Readonly<{
  machineId: string;
  readManagedId?: (sessionId: string) => Promise<string | null>;
  fetchPage(cursor?: string): Promise<ActiveSessionPage>;
}>): Promise<readonly ActiveSessionUse[] | null> {
  let cursor: string | undefined;
  const seen = new Set<string>();
  const uses: ActiveSessionUse[] = [];
  try {
    for (;;) {
      const page = await input.fetchPage(cursor);
      if (page.membershipUnavailableReason) return null;
      const toProbe: string[] = [];
      for (const session of page.sessions) {
        if (!session.computerMachineBinding) uses.push({ id: session.id, managedId: null });
        else if (session.computerMachineBinding.machineId === input.machineId) {
          if (input.readManagedId) toProbe.push(session.id);
          else uses.push({ id: session.id, managedId: null });
        }
      }
      if (toProbe.length > 0 && input.readManagedId) {
        const readManagedId = input.readManagedId;
        const resolved = new Array<ActiveSessionUse>(toProbe.length);
        let nextIndex = 0;
        const workerCount = Math.min(READ_MANAGED_ID_CONCURRENCY, toProbe.length);
        await Promise.all(Array.from({ length: workerCount }, async () => {
          for (;;) {
            const index = nextIndex++;
            if (index >= toProbe.length) return;
            const id = toProbe[index]!;
            resolved[index] = { id, managedId: await readManagedId(id) };
          }
        }));
        uses.push(...resolved);
      }
      if (!page.hasNext) return uses;
      if (!page.nextCursor || seen.has(page.nextCursor)) return null;
      cursor = page.nextCursor;
      seen.add(cursor);
    }
  } catch {
    return null;
  }
}

/** A complete active Account inventory is required before retiring a checkout. */
export async function readManagedCheckoutAccountUse(input: Readonly<{
  sessionId: string;
  machineId: string;
  managedId?: string;
  /** Exact accepted checkout ref, never a Project key or parent Workspace. */
  workspaceId?: string;
  readManagedId?(sessionId: string): Promise<string | null>;
  fetchPage(cursor?: string): Promise<ActiveSessionPage>;
  fetchExactPage?(cursor?: string): Promise<ActiveSessionPage>;
  /** Exact requester Home/account/token scope; never share a partial-visibility result. */
  scopeKey?: string;
  pass?: ManagedCheckoutAccountUsePass;
}>): Promise<boolean> {
  if (input.workspaceId && input.fetchExactPage) {
    const exact = await readExactCheckoutUse({ sessionId: input.sessionId, workspaceId: input.workspaceId,
      fetchExactPage: input.fetchExactPage });
    if (exact !== null) return exact;
  }
  if (input.pass) {
    if (!input.scopeKey) return true;
    let completed = input.pass.get(input.scopeKey);
    if (!completed) {
      completed = readCompleteAccountUse(input);
      input.pass.set(input.scopeKey, completed);
    }
    const uses = await completed;
    return uses === null || uses.some(use => use.id !== input.sessionId
      && (!input.managedId || !use.managedId || use.managedId === input.managedId));
  }
  let cursor: string | undefined;
  const seen = new Set<string>();
  try {
    for (;;) {
      const page = await input.fetchPage(cursor);
      if (page.membershipUnavailableReason) return true;
      const toProbe: string[] = [];
      for (const session of page.sessions) {
        if (session.id === input.sessionId) continue;
        if (!session.computerMachineBinding) return true;
        if (session.computerMachineBinding.machineId !== input.machineId) continue;
        if (!input.managedId || !input.readManagedId) return true;
        toProbe.push(session.id);
      }
      if (toProbe.length > 0 && input.readManagedId) {
        const readManagedId = input.readManagedId;
        let nextIndex = 0;
        let matched = false;
        const workerCount = Math.min(READ_MANAGED_ID_CONCURRENCY, toProbe.length);
        await Promise.all(Array.from({ length: workerCount }, async () => {
          for (;;) {
            if (matched) return;
            const index = nextIndex++;
            if (index >= toProbe.length) return;
            const otherManagedId = await readManagedId(toProbe[index]!);
            if (!otherManagedId || otherManagedId === input.managedId) {
              matched = true;
              return;
            }
          }
        }));
        if (matched) return true;
      }
      if (!page.hasNext) return false;
      if (!page.nextCursor || seen.has(page.nextCursor)) return true;
      cursor = page.nextCursor;
      seen.add(cursor);
    }
  } catch {
    return true;
  }
}
