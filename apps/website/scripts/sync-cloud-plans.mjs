#!/usr/bin/env node
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const output = resolve(dirname(fileURLToPath(import.meta.url)), '../.generated/cloud-plans.json');

async function fetchJson(url, fetcher, options) {
    try {
        const response = await fetcher(url, { headers: { accept: 'application/json' }, ...options });
        return response.ok ? await response.json() : null;
    } catch {
        return null;
    }
}

export async function fetchPublicPlans(url, fetcher = fetch) {
    if (!url) return null;
    const plans = await fetchJson(url, fetcher);
    if (!plans || typeof plans !== 'object' || Array.isArray(plans)) return null;
    const voice = URL.canParse(url) && new URL(url).origin === 'https://api.happier.dev'
        ? await fetchJson(new URL('/v1/features', url).href, fetcher, { redirect: 'error' })
        : null;
    return { ...plans, voiceFeatures: voice?.features ?? null };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
    const snapshot = await fetchPublicPlans(process.env.HAPPIER_WEBSITE_PLANS_URL);
    await mkdir(dirname(output), { recursive: true });
    await writeFile(output, JSON.stringify(snapshot));
    console.log(snapshot ? 'Cloud plans fetched for website build' : 'Cloud plans using catalog fallback');
}
