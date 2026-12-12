/** Run one pass at a time. Wakes during that pass share one fresh follow-up. */
export function createCoalescedAsyncPass<T>(execute: () => Promise<T>) {
  let active: Promise<T> | null = null;
  let trailing: Promise<T> | null = null;

  const start = () => {
    const pass = Promise.resolve().then(execute);
    active = pass;
    const finish = () => { active = null; };
    void pass.then(finish, finish);
    return pass;
  };

  const trigger = (): Promise<T> => {
    if (trailing) return trailing;
    if (!active) return start();
    const startTrailing = () => {
      trailing = null;
      return start();
    };
    // A failed pass still releases the owner to service later wakes.
    trailing = active.then(startTrailing, startTrailing);
    return trailing;
  };

  return {
    trigger,
    async waitForIdle(): Promise<void> {
      while (trailing || active) {
        await (trailing ?? active)?.catch(() => {});
      }
    },
  };
}
