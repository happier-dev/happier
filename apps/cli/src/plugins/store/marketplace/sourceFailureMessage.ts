import type { RegistrySourceStatusV1 } from '@happier-dev/protocol/registries';

/** The person's reason why a marketplace source, or one listing in it, could not be read. */
export function marketplaceSourceFailureMessage(status: RegistrySourceStatusV1 | null, source: string, listing?: string): string {
  switch (status?.state) {
    // One state covers both an unreadable catalog and a listing or version it does not have.
    case 'invalid_source':
    case 'not_found': return listing === undefined ? `${source} has no readable catalog.` : `${source} has no readable listing for ${listing}.`;
    case 'unreachable': return `${source} could not be reached. Try again later.`;
    case 'rate_limited': return `${source} received too many requests. Try again ${status.retryAt === undefined ? 'in a moment'
      : `after ${new Date(status.retryAt).toLocaleTimeString()}`}.`;
    case 'auth_failed': return `${source} refused the sign-in. Check the sign-in for this marketplace source.`;
    case 'github_account_required': return `${source} needs a connected GitHub account.`;
    case 'restricted': return status.reason;
    case 'needs_machine': return `${source} can only be read by a connected computer.`;
    case 'machine_update_required': return `${source} can only be read after Happier is updated on this computer.`;
    case 'newer_format': return `${source} uses a newer format. Update Happier to read it.`;
    default: return 'The exact marketplace source facts are currently unavailable.';
  }
}
