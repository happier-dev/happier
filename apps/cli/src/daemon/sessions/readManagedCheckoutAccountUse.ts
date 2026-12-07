/** A complete active Account inventory is required before retiring a checkout. */
export async function readManagedCheckoutAccountUse(input: Readonly<{
  sessionId: string;
  machineId: string;
  managedId?: string;
  readManagedId?(sessionId: string): Promise<string | null>;
  fetchPage(cursor?: string): Promise<Readonly<{
    sessions: readonly Readonly<{ id: string; computerMachineBinding?: Readonly<{ machineId: string }> | null }>[];
    hasNext: boolean;
    nextCursor?: string | null;
    membershipUnavailableReason?: string;
  }>>;
}>): Promise<boolean> {
  let cursor: string | undefined;
  const seen = new Set<string>();
  try {
    for (;;) {
      const page = await input.fetchPage(cursor);
      if (page.membershipUnavailableReason) return true;
      for (const session of page.sessions) {
        if (session.id === input.sessionId) continue;
        if (!session.computerMachineBinding) return true;
        if (session.computerMachineBinding.machineId !== input.machineId) continue;
        if (!input.managedId || !input.readManagedId) return true;
        const otherManagedId = await input.readManagedId(session.id);
        if (!otherManagedId || otherManagedId === input.managedId) return true;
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
