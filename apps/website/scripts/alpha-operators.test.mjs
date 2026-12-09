import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath, pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
import test from 'node:test';

const broadcastScript = fileURLToPath(new URL('./alpha-broadcast.mjs', import.meta.url));

for (const nodeEntry of [false, true]) {
    const launcher = nodeEntry ? 'a Wrangler JS launcher' : 'Wrangler on PATH';
    test(`broadcast dry run renders a preview with ${launcher} and no SES credentials`, (t) => {
        const dir = mkdtempSync(join(tmpdir(), 'alpha-broadcast-'));
        t.after(() => rmSync(dir, { recursive: true, force: true }));
        const html = join(dir, 'email.html');
        writeFileSync(html, '<p>Alpha update</p>');
        const preload = join(dir, 'wrangler-boundary.mjs');
        const cli = nodeEntry ? join(dir, 'wrangler.js') : undefined;
        // Replace the Wrangler process boundary while running the real CLI entry.
        writeFileSync(preload, `
            import assert from 'node:assert/strict';
            import childProcess from 'node:child_process';
            import { syncBuiltinESMExports } from 'node:module';
            childProcess.execFileSync = (command, args) => {
                const cli = process.env.WRANGLER_CLI;
                assert.equal(command, cli ? process.execPath : 'wrangler');
                if (cli) assert.equal(args[0], cli);
                const flags = cli ? args.slice(1) : args;
                assert.deepEqual(flags.slice(0, 3), ['d1', 'execute', 'ALPHA_DB']);
                for (const flag of ['--remote', '--json', '--env', 'next', '--command']) assert.ok(flags.includes(flag));
                assert.match(flags.at(-1), /WHERE status = 'confirmed'/);
                return JSON.stringify([{
                    success: true,
                    results: [{ id: '00000000-0000-4000-8000-000000000001', email: 'a@example.test' }],
                }]);
            };
            syncBuiltinESMExports();
        `);
        const output = spawnSync(process.execPath, ['--import', pathToFileURL(preload).href, broadcastScript, '--env', 'next', '--subject', 'Alpha update', '--html', html], {
            env: { ...process.env, WRANGLER_CLI: cli, AWS_SES_ACCESS_KEY_ID: '', AWS_SES_SECRET_ACCESS_KEY: '', ALPHA_LIST_SIGNING_KEY: '' },
            encoding: 'utf8',
        });
        assert.equal(output.status, 0, output.stderr);
        assert.match(output.stdout, /1 confirmed/);
        assert.match(output.stdout, /Alpha update/);
        assert.match(output.stdout, /api\/alpha\/unsubscribe/);
        assert.doesNotMatch(output.stdout, /a@example.test/);
    });
}

test('broadcast skips receipts, paces remaining sends, and records only successful sends', async () => {
    const { sendBroadcast } = await import('./alpha-broadcast.mjs');
    const dir = mkdtempSync(join(tmpdir(), 'alpha-receipts-'));
    try {
        const receipt = join(dir, 'sent.log');
        writeFileSync(receipt, 'one\n');
        const events = [];
        const contacts = ['one', 'two', 'three', 'four'].map(id => ({ id }));
        const send = async ({ id }) => {
            events.push(id);
            if (id === 'four') throw new Error('SES unavailable');
        };
        let clock = 0;
        await assert.rejects(() => sendBroadcast(contacts, receipt, 4, send, {
            now: () => clock,
            wait: async (delay) => { events.push(delay); clock += delay; },
        }), /SES unavailable/);
        assert.deepEqual(events, ['two', 250, 'three', 250, 'four']);
        assert.equal(readFileSync(receipt, 'utf8'), 'one\ntwo\nthree\n');
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});

test('Kit upserts approved CSV rows and preserves existing confirmations and opt-outs', async () => {
    const { parseKitContacts, renderKitImportSql } = await import('./alpha-import-kit.mjs');
    const db = new DatabaseSync(':memory:');
    try {
        db.exec(readFileSync(new URL('../migrations/0001_alpha_contacts.sql', import.meta.url), 'utf8'));
        const initial = db.prepare('INSERT INTO alpha_contacts (id,email,status,created_at,consent_source,updated_at) VALUES (?,?,?,?,?,?)');
        for (const [status, email] of [['pending', 'old@example.test'], ['unsubscribed', 'out@example.test'], ['confirmed', 'in@example.test']]) {
            initial.run(status, email, status, 'old', '/', 'old');
        }
        const csv = '\uFEFF"Email Address","Created At","First Name","State"\r\n" New@Example.TEST ","2026-03-01 10:11:12","a,""b""\nc","confirmed"\r\nold@example.test,,,active\r\nout@example.test,,,confirmed\r\nin@example.test,,,confirmed\r\nignored@example.test,,,cancelled\r\n';
        const rows = parseKitContacts(csv);
        const now = '2026-12-09T12:00:00.000Z';
        db.exec(renderKitImportSql(rows, now));
        const get = db.prepare('SELECT * FROM alpha_contacts WHERE email=?');
        assert.equal(get.get('new@example.test').confirmed_at, '2026-03-01T10:11:12.000Z');
        assert.equal(get.get('new@example.test').consent_source, 'kit-import');
        assert.equal(get.get('old@example.test').id, 'pending');
        assert.equal(get.get('old@example.test').confirmed_at, now);
        assert.equal(get.get('out@example.test').status, 'unsubscribed');
        assert.equal(get.get('in@example.test').consent_source, '/');
        assert.equal(get.get('ignored@example.test'), undefined);
        assert.throws(() => parseKitContacts('Email Address,Created At,State\na@example.test,,unknown\n'), /status/i);
    } finally {
        db.close();
    }
});
