import type { DeploymentNewDefinitionKind } from '@/components/projects/deployments/deploymentNavigation';

export type NewAppSessionDraftDoor =
  | Readonly<{ kind: 'definition'; definitionKind: DeploymentNewDefinitionKind }>
  | Readonly<{ kind: 'catalog' }>
  | Readonly<{ kind: 'describe' }>
  | Readonly<{ kind: 'catalogApp'; app: Readonly<{ sourceId: string; itemId: string }> }>;

export type NewAppSessionDraft = Readonly<{
  query: string;
  codeSource: Readonly<{ id: string; name: string | null }> | null;
  door: NewAppSessionDraftDoor | null;
}>;

/**
 * In-memory per-app-session draft store for Deploy an app (deploy-flow-final-1203 ac-reopen).
 * Scoped by `${serverId}:${accountId}` and never persisted to Account.settings or server storage.
 */
const sessionDrafts = new Map<string, NewAppSessionDraft>();

export function hasNewAppSessionDraftContent(draft: NewAppSessionDraft): boolean {
  return draft.query.trim().length > 0 || draft.codeSource !== null || draft.door !== null;
}

export function readNewAppSessionDraft(scopeKey: string): NewAppSessionDraft | null {
  return sessionDrafts.get(scopeKey) ?? null;
}

export function writeNewAppSessionDraft(scopeKey: string, draft: NewAppSessionDraft | null): void {
  if (!draft || !hasNewAppSessionDraftContent(draft)) {
    sessionDrafts.delete(scopeKey);
    return;
  }
  sessionDrafts.set(scopeKey, draft);
}

export function resetNewAppSessionDraft(scopeKey?: string): void {
  if (scopeKey === undefined) {
    sessionDrafts.clear();
    return;
  }
  sessionDrafts.delete(scopeKey);
}
