import type { createBoundUiConnectedAccountBroker } from './connectedAccountBroker';

type PressInput = Parameters<ReturnType<typeof createBoundUiConnectedAccountBroker>['press']>[1];
type PressRequest<T extends PressInput> = T;

// @ts-expect-error A sealed result requires the caller to supply an operation ID.
export type RejectSealedPressWithoutOperationId = PressRequest<Pick<PressInput, 'actionId' | 'input'> & { sealResult: true }>;
