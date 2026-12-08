import { readActionFailureCauseV1 } from './actionExecutionResult.js';

/** A failed optional catalog is not an authoritative empty inventory. */
export class ActionCatalogUnavailableError extends Error {
  readonly code = 'catalog_unavailable';
  readonly failureCause = readActionFailureCauseV1({ phase: 'dispatch', errorClass: 'Error',
    errorCode: this.code, httpStatus: null });
  constructor() { super('catalog_unavailable'); }
}
