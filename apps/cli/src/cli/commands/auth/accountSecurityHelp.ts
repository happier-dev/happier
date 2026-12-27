export const ACCOUNT_SECURITY_COMMAND_USAGE = 'Usage: happier auth security get [--json] | happier auth security connect-certificate|replace-certificate|disconnect-certificate [--yes] [--json]';


export const ACCOUNT_EMAIL_CHANGE_REQUEST_HELP =
  'happier auth email change-request --email <new-email> [--json]   Request a verification link for the new address.';

export const ACCOUNT_SECURITY_USAGE =
  'Usage: happier auth password enroll|change|remove [--json]\n'
  + 'Approve and finish password requests in the signed-in Happier app Inbox.\n'
  + ACCOUNT_EMAIL_CHANGE_REQUEST_HELP;
