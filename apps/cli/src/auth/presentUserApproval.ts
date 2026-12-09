import { PresentUserApprovalRequiredError } from '@happier-dev/cli-common/homeEnrollment';

/** Use stderr so commands retain their existing machine-readable stdout. */
export function presentPhoneApprovalInTerminal(link: string): void {
  console.error(new PresentUserApprovalRequiredError().message);
  console.error(link);
}
