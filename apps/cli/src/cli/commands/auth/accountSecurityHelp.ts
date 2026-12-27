export const ACCOUNT_SECURITY_COMMAND_USAGE = 'Usage: happier auth security get [--json] | happier auth security connect-certificate|replace-certificate|disconnect-certificate [--yes] [--json]';


export const ACCOUNT_EMAIL_CHANGE_REQUEST_HELP =
  'happier auth email change-request --email <new-email> [--yes] [--json]   Send a verification link to the new address. Approve the change in the signed-in Happier app under Account Security.';

export const ACCOUNT_SECURITY_USAGE =
  'Usage: happier auth password enroll|change|remove [--json]\n'
  + 'Approve and finish password requests in the signed-in Happier app Inbox.\n'
  + ACCOUNT_EMAIL_CHANGE_REQUEST_HELP;
