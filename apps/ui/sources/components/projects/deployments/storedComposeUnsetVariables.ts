import { parseDocument } from 'yaml';
import { composeSourceVariables } from '@happier-dev/deployments';

/** Compose sets these itself, so they are never missing (the deploy review leaves them out too). */
const SET_BY_COMPOSE: ReadonlySet<string> = new Set(['PWD', 'COMPOSE_PROJECT_NAME']);

/**
 * The names a stored Compose document takes from Variables without saying what happens when they have no value: the
 * names the deploy review reports as having none. A document that doesn't parse names nothing; the review says why.
 */
export function readStoredComposeUnsetVariables(document: string, taken: ReadonlySet<string>): readonly string[] {
  const parsed = parseDocument(document, { merge: true });
  if (parsed.errors.length > 0) return [];
  const model: unknown = parsed.toJS();
  if (!model || typeof model !== 'object' || Array.isArray(model)) return [];
  return composeSourceVariables(model as Readonly<Record<string, unknown>>).withoutDefault.filter(name => !taken.has(name) && !SET_BY_COMPOSE.has(name));
}
