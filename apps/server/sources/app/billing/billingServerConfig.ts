import { defineServerConfigRegistry } from '@happier-dev/protocol/serverConfig/serverConfigEntry';
import { normalizeProviderOffersConfig } from '../providerOffers/providerOffers';

const restartBillingSetting = {
    apply: 'restart', editable: 'home', section: 'server', group: 'billing',
} as const;

export const BILLING_SERVER_CONFIG = defineServerConfigRegistry({
    HAPPIER_SUPPORTER_PAYMENT_PROMPT_ENABLED: {
        ...restartBillingSetting, editable: 'internal', type: 'boolean', sensitivity: 'plain', default: false,
        description: 'Release activation for the follow-up Supporter payment prompt after the Star ask. Off at launch.',
    },
    HAPPIER_PLANS__PROVIDER_PRODUCTS: {
        ...restartBillingSetting, editable: 'internal', type: 'string', sensitivity: 'plain',
        description: 'Deployment-only provider product and offering IDs for the canonical Cloud plans catalog.',
    },
    HAPPIER_PROVIDER_OFFERS__CONFIG: {
        type: 'string', sensitivity: 'secret', apply: 'live', editable: 'home', section: 'server', group: 'billing',
        normalizeStringValue: normalizeProviderOffersConfig,
        description: 'Versioned provider offers catalog. Omitted publishes no referral offers.',
    },
    HAPPIER_VOICE_PACKS__CONFIG: {
        type: 'string', sensitivity: 'plain', apply: 'live', editable: 'home', section: 'server', group: 'voice',
        description: 'Versioned Voice Pack catalog with minute sizes, fixed prices and Polar product ids. Omitted disables new pack checkout.',
    },
    HAPPIER_BILLING__NATIVE_REFERRAL_OFFERS: {
        ...restartBillingSetting, editable: 'internal', type: 'string', sensitivity: 'secret',
        description: 'Native first-month referral offers and separate App Store code pools for friend and earned rewards.',
    },
    REVENUECAT_WEBHOOK_AUTH: {
        ...restartBillingSetting, type: 'string', sensitivity: 'secret',
        description: 'Authorization header configured for incoming RevenueCat webhooks.',
    },
    POLAR_ACCESS_TOKEN: {
        ...restartBillingSetting, type: 'string', sensitivity: 'secret',
        description: 'Polar organization access token for reconciling purchases.',
    },
    AFFONSO_API_KEY: {
        ...restartBillingSetting, type: 'string', sensitivity: 'secret',
        description: 'Affonso program key for validating affiliate codes before checkout.',
    },
    POLAR_WEBHOOK_SECRET: {
        ...restartBillingSetting, type: 'string', sensitivity: 'secret',
        description: 'Signing secret for incoming Polar webhooks.',
    },
    POLAR_SERVER: {
        ...restartBillingSetting, type: 'enum', default: 'production', sensitivity: 'plain',
        bounds: { values: ['production', 'sandbox'] },
        description: 'Polar environment to use for billing.',
    },
});
