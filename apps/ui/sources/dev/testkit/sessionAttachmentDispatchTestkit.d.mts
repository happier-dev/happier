import type { Session } from '../../sync/domains/state/storageTypes.js';

export function activateUiAttachmentDispatchScope(scope: Readonly<{ serverId: string; accountId: string }>): Promise<void>;
export function seedUiAttachmentDispatchSession(session: Session): void;
