import {
  evaluateExtensionCdpPolicy,
  isAllowedExtensionNavigationUrl,
  type ExtensionCdpPolicyErrorCode,
} from '@happier-dev/protocol/browser/policy/extensionCdpPolicy';

export class CdpPolicyViolationError extends Error {
  readonly code: ExtensionCdpPolicyErrorCode;
  readonly method?: string;
  readonly url?: string;

  constructor(
    code: ExtensionCdpPolicyErrorCode,
    message: string,
    details?: Readonly<{ method?: string; url?: string }>,
  ) {
    super(message);
    this.name = 'CdpPolicyViolationError';
    this.code = code;
    this.method = details?.method;
    this.url = details?.url;
  }
}

export function assertAllowedExtensionNavigationUrl(rawUrl: string): void {
  if (!isAllowedExtensionNavigationUrl(rawUrl)) {
    throw new CdpPolicyViolationError(
      'url_scheme_blocked',
      `Navigation URL is not allowed by browser extension policy (only http:, https:, and about:blank are permitted).`,
      { url: typeof rawUrl === 'string' ? rawUrl : String(rawUrl) },
    );
  }
}

export function assertExtensionCdpCommandAllowed(input: Readonly<{
  method: string;
  params?: Record<string, unknown>;
}>): void {
  const decision = evaluateExtensionCdpPolicy(input);
  if (!decision.allowed) {
    throw new CdpPolicyViolationError(decision.code, decision.reason, {
      method: input.method,
      ...(typeof input.params?.url === 'string' ? { url: input.params.url } : {}),
    });
  }
}
