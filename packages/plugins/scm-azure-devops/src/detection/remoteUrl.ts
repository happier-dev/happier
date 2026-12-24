// Re-export the hardened shared parser from @happier-dev/plugin-sdk. Azure DevOps
// was the original site of the hardened parser; it now lives in plugin-sdk and is
// shared by all first-party SCM hosting plugins so any future third-party SCM
// hosting plugin can opt into the same rejection policy.
export { encodeCompareRef, parseScmRemoteUrl, stripTrailingSlash } from '@happier-dev/plugin-sdk/scm';
export type { ScmTransportIdentityV1 } from '@happier-dev/plugin-sdk/scm';

/**
 * Azure's own HTTPS address names the organization in front of the host (`https://acme@dev.azure.com/…`).
 * That name is no credential and Git is signed in separately. An address with a password is left as it is.
 */
export function withoutAzureUserName(remoteUrl: string): string {
  return remoteUrl.trim().replace(/^(https:\/\/)[^/:@]+@/iu, '$1');
}
