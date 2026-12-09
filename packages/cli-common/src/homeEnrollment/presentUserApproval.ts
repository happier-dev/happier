const PRESENT_USER_REQUIRED = 'present_user_required';

export class PresentUserApprovalRequiredError extends Error {
  readonly code = PRESENT_USER_REQUIRED;

  constructor() {
    super('This sign-in needs a person to approve it. Approve on your phone, or if this Machine has Restricted access, set it to Full in the app.');
    this.name = 'PresentUserApprovalRequiredError';
  }
}

export function isPresentUserApprovalRefusal(status: number | null, body: unknown): boolean {
  return status === 403 && body !== null && typeof body === 'object'
    && !Array.isArray(body) && 'error' in body && body.error === PRESENT_USER_REQUIRED;
}
