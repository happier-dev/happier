import { createHomeAdministrationRead } from '@/sync/engine/home/governance/homeAdministrationReads';
import { readHomeCompute } from '@/sync/ops/home/homeComputeOperations';

/** The providers a Home makes cloud computers with, their use this month and who may use them, as its owner manages them. */
export const homeComputeRead = createHomeAdministrationRead(({ scope, signal }) => readHomeCompute({ scope, signal }));
