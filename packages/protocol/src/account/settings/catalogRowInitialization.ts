export type CatalogRowInitializationReceiptV1 =
  | Readonly<{ status: 'updated'; revision: number }>
  | Readonly<{ status: string }>;

export type CatalogRowInitializationOutcomeV1<TReceipt extends CatalogRowInitializationReceiptV1, TReady, TRead> =
  | Readonly<{ status: 'initialized'; value: TReady; receipt: Extract<TReceipt, { status: 'updated' }> }>
  | Readonly<{ status: 'reread'; value: TRead; receipt?: TReceipt; threw: boolean }>;

/**
 * Commit one absent catalog row and settle its authority without re-reading an acknowledged write.
 * Only conflict, refusal, or transport uncertainty triggers a winner readback.
 */
export async function resolveCatalogRowInitializationV1<
  TReceipt extends CatalogRowInitializationReceiptV1,
  TReady,
  TRead,
>(input: Readonly<{
  initialize(): Promise<TReceipt>;
  onUpdated(revision: number): TReady;
  reread(): Promise<TRead>;
  isAborted?(): boolean;
  onAborted?(): TRead;
  onSettingsConflict?(): TRead;
}>): Promise<CatalogRowInitializationOutcomeV1<TReceipt, TReady, TRead>> {
  let receipt: TReceipt | undefined;
  let threw = false;
  try {
    receipt = await input.initialize();
  } catch {
    threw = true;
  }
  if (input.isAborted?.()) {
    return { status: 'reread', value: input.onAborted ? input.onAborted() : await input.reread(), receipt, threw };
  }
  if (!threw && receipt?.status === 'updated' && 'revision' in receipt && typeof receipt.revision === 'number') {
    return {
      status: 'initialized',
      value: input.onUpdated(receipt.revision),
      receipt: receipt as Extract<TReceipt, { status: 'updated' }>,
    };
  }
  if (!threw && receipt?.status === 'settings-conflict' && input.onSettingsConflict) {
    return { status: 'reread', value: input.onSettingsConflict(), receipt, threw: false };
  }
  return { status: 'reread', value: await input.reread(), receipt, threw };
}
