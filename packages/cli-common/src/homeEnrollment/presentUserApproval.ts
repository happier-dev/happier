const PRESENT_USER_REQUIRED = 'present_user_required';

export class PresentUserApprovalRequiredError extends Error {
  readonly code = PRESENT_USER_REQUIRED;

  constructor() {
    super("This sign-in needs you to approve it. Open the link below or scan the code with the Happier app on your phone. Restricted Machines can't approve sign-ins themselves.");
    this.name = 'PresentUserApprovalRequiredError';
  }
}

export function isPresentUserApprovalRefusal(status: number | null, body: unknown): boolean {
  return status === 403 && body !== null && typeof body === 'object'
    && !Array.isArray(body) && 'error' in body && body.error === PRESENT_USER_REQUIRED;
}
