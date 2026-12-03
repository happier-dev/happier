import type { ActiveProjectAccountRowsSnapshot } from './projectAccountRows';

export type ProjectAccountRowsSnapshotListener = (previous: ActiveProjectAccountRowsSnapshot | null, next: ActiveProjectAccountRowsSnapshot | null) => void;
export let activeProjectAccountRowsSnapshot: ActiveProjectAccountRowsSnapshot | null = null;
const listeners = new Set<ProjectAccountRowsSnapshotListener>();
export function getActiveProjectAccountRowsSnapshot(): ActiveProjectAccountRowsSnapshot | null { return activeProjectAccountRowsSnapshot; }
export function subscribeActiveProjectAccountRowsSnapshot(listener: ProjectAccountRowsSnapshotListener): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
export function publishActiveProjectAccountRowsSnapshot(snapshot: ActiveProjectAccountRowsSnapshot | null): void {
  const previous = activeProjectAccountRowsSnapshot;
  if (snapshot === previous) return;
  activeProjectAccountRowsSnapshot = snapshot;
  for (const listener of listeners) {
    try { listener(previous, snapshot); }
    catch { /* Publication is already accepted; a consumer wake cannot roll it back. */ }
  }
}
export function withdrawActiveProjectAccountRowsSnapshot(): void { publishActiveProjectAccountRowsSnapshot(null); }
