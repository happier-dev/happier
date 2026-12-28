
import { ACCOUNT_EMAIL_CHANGE_REQUEST_HELP } from './accountSecurityHelp';

export const NATIVE_EMAIL_USAGE = [
  'Usage:',
  '  happier auth email login --email <email> --password <password> [--invitation-token <token>] [--yes] [--json]',
  '  happier auth email provision --email <email> --password <password> --verification-token <token> [--mode plain|e2ee] [--invitation-token <token>] [--accept-terms] [--yes] [--json]   Without --mode, asks when the Home allows both kinds of account; without a terminal, uses the kind the Home recommends',
  '  happier auth email provision --email <email> [--json]   (requests mailbox verification; no Account is created yet)',
  '  happier auth email connect [--json]   (requests password enrollment in the App Inbox)',
  '  happier auth email verify-request --email <email> [--json]',
  '  happier auth email reset-request --email <email> [--json]',
  '  happier auth email reset-submit --token <bearer> --new-password <password> [--json]',
  `  ${ACCOUNT_EMAIL_CHANGE_REQUEST_HELP}`,
  '  happier auth email change-complete --verification-token <token> [--json]   Approve and finish in the signed-in Happier app under Account Security',
  '  happier auth recovery-key validate --key <recovery-key> [--json]',
  '  happier auth recovery-key login --key <recovery-key> [--yes] [--json]',
].join('\n');

