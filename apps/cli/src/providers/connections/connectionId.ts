import { randomUUID } from 'node:crypto';

/** The one maker of ids for connections this computer or its terminal creates. */
export function createProviderConnectionId(): string {
  return `pc_${randomUUID()}`;
}
