/** Account IDs admitted into local filenames and B2 object prefixes. */
export function isAccountIdForStorageKey(value: string): boolean {
  return /^c[a-z0-9]{20,31}$/.test(value)
    || /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}
