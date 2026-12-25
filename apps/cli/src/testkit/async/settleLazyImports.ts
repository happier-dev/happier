import { vi } from 'vitest';

/**
 * Runs what is ready under fake timers, including modules the code loads at first use. Loading reads files,
 * so advancing the fake clock alone can't finish it.
 */
export async function settleLazyImports(): Promise<void> {
  for (let round = 0; round < 3; round++) {
    await vi.advanceTimersByTimeAsync(0);
    await vi.dynamicImportSettled();
  }
  await vi.advanceTimersByTimeAsync(0);
}
