export type ExtensionCdpPolicyErrorCode = 'cdp_method_blocked' | 'url_scheme_blocked';

export type ExtensionCdpPolicyDecision =
  | Readonly<{ allowed: true }>
  | Readonly<{
      allowed: false;
      code: ExtensionCdpPolicyErrorCode;
      reason: string;
    }>;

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

const BLOCKED_CDP_DOMAIN_PREFIXES: readonly string[] = [
  'Browser.',
  'Target.',
  'SystemInfo.',
];

const BLOCKED_CDP_EXACT_METHODS = new Set<string>([
  'Network.getCookies',
  'Network.getAllCookies',
  'Storage.getCookies',
]);

const ALLOWED_NAVIGATION_SCHEMES = new Set<string>(['http:', 'https:']);

export function isAllowedExtensionNavigationUrl(rawUrl: string): boolean {
  if (typeof rawUrl !== 'string') return false;
  const trimmed = rawUrl.trim();
  if (!trimmed) return false;
  if (trimmed.toLowerCase() === 'about:blank') return true;
  try {
    const parsed = new URL(trimmed);
    return ALLOWED_NAVIGATION_SCHEMES.has(parsed.protocol.toLowerCase());
  } catch {
    return false;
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

function isValidCdpMethodShape(method: string): boolean {
  if (typeof method !== 'string') return false;
  const trimmed = method.trim();
  if (!trimmed || trimmed !== method) return false;
  const dotIndex = trimmed.indexOf('.');
  if (dotIndex <= 0 || dotIndex === trimmed.length - 1) return false;
  return true;
}

export function evaluateExtensionCdpPolicy(input: Readonly<{
  method: string;
  params?: Record<string, unknown>;
}>): ExtensionCdpPolicyDecision {
  const { method, params } = input;

  if (!isValidCdpMethodShape(method)) {
    return {
      allowed: false,
      code: 'cdp_method_blocked',
      reason: 'CDP method name is empty or malformed.',
    };
  }

  for (const prefix of BLOCKED_CDP_DOMAIN_PREFIXES) {
    if (method.startsWith(prefix)) {
      return {
        allowed: false,
        code: 'cdp_method_blocked',
        reason: `CDP method "${method}" is unconditionally blocked on the user-browser extension bridge.`,
      };
    }
  }

  if (BLOCKED_CDP_EXACT_METHODS.has(method)) {
    return {
      allowed: false,
      code: 'cdp_method_blocked',
      reason: `CDP method "${method}" is unconditionally blocked on the user-browser extension bridge.`,
    };
  }

  if (method === 'Page.navigate') {
    const rawUrl = params?.url;
    if (typeof rawUrl !== 'string' || !isAllowedExtensionNavigationUrl(rawUrl)) {
      return {
        allowed: false,
        code: 'url_scheme_blocked',
        reason: 'Page.navigate URL must use http:, https:, or about:blank.',
      };
    }
  }

  return { allowed: true };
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
