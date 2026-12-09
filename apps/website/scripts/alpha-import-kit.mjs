import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';

import { normalizeAlphaEmail } from '../worker/email/contacts.ts';
import { alphaOrigin, executeAlphaD1 } from './alpha-wrangler.mjs';

function* csvRows(csv) {
    // At a field boundary, read either one quoted CSV field (including escaped
    // quotes and line breaks) or one unquoted field, then the record delimiter.
    const field = /(?:"((?:[^"]|"")*)"|([^",\r\n]*))(,|\r\n|\n|\r|$)/y;
    const input = csv.replace(/^\uFEFF/, '');
    let row = [];
    while (field.lastIndex < input.length) {
        const match = field.exec(input);
        if (!match) throw new Error('Malformed Kit CSV');
        const [, quoted, bare, delimiter] = match;
        row.push(quoted === undefined ? bare : quoted.replaceAll('""', '"'));
        if (delimiter !== ',') {
            yield row;
            row = [];
        }
    }
    if (row.length) yield [...row, ''];
}

const CONFIRMED = new Set(['active', 'confirmed']);
const EXCLUDED = new Set(['inactive', 'unconfirmed', 'unsubscribed', 'cancelled', 'canceled', 'bounced', 'complained', 'suppressed']);

export function parseKitContacts(csv) {
    const rows = csvRows(csv);
    const header = rows.next().value?.map(value => value.trim().toLowerCase().replace(/[_-]/g, ' ')) ?? [];
    const emailColumn = header.findIndex(name => ['email', 'email address'].includes(name));
    const dateColumn = header.findIndex(name => ['created', 'created at', 'created date', 'created date and time'].includes(name));
    const statusColumn = header.findIndex(name => ['status', 'state'].includes(name));
    if (emailColumn < 0) throw new Error('Kit CSV needs an Email Address column');

    const contacts = new Map();
    let record = 1;
    for (const row of rows) {
        record++;
        if (row.length === 1 && row[0].trim() === '') continue;
        if (row.length !== header.length) throw new Error(`Unexpected columns in Kit CSV record ${record}`);
        const status = row[statusColumn]?.trim().toLowerCase();
        if (statusColumn >= 0 && !CONFIRMED.has(status)) {
            if (EXCLUDED.has(status)) continue;
            throw new Error(`Unrecognized Kit status in CSV record ${record}`);
        }
        const email = normalizeAlphaEmail(row[emailColumn]);
        if (!email) throw new Error(`Invalid email in Kit CSV record ${record}`);
        const rawDate = row[dateColumn]?.trim();
        let confirmedAt;
        if (rawDate) {
            // Exports with no offset use UTC so the import is independent of the operator's timezone.
            const date = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(?:\.\d+)?$/.test(rawDate)
                ? `${rawDate.replace(' ', 'T')}Z` : rawDate;
            const parsed = new Date(date);
            if (!Number.isFinite(parsed.getTime())) throw new Error(`Invalid created date in Kit CSV record ${record}`);
            confirmedAt = parsed.toISOString();
        }
        const previous = contacts.get(email);
        if (!contacts.has(email) || (confirmedAt && (!previous || confirmedAt < previous))) {
            contacts.set(email, confirmedAt);
        }
    }
    return [...contacts].map(([email, confirmedAt]) => ({ email, confirmedAt }));
}

const sqlString = value => `'${value.replaceAll("'", "''")}'`;

export function renderKitImportSql(contacts, now) {
    return contacts.map(({ email, confirmedAt = now }) => `
INSERT INTO alpha_contacts (id, email, status, created_at, confirmed_at, consent_source, updated_at)
VALUES (${[randomUUID(), email, 'confirmed', confirmedAt, confirmedAt, 'kit-import', now].map(sqlString).join(', ')})
ON CONFLICT(email) DO UPDATE SET
    status = excluded.status,
    confirmed_at = excluded.confirmed_at,
    consent_source = excluded.consent_source,
    updated_at = excluded.updated_at
WHERE alpha_contacts.status = 'pending' AND alpha_contacts.unsubscribed_at IS NULL;
`).join('');
}

async function main() {
    const { positionals, values } = parseArgs({
        allowPositionals: true,
        options: { env: { type: 'string' }, apply: { type: 'boolean' } },
    });
    alphaOrigin(values.env);
    if (positionals.length !== 1) throw new Error('Usage: alpha-import-kit.mjs KIT_EXPORT.csv --env next|production [--apply]');
    const contacts = parseKitContacts(await readFile(positionals[0], 'utf8'));
    console.log(`${contacts.length} eligible Kit contacts for ${values.env}`);
    if (!values.apply || contacts.length === 0) return;

    const directory = await mkdtemp(join(tmpdir(), 'alpha-kit-import-'));
    try {
        const file = join(directory, 'import.sql');
        await writeFile(file, renderKitImportSql(contacts, new Date().toISOString()), { mode: 0o600 });
        executeAlphaD1(values.env, ['--file', file, '--yes']);
        console.log('Import applied; existing confirmed contacts and opt-outs were preserved');
    } finally {
        await rm(directory, { recursive: true, force: true }).catch(() => {
            console.warn(`Could not remove temporary import SQL in ${directory}`);
        });
    }
}

if (import.meta.main) {
    main().catch(error => {
        console.error(error.message);
        process.exitCode = 1;
    });
}
