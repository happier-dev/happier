import { isPluginError } from '../../plugins/errors.js';
import { readRecord } from '../../inputs/inputRecords.js';
import { projectActionFailureCauseV1, readActionFailureCauseV1, type ActionFailureCauseV1 } from '../actionExecutionResult.js';

/** Read the existing typed carrier, including old daemons' actionException details. */
export function readCarriedActionFailureCause(error: unknown): ActionFailureCauseV1 | undefined {
  try {
    const record: Readonly<Record<string, unknown>> = isPluginError(error) ? error.data : readRecord(error);
    if (record.failureCause !== undefined) return projectActionFailureCauseV1(record);
    // Observed on the loaded 0.2 daemon: details carries the same closed cause
    // with an actionException discriminator. No exception text enters this projection.
    const { kind, ...legacyCause } = readRecord(record.details);
    if (kind === 'actionException') {
      return readActionFailureCauseV1(legacyCause);
    }
  } catch { /* A diagnostic carrier accessor cannot replace the original Action failure. */ }
  return undefined;
}
