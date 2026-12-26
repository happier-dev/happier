/** Counts the provider's own unread diagnostics during one recorded conversation. */
export function createUnreadEventReport(agent: string) {
  let counts: Map<string, number> | undefined;
  return {
    start() { counts ??= new Map(); },
    observe(type: unknown) {
      if (counts && typeof type === 'string') counts.set(type, (counts.get(type) ?? 0) + 1);
    },
    report() {
      if (!counts) return;
      if (!counts.size) console.info(`nobody reads this: ${agent}, (none), 0`);
      for (const [type, count] of counts) console.info(`nobody reads this: ${agent}, ${type}, ${count}`);
      counts = undefined;
    },
  };
}
