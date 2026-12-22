export type ExtensionCdpPolicyErrorCode = 'cdp_method_blocked' | 'url_scheme_blocked';

export type ExtensionCdpPolicyDecision =
  | Readonly<{ allowed: true }>
  | Readonly<{
      allowed: false;
      code: ExtensionCdpPolicyErrorCode;
      reason: string;
    }>;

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

export function isAllowedExtensionNavigationUrl(rawUrl: unknown): boolean {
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

function isValidCdpMethodShape(method: unknown): method is string {
  if (typeof method !== 'string') return false;
  if (/\s/.test(method)) return false;
  const dotIndex = method.indexOf('.');
  if (dotIndex <= 0 || dotIndex === method.length - 1) return false;
  return true;
}

export function evaluateExtensionCdpPolicy(input: Readonly<{
  method: unknown;
  params?: unknown;
}>): ExtensionCdpPolicyDecision {
  const { method, params } = input;

  if (!isValidCdpMethodShape(method)) {
    return {
      allowed: false,
      code: 'cdp_method_blocked',
      reason: 'CDP method name is empty or malformed.',
    };
  }

  if (BLOCKED_CDP_EXACT_METHODS.has(method) || BLOCKED_CDP_DOMAIN_PREFIXES.some(prefix => method.startsWith(prefix))) {
    return {
      allowed: false,
      code: 'cdp_method_blocked',
      reason: `CDP method "${method}" is unconditionally blocked on the user-browser extension bridge.`,
    };
  }

  if (method === 'Page.navigate') {
    const rawUrl = params && typeof params === 'object' && 'url' in params ? params.url : undefined;
    if (!isAllowedExtensionNavigationUrl(rawUrl)) {
      return {
        allowed: false,
        code: 'url_scheme_blocked',
        reason: 'Page.navigate URL must use http:, https:, or about:blank.',
      };
    }
  }

  return { allowed: true };
}
