export async function runCleanupSteps(steps: readonly (() => void | Promise<void>)[]): Promise<void> {
  let firstFailure: { error: unknown } | undefined;
  for (const step of steps) {
    try {
      await step();
    } catch (error) {
      firstFailure ??= { error };
    }
  }
  if (firstFailure) throw firstFailure.error;
}

export async function cleanupBackendRunResources(opts: {
  stopKeepAlive: () => void;
  reconnectionHandle?: { cancel: () => void } | null;
  stopMcpServer: () => void | Promise<void>;
  resetRuntime: () => Promise<void>;
  unmountUi: () => void | Promise<void>;
}): Promise<void> {
  await runCleanupSteps([
    opts.stopKeepAlive,
    () => opts.reconnectionHandle?.cancel(),
    opts.stopMcpServer,
    opts.resetRuntime,
    opts.unmountUi,
  ]);
}
