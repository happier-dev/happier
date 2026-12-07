// Web/Tauri runtime bootstrap chunk loaded before Router mounts.
// Keeps Unistyles configuration ahead of syncEngine and Router while moving the
// heavy sync/theme graph out of the initial web entry script (`index-*.js`).
import '../unistyles';
import '../sync/syncEngine';
