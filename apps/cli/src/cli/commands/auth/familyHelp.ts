import { USAGE as API_TOKEN_USAGE } from './apiTokensHelp';
import { AUTH_DEVICES_USAGE } from './devicesHelp';
import { ACCOUNT_SECURITY_COMMAND_USAGE, ACCOUNT_SECURITY_USAGE } from './accountSecurityHelp';
import { NATIVE_EMAIL_USAGE } from './nativeEmailHelp';
import { USAGE as AUTH_SERVICE_USAGE } from './serviceHelp';
import { showAuthHelp } from './help';

export function printAuthFamilyHelp(args: readonly string[]): void {
  switch (args[1]) {
    case 'api-tokens': console.log(API_TOKEN_USAGE); return;
    case 'devices': console.log(AUTH_DEVICES_USAGE); return;
    case 'security': console.log(ACCOUNT_SECURITY_COMMAND_USAGE); return;
    case 'password': console.log(ACCOUNT_SECURITY_USAGE); return;
    case 'email':
    case 'recovery-key': console.log(NATIVE_EMAIL_USAGE); return;
    case 'service': console.log(AUTH_SERVICE_USAGE); return;
    case 'vault-recovery': console.log('Usage: happier auth vault-recovery export|import'); return;
    case 'login':
      if (args.includes('--email')) { console.log(NATIVE_EMAIL_USAGE); return; }
  }
  showAuthHelp();
}
