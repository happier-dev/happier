import { preservedBoundedNfcString } from '../../strings/preservedBoundedNfcString.js';

export const SourceRefSchema = preservedBoundedNfcString(256, 'Source references');
export const SourceRevisionOrEpochSchema = preservedBoundedNfcString(128, 'Source revisions');
