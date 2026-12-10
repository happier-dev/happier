// Web/Tauri runtime bootstrap chunk loaded before Router mounts.
// Keeps Unistyles configuration ahead of Router while SyncEngine loads in parallel
// and starts credential-independent draft storage warmup ahead of React mount.
import '../unistyles';
import { resolveDesktopWindowContext } from '../desktop/window/isDesktopAuxiliaryWindowContext';
import { isEmbedWindowContext } from '../embed/isEmbedWindowContext';
import { markSyncRuntimeLoading } from '../sync/sync';
import { prepareSessionDraftPersistenceStorage } from '../sync/ops/sessionDrafts/sessionDraftPersistenceStorage';

markSyncRuntimeLoading();

if (!isEmbedWindowContext() && resolveDesktopWindowContext().role === 'primary') {
    // IndexedDB draft preparation has zero credential dependence and deduplicates
    // with runAppBootSequence; failures clear the in-flight slot so boot recovery still catches them.
    void prepareSessionDraftPersistenceStorage().catch(() => {});
}
