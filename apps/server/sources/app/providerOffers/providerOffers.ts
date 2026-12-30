import { z } from 'zod/mini';
import type { QualifiedConnectedAccountServiceRef } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import { PROVIDER_OFFER_KINDS_V1, PROVIDER_OFFER_PLATFORM_MODES_V1, type PublicProviderOfferV1 } from '@happier-dev/protocol/plans/providerOffersV1';

const httpsUrl = z.string().check(z.refine(value => {
    const url = URL.parse(value);
    return url !== null && url.protocol === 'https:' && !url.username && !url.password;
}, 'Offer URLs must be credential-free HTTPS URLs'));

export const ProviderOfferV1Schema = z.strictObject({
    pluginId: z.string().check(z.minLength(1)),
    descriptorId: z.string().check(z.minLength(1)),
    kind: z.enum(PROVIDER_OFFER_KINDS_V1),
    url: httpsUrl,
    userBenefit: z.optional(z.string()),
    audience: z.enum(['no_connected_account', 'all']),
    platformModes: z.array(z.enum(PROVIDER_OFFER_PLATFORM_MODES_V1)).check(z.minLength(1)),
    regions: z.optional(z.array(z.string().check(z.regex(/^[A-Z]{2}$/)))),
    validUntil: z.iso.datetime({ offset: true }),
    approvedAt: z.iso.datetime({ offset: true }),
    internalNote: z.optional(z.string()),
    dealTerms: z.optional(z.string()),
});

const providerOffersConfigSchema = z.strictObject({ v: z.literal(1), offers: z.array(ProviderOfferV1Schema) });
export type ProviderOfferV1 = z.infer<typeof ProviderOfferV1Schema>;

const eligiblePluginPrefixes = ['happier.machine.', 'happier.deploy.', 'happier.seo.', 'happier.voice.'];
const forbiddenProviderNames = new Set(['anthropic', 'openai', 'google', 'cursor', 'claude', 'codex', 'openrouter']);

function isAllowedProvider(pluginId: string): boolean {
    const parts = pluginId.toLowerCase().split(/[.\-_]/);
    return eligiblePluginPrefixes.some(prefix => pluginId.startsWith(prefix))
        && !parts.some(part => forbiddenProviderNames.has(part));
}

export type ProviderOfferRead = Readonly<{ ok: true; offers: readonly ProviderOfferV1[] }> | Readonly<{ ok: false; error: string }>;

export function readProviderOffers(env: NodeJS.ProcessEnv): ProviderOfferRead {
    const raw = env.HAPPIER_PROVIDER_OFFERS__CONFIG?.trim();
    if (!raw) return { ok: true, offers: [] };
    let json: unknown;
    try { json = JSON.parse(raw); } catch { return { ok: false, error: 'invalid_json' }; }
    const parsed = providerOffersConfigSchema.safeParse(json);
    if (!parsed.success) return { ok: false, error: 'invalid_offer' };
    const keys = new Set<string>();
    for (const offer of parsed.data.offers) {
        if (!isAllowedProvider(offer.pluginId)) return { ok: false, error: 'provider_not_eligible' };
        const key = `${offer.pluginId}\0${offer.descriptorId}`;
        if (keys.has(key)) return { ok: false, error: 'duplicate_offer' };
        keys.add(key);
        const approvedAt = new Date(offer.approvedAt);
        const validUntil = new Date(offer.validUntil);
        if (validUntil <= approvedAt) return { ok: false, error: 'invalid_expiry' };
    }
    return { ok: true, offers: parsed.data.offers };
}

/** Shared by the Home settings write and the request-scoped catalog reader. */
export function normalizeProviderOffersConfig(raw: string): string | null {
    return readProviderOffers({ HAPPIER_PROVIDER_OFFERS__CONFIG: raw }).ok ? raw : null;
}

export type PublicProviderOffer = Readonly<PublicProviderOfferV1>;

export async function resolveProviderOffers(offers: readonly ProviderOfferV1[], context: Readonly<{
    region: string;
    platformMode: ProviderOfferV1['platformModes'][number];
    readConnectedServices: (services: readonly QualifiedConnectedAccountServiceRef[]) => Promise<readonly QualifiedConnectedAccountServiceRef[]>;
    now: Date;
}>): Promise<PublicProviderOffer[]> {
    const eligible = offers.filter(offer => new Date(offer.approvedAt) <= context.now
        && offer.platformModes.includes(context.platformMode)
        && (!offer.regions || offer.regions.includes(context.region))
        && new Date(offer.validUntil) > context.now);
    const conditionalServices = eligible.filter(offer => offer.audience === 'no_connected_account')
        .map(offer => ({ pluginId: offer.pluginId, localId: offer.descriptorId }));
    const connectedServices = conditionalServices.length ? await context.readConnectedServices(conditionalServices) : [];

    return eligible.filter(offer => offer.audience === 'all' || !connectedServices.some(service =>
        service.pluginId === offer.pluginId && service.localId === offer.descriptorId))
        .sort((a, b) => a.pluginId.localeCompare(b.pluginId) || a.descriptorId.localeCompare(b.descriptorId))
        .map(({ pluginId, descriptorId, kind, url, userBenefit, validUntil }) => ({
            pluginId, descriptorId, kind, url, ...(userBenefit ? { userBenefit } : {}), validUntil,
        }));
}
