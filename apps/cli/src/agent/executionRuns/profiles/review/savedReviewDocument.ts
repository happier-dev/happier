/** Private payload of a finite Review import. Review start never forwards this field. */
export function readSavedReviewDocument(input: unknown): string | undefined {
  if (!input || typeof input !== 'object' || !('savedReviewDocument' in input)) return undefined;
  return typeof input.savedReviewDocument === 'string' ? input.savedReviewDocument : undefined;
}
