import { isPrivateHttpHomeApplicationUrl } from '@happier-dev/protocol/auth/homeApplicationOriginV1';

export function warnAboutPrivateHomeHttp(address: string): void {
  if (isPrivateHttpHomeApplicationUrl(address)) {
    console.error("This address isn't encrypted. Others in this network could read along, including your sign-in.");
  }
}
