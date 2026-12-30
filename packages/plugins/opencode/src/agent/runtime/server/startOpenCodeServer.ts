import { isPluginError } from '@happier-dev/plugin-sdk';

import { asRecord } from './openCodeParsing.js';

/**
 * OpenCode servers started at the same moment set up one shared database, and all
 * but one can end before they are ready. By then it exists, so one more start is enough.
 */
export async function startOpenCodeServer<T>(signal: AbortSignal, start: () => Promise<T>): Promise<T> {
  try {
    return await start();
  } catch (error) {
    if (signal.aborted || !endedBeforeReady(error)) throw error;
    return await start();
  }
}

function endedBeforeReady(error: unknown): boolean {
  if (!isPluginError(error)) return false;
  const failure = asRecord(asRecord(error.details)?.establishmentFailure);
  return failure?.cause === 'process_exited' && failure.afterReady !== true;
}
