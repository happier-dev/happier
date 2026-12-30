import { z } from 'zod';
import { reloadConfiguration } from '@/configuration';
import { retainExecutionRunState } from '@/daemon/executionRunRegistry';
import { RetainedExecutionRunRecordSchema } from '../retainedState';

// Real separate process and filesystem custody. The provider launch is the
// test input; no lifecycle, parsing, process-liveness or storage logic is mocked.
reloadConfiguration();
process.on('message', (input: unknown) => {
  void (async () => {
    const { requesterWorkAttributionV1, ...state } = z.looseObject({
      requesterWorkAttributionV1: RetainedExecutionRunRecordSchema.shape.requesterWorkAttributionV1,
    }).parse(input);
    await retainExecutionRunState(RetainedExecutionRunRecordSchema.shape.state.parse(state), undefined, requesterWorkAttributionV1);
    process.send?.('retained');
  })().catch((error: unknown) => {
    process.stderr.write(String(error));
    process.exitCode = 1;
    process.disconnect?.();
  });
});
process.send?.('ready');
