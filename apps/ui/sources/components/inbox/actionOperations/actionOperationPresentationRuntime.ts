import type { QualifiedActionOperation } from '@/sync/domains/actionOperations/qualifiedActionOperation';

import { actionOperationPresentationCoordinator } from './openActionOperationDetail';

export { actionOperationPresentationCoordinator };

export function openActionOperation(operation: QualifiedActionOperation): void {
    actionOperationPresentationCoordinator.open(operation);
}
