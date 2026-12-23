/**
 * Public legal destinations.
 *
 * One owner per URL: these are quoted in more than one settings surface, and two
 * hardcoded copies of a legal address is how one of them silently goes stale.
 */
export const HAPPIER_PRIVACY_POLICY_URL = 'https://docs.happier.dev/legal/privacy';
export const HAPPIER_TERMS_URL = 'https://docs.happier.dev/legal/terms';
/** The Terms' Teams section: what sharing a credential with a Team confirms. */
export const HAPPIER_TEAM_SHARING_TERMS_URL = `${HAPPIER_TERMS_URL}#610-teams`;
/** Paid plans and subscriptions: renewal, cancellation and refunds. */
export const HAPPIER_TERMS_OF_SALE_URL = 'https://docs.happier.dev/legal/terms-of-sale';
/** Apple's standard licensed-application EULA, which governs App Store purchases. */
export const APPLE_STANDARD_EULA_URL = 'https://www.apple.com/legal/internet-services/itunes/dev/stdeula/';
