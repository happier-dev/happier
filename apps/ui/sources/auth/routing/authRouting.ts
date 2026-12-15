export function isPublicRouteForUnauthenticated(segments: string[]): boolean {
    // expo-router includes route groups like "(app)" in segments.
    const normalized = segments.filter((s) => !(s.startsWith('(') && s.endsWith(')')));

    if (normalized.length === 0) return true;
    const first = normalized[0];

    // Home (welcome / login / create account)
    if (first === 'index') return true;

    // Desktop setup/onboarding must be reachable before authentication.
    if (first === 'setup') return true;

    // Server configuration must be reachable before authentication.
    if (first === 'server') return true;
    if (first === 'settings' && normalized[1] === 'server') return true;

    // Local pet and external-source settings must work without an account.
    if (first === 'settings' && (normalized[1] === 'pets' || normalized[1] === 'external-sources')) return true;

    // Terminal connect links must be reachable before authentication so users can sign in and continue.
    if (first === 'terminal') return true;

    // Account-connect links must reach their route so signed-out users get recovery guidance.
    if (first === 'account') return true;

    // The transparent desktop pet overlay window is shell-owned and must not be redirected into setup.
    if (first === 'desktop' && normalized[1] === 'pet-overlay') return true;

    // Restore / link account flows must work unauthenticated.
    if (first === 'restore') return true;

    // OAuth return routes must be reachable before authentication so the callback can finalize.
    if (first === 'oauth') return true;

    // mTLS return routes must be reachable before authentication so the callback can finalize.
    if (first === 'mtls') return true;

    // Public share links must work unauthenticated.
    if (first === 'share') return true;

    return false;
}
