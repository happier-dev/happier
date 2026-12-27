
export const NATIVE_EMAIL_USAGE = [
  'Usage:',
  '  happier auth email login --email <email> --password <password> [--invitation-token <token>] [--yes] [--json]',
  '  happier auth email provision --email <email> --password <password> --mode plain|e2ee --verification-token <token> [--invitation-token <token>] [--accept-terms] [--yes] [--json]',
  '  happier auth email provision --email <email> [--json]   (requests mailbox verification; no Account is created yet)',
  '  happier auth email connect [--json]   (requests password enrollment in the App Inbox)',
  '  happier auth email verify-request --email <email> [--json]',
  '  happier auth email reset-request --email <email> [--json]',
  '  happier auth email reset-submit --token <bearer> --new-password <password> [--json]',
  '  happier auth email change-request --email <new-email> [--yes] [--json]   Approve and finish in the signed-in Happier app under Account Security',
  '  happier auth email change-complete --verification-token <token> [--json]   Approve and finish in the signed-in Happier app under Account Security',
  '  happier auth recovery-key validate --key <recovery-key> [--json]',
  '  happier auth recovery-key login --key <recovery-key> [--yes] [--json]',
].join('\n');

