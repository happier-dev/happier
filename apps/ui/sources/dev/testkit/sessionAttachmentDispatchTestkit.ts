import { storage } from '@/sync/domains/state/storageStore';
import type { activateUiAttachmentDispatchScope as ActivateScope, seedUiAttachmentDispatchSession as SeedSession } from './sessionAttachmentDispatchTestkit.d.mts';

export const activateUiAttachmentDispatchScope: typeof ActivateScope = async (scope) => {
    const state = storage.getState();
    state.activateProfileScope(scope);
    await state.activateSettingsScope(scope);
    state.activateSessionLocalStateScope(scope);
};

export const seedUiAttachmentDispatchSession: typeof SeedSession = (session) => {
    storage.setState({ sessions: { [session.id]: session } });
};
