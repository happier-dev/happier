/** Marks the Deploy that starts only a preview's database, before its data is in. */
export const PREVIEW_DATA_PROVISION_REQUEST = '-provision-';

/** Such a Deploy succeeds without the app: the preview serves nothing yet. */
export function startsOnlyPreviewDatabase(receipt: Readonly<{ requestKey: string }>): boolean {
    return receipt.requestKey.includes(PREVIEW_DATA_PROVISION_REQUEST);
}
