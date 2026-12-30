import type { readHomeDomainConfirmedRollbackV1 } from '../../actions/homeDomainHttpBinding.js';
import type { PluginCollectionSharingErrorV1Schema } from './collectionSharingV1.js';

type OperationOutcome = 'refused' | 'failed' | 'uncertain';
export type PluginCollectionSharingRefusalDetailsV1 = ReturnType<typeof PluginCollectionSharingErrorV1Schema.parse>
  | NonNullable<ReturnType<typeof readHomeDomainConfirmedRollbackV1>>['details'];
export class PluginCollectionSharingClientErrorV1 extends Error {
  constructor(readonly code: string, readonly outcome: OperationOutcome = 'refused', readonly details?: PluginCollectionSharingRefusalDetailsV1) {
    super(code); this.name = 'PluginCollectionSharingClientError';
  }
}
