// Both OpenCode versions initialize opencode.db. Different data folders may
// wait for the same first healthy server in this process.
let firstStart: Promise<void> | true | undefined;

export async function startOpenCodeServer<T>(
  signal: AbortSignal,
  start: (ready: () => void) => Promise<T>,
): Promise<T> {
  signal.throwIfAborted();
  while (firstStart && firstStart !== true) {
    const starting = firstStart;
    let onAbort: () => void = () => {};
    try {
      await new Promise<void>((resolve, reject) => {
        onAbort = () => reject(signal.reason);
        signal.addEventListener('abort', onAbort, { once: true });
        void starting.then(resolve);
      });
    } finally {
      signal.removeEventListener('abort', onAbort);
    }
    signal.throwIfAborted();
  }

  if (firstStart === true) return start(() => {});

  let finish: () => void = () => {};
  const starting = new Promise<void>(resolve => { finish = resolve; });
  firstStart = starting;
  try {
    return await start(() => {
      firstStart = true;
      finish();
    });
  } finally {
    if (firstStart === starting) {
      firstStart = undefined;
      finish();
    }
  }
}
