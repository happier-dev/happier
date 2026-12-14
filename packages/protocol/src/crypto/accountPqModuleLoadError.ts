/** A PQ primitive import rejected before its implementation could be used. */
export class AccountPqModuleLoadError extends Error {
  readonly code = 'account_pq_module_load_failed';

  constructor() {
    super('Account post-quantum module could not load');
    this.name = 'AccountPqModuleLoadError';
  }
}
