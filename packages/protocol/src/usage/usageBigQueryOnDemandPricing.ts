import { usageMoneyFromNumber } from './usageMoney.js';

// USD list price per TiB of BigQuery on-demand query analysis by job location.
// https://cloud.google.com/bigquery/pricing#on_demand_pricing (read 2026-12-18).
// Estimates use the list price before the billing account's free tier or discounts.
const USD_PER_TIB: Readonly<Record<string, number>> = {
    'africa-south1': 7.50,
    'asia-east1': 7.1875,
    'asia-east2': 8.75,
    'asia-northeast1': 7.50,
    'asia-northeast2': 7.50,
    'asia-northeast3': 7.50,
    'asia-south1': 7.50,
    'asia-south2': 7.50,
    'asia-southeast1': 8.4375,
    'asia-southeast2': 7.50,
    'asia-southeast3': 7.50,
    'asia-southeast4': 6.5625,
    'australia-southeast1': 8.125,
    'australia-southeast2': 8.125,
    'eu': 6.25,
    'europe-central2': 8.125,
    'europe-north1': 7.50,
    'europe-north2': 6.5625,
    'europe-southwest1': 7.8125,
    'europe-west1': 7.50,
    'europe-west10': 9.625,
    'europe-west12': 8.0625,
    'europe-west2': 7.8125,
    'europe-west3': 8.125,
    'europe-west4': 7.50,
    'europe-west6': 8.75,
    'europe-west8': 7.8125,
    'europe-west9': 7.8125,
    'me-central1': 7.59375,
    'me-central2': 10.00,
    'me-west1': 7.50,
    'northamerica-northeast1': 6.5625,
    'northamerica-northeast2': 6.5625,
    'northamerica-south1': 6.8125,
    'southamerica-east1': 11.25,
    'southamerica-west1': 8.9375,
    'us': 6.25,
    'us-central1': 6.25,
    'us-east1': 6.25,
    'us-east4': 6.25,
    'us-east5': 6.25,
    'us-east7': 6.25,
    'us-south1': 7.50,
    'us-west1': 6.25,
    'us-west2': 8.4375,
    'us-west3': 8.4375,
    'us-west4': 6.25,
    'us-west8': 6.25,
};

export function readBigQueryOnDemandUsdPerTiB(location: string): number | undefined {
    const region = location.toLowerCase();
    return Object.hasOwn(USD_PER_TIB, region) ? USD_PER_TIB[region] : undefined;
}

const BYTES_PER_TIB = 2n ** 40n;
const BIGQUERY_INT64_MAX = 2n ** 63n - 1n;

export function bigQueryBytesToUsd(bytes: string, rate: number): number | undefined {
    const usd = Number(bytes) / Number(BYTES_PER_TIB) * rate;
    return Number.isFinite(usd) ? usd : undefined;
}

export function bigQueryBytesForUsdLimit(limit: number, rate: number): string | undefined {
    const amount = usageMoneyFromNumber(limit);
    const price = usageMoneyFromNumber(rate);
    // Floor at the provider's byte boundary using the admitted decimal USD amount.
    const bytes = amount.units * BYTES_PER_TIB * 10n ** BigInt(price.scale)
        / (price.units * 10n ** BigInt(amount.scale));
    if (bytes <= 0n) return undefined;
    return String(bytes <= BIGQUERY_INT64_MAX ? bytes : BIGQUERY_INT64_MAX);
}
