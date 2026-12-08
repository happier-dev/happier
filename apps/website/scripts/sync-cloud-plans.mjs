#!/usr/bin/env node
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const output = resolve(dirname(fileURLToPath(import.meta.url)), '../.generated/cloud-plans.json');

export async function fetchPublicPlans(url, fetcher = fetch) {
    if (!url) return null;
    try {
        const response = await fetcher(url, { headers: { accept: 'application/json' } });
        return response.ok ? await response.json() : null;
    } catch {
        return null;
    }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
    const snapshot = await fetchPublicPlans(process.env.HAPPIER_WEBSITE_PLANS_URL);
    await mkdir(dirname(output), { recursive: true });
    await writeFile(output, JSON.stringify(snapshot));
    console.log(snapshot ? 'Cloud plans fetched for website build' : 'Cloud plans using catalog fallback');
}
