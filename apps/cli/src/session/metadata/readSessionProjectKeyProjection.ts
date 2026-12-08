/** Home's Session detail distinguishes an explicit empty association from an unpublished value. */
export function readSessionProjectKeyProjection(raw: Readonly<{
  projectKey?: string | null;
  projectKeyNone?: unknown;
}>): string | null | undefined {
  if (typeof raw.projectKey === 'string') return raw.projectKey;
  return raw.projectKeyNone === true ? null : undefined;
}
