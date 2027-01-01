import { expect, it } from 'vitest';

// A computer's start can reach this module before the Protocol index, so this file imports nothing else first.
it('loads before the Protocol index', async () => {
  const { WorkerKeptArtifactAddressV1ProtocolSchema } = await import('./workerUpdateV1.js');
  expect(WorkerKeptArtifactAddressV1ProtocolSchema.safeParse({}).success).toBe(false);
});
