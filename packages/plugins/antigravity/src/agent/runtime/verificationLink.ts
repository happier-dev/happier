import type { PluginDiagnosticData } from '@happier-dev/plugin-sdk';
import type { AgentSessionRuntimeContext } from '@happier-dev/plugin-sdk/agents/runtime';
import { QuotaFetchError } from '@happier-dev/plugin-sdk/connected-accounts';

import { decodeAgyNativeCliCredential } from '../../connectedAccounts/nativeTokenFile.js';
import { awaitsAntigravityValidation, loadAntigravityEntitlement, readAntigravityValidationUrl } from '../../connectedAccounts/entitlement.js';
import { ANTIGRAVITY_NATIVE_TOKEN_FILE } from '../install/cliRuntime.js';

type VerificationLink = Readonly<{ url: string } | { url: null; reason: string }>;

const VERIFICATION_INTRO = 'Google needs to verify this Antigravity account before it can be used.';

export function projectAntigravityVerificationRequired(text: string): PluginDiagnosticData | null {
  const message = /^\u26a0 (Verification required)\.?$/iu.exec(text.trim())?.[1];
  if (!message) return null;
  return { code: 'acp_turn_failed', severity: 'error', message, details: {
    failureCause: { phase: 'turn', failureReason: 'authentication_required', providerErrorMessage: message },
  } };
}

/**
 * Google's verification link for the connected account a Session runs. The credential is the token
 * agy itself used: the declared token file in the Session's materialized profile, read through the
 * host (agy keeps it refreshed in place).
 */
async function readVerificationLink(context: AgentSessionRuntimeContext): Promise<VerificationLink> {
  const nativeHome = context.session.services.nativeHome;
  if (!nativeHome) return { url: null, reason: 'connected_profile_home_unavailable' };
  const files = await nativeHome.readFiles([ANTIGRAVITY_NATIVE_TOKEN_FILE]);
  const accessToken = decodeAgyNativeCliCredential(files[ANTIGRAVITY_NATIVE_TOKEN_FILE])?.accessToken;
  if (!accessToken) return { url: null, reason: 'connected_profile_token_unavailable' };
  let load: Record<string, unknown> | null;
  try {
    load = await loadAntigravityEntitlement(context, accessToken);
  } catch (error) {
    return { url: null, reason: error instanceof QuotaFetchError ? error.message : 'entitlement_request_aborted' };
  }
  const url = readAntigravityValidationUrl(load);
  if (url) return { url };
  return { url: null, reason: awaitsAntigravityValidation(load) ? 'validation_url_not_usable' : 'validation_not_reported' };
}

/**
 * The bare "Verification required" refusal does not include a link. With the host's
 * status consent, post the Google verification URL in the Session notice. Otherwise
 * tell the person where to verify. Log typed reasons without provider data.
 */
export function announceAntigravityVerificationLink(
  context: AgentSessionRuntimeContext,
  accountStatusConsented: boolean,
): void {
  void (async () => {
    if (!accountStatusConsented) {
      // No consent to read Google's account service: point the person at Google's own sign-in instead.
      await context.session.services.transcripts.publishSessionEvent({ type: 'message',
        message: `${VERIFICATION_INTRO} Sign in with this account in the Antigravity app or \`agy\` to complete verification, then resend your message.` });
      return;
    }
    const link = await readVerificationLink(context);
    if (link.url === null) {
      context.services.logger.warn('[antigravity] Verification link unavailable', { reason: link.reason });
      return;
    }
    await context.session.services.transcripts.publishSessionEvent({ type: 'message',
      message: `${VERIFICATION_INTRO} Verify it, then resend your message. ${link.url}` });
  })().catch((error: unknown) => {
    context.services.logger.warn('[antigravity] Verification link not shown', {
      reason: error instanceof Error ? error.name : 'unknown' });
  });
}
