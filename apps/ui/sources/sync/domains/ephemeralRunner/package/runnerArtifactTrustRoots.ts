import { resolveRunnerArtifactTrustRoots } from '@happier-dev/release-runtime/releaseArtifactVerification';

/**
 * Keys this app trusts to sign a Runner publication, fixed when the app was
 * built: Expo inlines this one variable at export. Only the source web builder
 * sets it (to a public key); every release and Stack UI builder blanks it, and
 * nothing a Home sends can add a key.
 */
export function readRunnerArtifactTrustedPublicKeys(): readonly string[] {
    return resolveRunnerArtifactTrustRoots(process.env.EXPO_PUBLIC_HAPPIER_SOURCE_RUNNER_PUBLIC_KEY).minisignPublicKeyFiles;
}
