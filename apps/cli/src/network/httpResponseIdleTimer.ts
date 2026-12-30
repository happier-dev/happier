/** A transport restarts this budget only when it receives response bytes. */
export function startHttpResponseIdleTimer(timeoutMs: number, onTimeout: () => void) {
  function arm() {
    const timeout = setTimeout(() => {
      timer = undefined;
      onTimeout();
    }, timeoutMs);
    timeout.unref?.();
    return timeout;
  }

  let timer: ReturnType<typeof setTimeout> | undefined = arm();
  return {
    reset() {
      if (timer === undefined) return;
      clearTimeout(timer);
      timer = arm();
    },
    stop() {
      clearTimeout(timer);
      timer = undefined;
    },
  };
}
