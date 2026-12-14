import type { createProcessOwnershipRuntime } from './processOwnershipRuntime';

type OwnedProcessRead = Extract<Awaited<ReturnType<ReturnType<typeof createProcessOwnershipRuntime>['readOwners']>>, { status: 'ok' }>;

export function createProcessOwnershipReadFixture(
  read: Omit<OwnedProcessRead, 'status' | 'processBirthClock'>,
  processBirthClock: OwnedProcessRead['processBirthClock'],
): OwnedProcessRead {
  return { ...read, status: 'ok', processBirthClock };
}
