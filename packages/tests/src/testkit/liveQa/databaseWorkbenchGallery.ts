import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, type Locator, type Page } from '@playwright/test';
import { DATABASE_PLUGIN_ID_V1 } from '@happier-dev/database-protocol';
import { DatabaseWorktreeTargetV1Schema, type DatabaseWorktreeTargetV1 } from '@happier-dev/plugin-sdk/database';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { OpenProjectResultV1Schema } from '@happier-dev/protocol/projects/openProjectV1';
import { encodeWorkbenchPageSubPath, type WorkbenchPlace } from '../../../../plugins/database-workbench/src/ui/surface/subPath';
import { WORKBENCH_PAGE_VIEW_ID } from '../../../../plugins/database-workbench/src/ui/surface/views';
import { startDatabaseWorkbenchMysql } from '../process/databaseWorkbenchMysql';
import { focusMonacoEditor } from '../uiE2e/focusMonacoEditor';
import type { DatabaseWorkbenchFrames } from './databaseWorkbenchFrames';
import { databaseWorkbenchHistoryMenu } from './databaseWorkbenchHistoryMenu';

type GalleryDatabase = Readonly<{ name: string; variable: string; target: DatabaseWorktreeTargetV1 }>;
type Gallery = Readonly<{
    page: Page;
    open: (path: string) => Promise<void>;
    frames: DatabaseWorkbenchFrames;
    database: GalleryDatabase;
    sql: (statement: string) => Promise<string>;
}>;
type Checkouts = Readonly<{
    serverId: string;
    machineId: string;
    accountId: string;
    installationId: string;
    testDir: string;
    reviewed: (id: ActionId, input: object) => Promise<unknown>;
}>;

const FIRST_INVOICE = 'INV-2026-00001';

/** A small billing database with what the lab draws: an enum status, related tables, dead rows and an empty schema. */
export async function seedDatabaseWorkbenchGallery(sql: Gallery['sql']) {
    await sql(`
        CREATE TYPE invoice_status AS ENUM ('draft', 'open', 'paid', 'uncollectible', 'void');
        CREATE TYPE invoice_currency AS ENUM ('EUR', 'USD', 'GBP');
        CREATE TABLE customers (id bigint PRIMARY KEY, name text NOT NULL, email text NOT NULL, created_at timestamptz NOT NULL);
        CREATE TABLE invoices (id bigint PRIMARY KEY, customer_id bigint NOT NULL REFERENCES customers, number text NOT NULL,
            status invoice_status NOT NULL, amount_cents integer NOT NULL, currency invoice_currency NOT NULL,
            due_at timestamptz NOT NULL, notes text);
        CREATE TABLE invoice_lines (id bigint PRIMARY KEY, invoice_id bigint NOT NULL REFERENCES invoices, description text NOT NULL,
            quantity integer NOT NULL, unit_price_cents integer NOT NULL) WITH (autovacuum_enabled = false);
        CREATE TABLE coupons (id bigint PRIMARY KEY, code text NOT NULL);
        CREATE SCHEMA archive;
        INSERT INTO customers SELECT i, 'Customer ' || i, 'billing' || i || '@example.com', timestamptz '2025-01-01' + i * interval '6 hours'
            FROM generate_series(1, 1200) AS i;
        INSERT INTO invoices SELECT i, 1 + (i * 37) % 1200, 'INV-2026-' || lpad(i::text, 5, '0'),
            (ARRAY['draft', 'open', 'paid', 'uncollectible', 'void', 'paid', 'paid'])[1 + i % 7]::invoice_status,
            (ARRAY[4900, 12900, 124000, 8900, 298000])[1 + i % 5], (ARRAY['EUR', 'USD', 'GBP'])[1 + i % 3]::invoice_currency,
            timestamptz '2026-11-30' - i * interval '4 hours',
            CASE WHEN i % 4 = 1 THEN 'Sent to the billing contact with the purchase order number on the first page.' END
            FROM generate_series(1, 4800) AS i;
        INSERT INTO invoice_lines SELECT i, 1 + i % 4800, 'Seat, monthly', 1 + i % 9, 900 + (i % 5) * 400 FROM generate_series(1, 48000) AS i;
        UPDATE invoice_lines SET quantity = quantity + 1 WHERE id % 40 = 0;
        ANALYZE;`);
}

/** What an app runs: one costly report, one frequent lookup, and one statement too fast for two decimals. */
async function runWorkload(sql: Gallery['sql'], news = '') {
    const report = `SELECT c.name, sum(l.quantity * l.unit_price_cents) AS total FROM customers c
        JOIN invoices i ON i.customer_id = c.id JOIN invoice_lines l ON l.invoice_id = i.id GROUP BY c.name ORDER BY total DESC LIMIT 20;\n`;
    const lookup = 'SELECT number, status, amount_cents FROM invoices WHERE customer_id = 17 ORDER BY due_at DESC LIMIT 20;\n';
    await sql(report.repeat(12) + lookup.repeat(120) + 'SELECT 1 AS alive;\n'.repeat(60) + news);
}

function controls(page: Page) {
    const visible = (locator: Locator) => locator.filter({ visible: true }).first();
    const last = (locator: Locator) => locator.filter({ visible: true }).last();
    const button = (name: string | RegExp) => visible(page.getByRole('button', { name, exact: typeof name === 'string' }));
    return {
        visible, last, button,
        text: (value: string | RegExp) => last(page.getByText(value, { exact: typeof value === 'string' })),
        // A tab can end in its count ("Statements 27"); "Tables" is not "Tables and indexes".
        tab(label: string) {
            const name = new RegExp(`^${label}(?:$|\\W*\\d)`, 'u');
            return visible(page.getByRole('tab', { name }).or(page.getByRole('radio', { name })).or(page.getByRole('button', { name })));
        },
        editor: visible(page.locator('.monaco-editor')),
        grid: visible(page.getByTestId('database-data')),
        async type(sql: string) {
            await focusMonacoEditor(page.locator('body'), expect);
            await page.keyboard.press('ControlOrMeta+a');
            await page.keyboard.insertText(sql);
        },
    };
}

function workbenchPath(target: DatabaseWorktreeTargetV1, place?: WorkbenchPlace) {
    return `/plugins/${DATABASE_PLUGIN_ID_V1}/${WORKBENCH_PAGE_VIEW_ID}/${encodeWorkbenchPageSubPath(target, place)}`;
}

/** Browse, Filter, Review, the Console and the rail of one checkout database; then its Machine goes offline. */
export async function captureDatabaseWorkbenchDataGallery({ page, open, frames, database, stopMachine }: Gallery & Readonly<{
    stopMachine: () => Promise<void>;
}>) {
    const { visible, last, button, text, editor, grid, type } = controls(page);
    const at = (place?: WorkbenchPlace) => open(workbenchPath(database.target, place));
    const rows = grid.getByTestId(/^database-data-row:/);
    const firstRow = rows.filter({ hasText: FIRST_INVOICE }).first();
    const browse = async () => {
        await at({ mode: 'data', relation: { schema: 'public', name: 'invoices' } });
        await firstRow.waitFor();
    };

    const openStatusFilter = async (phone: boolean) => {
        await browse();
        await button('Filter').click();
        // The grid's own column is behind the menu, so the menu's row is the last one.
        const column = text('status');
        if (!phone) await column.hover();
        await column.click();
        await text('is…').waitFor();
    };
    const checkStatuses = async (phone: boolean) => {
        await openStatusFilter(phone);
        await text('is…').click();
        const apply = text('Add filter');
        await apply.waitFor();
        for (const status of ['open', 'uncollectible']) await text(status).click();
        await expect(apply).toBeVisible();
        return apply;
    };
    await frames.scene(page, 'enum-value', async phone => ({ anchor: await checkStatuses(phone), observed: { checked: ['open', 'uncollectible'] } }));
    await frames.scene(page, 'enum-operator', async phone => {
        await openStatusFilter(phone);
        return { anchor: text('is…') };
    });
    await frames.scene(page, 'enum-applied', async phone => {
        await (await checkStatuses(phone)).click();
        const token = button('Remove status filter');
        await token.waitFor();
        await expect(text('open, uncollectible')).toBeVisible();
        await expect(rows.filter({ hasText: 'INV-2026-00002' })).toHaveCount(0);
        await expect(rows.filter({ hasText: /paid|draft|void/u })).toHaveCount(0);
        return { anchor: token, observed: { rowsMatchTheFilter: true } };
    });
    await frames.scene(page, 'browse', async () => {
        await browse();
        return { anchor: firstRow };
    });
    // A phone's list has no column titles to focus, and a wide page keeps New row, Export and Refresh in sight.
    await frames.scene(page, 'browse-focus', async () => {
        await browse();
        await visible(grid.getByTestId(/^database-data:sort:/)).focus();
        await page.keyboard.press('ArrowRight');
        const focused = page.locator(':focus');
        assert.match(await focused.getAttribute('data-testid') ?? '', /^database-data:sort:/u);
        return { anchor: focused };
    }, { sizes: ['desktop'] });
    await frames.scene(page, 'header-overflow', async () => {
        await browse();
        const more = page.getByRole('button', { name: /^(More|More actions)$/u }).filter({ visible: true });
        const inHeader: Locator[] = [];
        for (const candidate of await more.all()) if (((await candidate.boundingBox())?.y ?? 200) < 110) inHeader.push(candidate);
        assert.equal(inHeader.length, 1, 'The phone page header has one More button');
        await inHeader[0]!.click();
        for (const command of ['Export…', 'Refresh']) await text(command).waitFor();
        return { anchor: text('New row') };
    }, { sizes: ['phone'] });
    await frames.scene(page, 'row-detail', async () => {
        await browse();
        await firstRow.click();
        const number = last(page.getByRole('textbox', { name: 'number', exact: true }));
        await number.waitFor();
        await expect(number).toHaveValue(FIRST_INVOICE);
        return { anchor: number };
    });
    const takeBack = last(page.getByRole('button', { name: /^Take back /u }));
    await frames.scene(page, 'review', async () => {
        await browse();
        await firstRow.click();
        const number = last(page.getByRole('textbox', { name: 'number', exact: true }));
        await number.fill('INV-2026-00001-A');
        await number.press('Tab');
        await last(page.getByRole('button', { name: /^Review(?: 1)?$/u })).click();
        await takeBack.waitFor();
        return { anchor: takeBack, observed: { stagedOnly: true } };
    }, { after: async () => { if (await takeBack.isVisible()) await takeBack.click(); } });

    const openConsole = async (sql: string) => {
        await at({ mode: 'console' });
        await editor.waitFor();
        await type(sql);
    };
    const query = "SELECT i.number, c.name, i.amount_cents FROM invoices i JOIN customers c ON c.id = i.customer_id WHERE i.status = 'open' ORDER BY i.due_at LIMIT 12";
    const result = visible(page.getByTestId('database-result'));
    const run = async (sql: string) => {
        await openConsole(sql);
        await button('Run').click();
        await result.getByText(/INV-2026-/u).first().waitFor();
    };
    await frames.scene(page, 'console', async () => {
        await run(query);
        return { anchor: result.getByText(/INV-2026-/u).first(), observed: { result: true } };
    });
    await frames.scene(page, 'history', async () => {
        await run("SELECT number, amount_cents FROM invoices WHERE status = 'uncollectible' LIMIT 5");
        await run(query);
        if (!await button('History').isVisible()) await button('More actions').click();
        await button('History').click();
        return { anchor: databaseWorkbenchHistoryMenu(page).statement(query) };
    });
    await frames.scene(page, 'monaco', async () => {
        await openConsole('-- Open invoices that the dunning job should chase in production\n'
            + 'SELECT number\nFROM invoices\nWHERE customer_id = $1\nORDER BY due_at;');
        await expect(editor.locator('.view-lines')).toContainText('ORDER BY');
        return { anchor: editor };
    });
    await frames.scene(page, 'rail-empty-schema', async () => {
        await at();
        const empty = text('No tables in this schema');
        const schema = button(/^archive\b/u);
        await schema.waitFor();
        if (await schema.getAttribute('aria-expanded') !== 'true') await schema.click();
        await empty.waitFor();
        return { anchor: empty };
    });

    await stopMachine();
    await frames.scene(page, 'tab-unavailable', async () => {
        await at({ mode: 'data', relation: { schema: 'public', name: 'invoices' } });
        const offline = text(/ is offline$/u);
        await expect(offline).toBeVisible({ timeout: 65_000 });
        await expect(page.getByText('Offline · nothing cached yet', { exact: true }).filter({ visible: true })).toHaveCount(0);
        return { anchor: offline, observed: { machineStopped: true } };
    });
}

async function openCheckout(fixture: Checkouts, name: string, files: Record<string, string>) {
    const checkout = join(fixture.testDir, name);
    await mkdir(join(checkout, '.happier'), { recursive: true });
    for (const [file, content] of Object.entries(files)) await writeFile(join(checkout, file), content, { mode: 0o600 });
    const opened = OpenProjectResultV1Schema.parse(await fixture.reviewed('projects.open', {
        serverId: fixture.serverId, machineId: fixture.machineId, source: { kind: 'folder', path: checkout }, materialization: { kind: 'attach' },
    }));
    assert(opened.kind === 'opened' && opened.facts);
    return { projectKey: opened.facts.projectKey, workspace: opened.workspace,
        services: `/projects/${encodeURIComponent(opened.workspace.workspaceId)}/services` };
}

const declares = (variable: string) => JSON.stringify({ version: 1, environmentVariables: [{ name: variable, kind: 'config', required: true }] });

/** Insights with real statements, activity and table figures; how a database is found; and MySQL without its statistics. */
export async function captureDatabaseWorkbenchInsightsGallery({ page, open, frames, database, sql, services, fixture }: Gallery & Readonly<{
    services: string;
    fixture: Checkouts;
}>) {
    const { visible, last, button, text, tab, editor } = controls(page);
    const insights = async (name: string, target = database.target) => {
        await open(workbenchPath(target, { mode: 'insights' }));
        await tab(name).click();
    };
    const statements = visible(page.getByTestId('database-insights-statements'));
    const costliest = visible(statements.getByTestId(/^database-insights-statement:/).filter({ hasText: 'invoice_lines' }));
    const openStatements = async () => {
        await insights('Statements');
        await costliest.waitFor();
    };
    await runWorkload(sql);
    await frames.scene(page, 'statement-list', async () => {
        await openStatements();
        return { anchor: costliest };
    });
    const statement = visible(page.getByTestId('statement-detail-content'));
    const openStatement = async () => {
        await openStatements();
        await costliest.click();
        await statement.waitFor();
    };
    await frames.scene(page, 'statement-detail', async () => {
        await openStatement();
        return { anchor: button('Open in Console'), observed: { costliestStatement: true } };
    });
    await frames.scene(page, 'statement-more', async () => {
        await openStatement();
        await visible(statement.getByTestId('database-finding-more')).click();
        return { anchor: text('Copy statement') };
    });
    await frames.scene(page, 'baseline', async phone => {
        await openStatements();
        // A statement the last look has never seen, and more calls of the ones it has.
        await runWorkload(sql, `SELECT ${phone ? 'currency' : 'status'}, count(*) FROM invoices GROUP BY 1;\n`.repeat(8));
        await openStatements();
        await text('since your last look').waitFor();
        await expect(statements.getByText(/<0\.01\sms/u).filter({ visible: true }).first()).toBeAttached();
        if (!phone) await text('Since last look').waitFor();
        return { anchor: text('since your last look'), observed: { comparedWithTheLastLook: true } };
    });
    await frames.scene(page, 'insights', async () => {
        await insights('Tables and indexes');
        return { anchor: text('invoice_lines') };
    });
    // One session holds a row, another waits for it, so Activity has a running and a waiting statement.
    const sessions = [
        "SET application_name = 'dunning-job'; BEGIN; UPDATE invoices SET notes = 'Reminder sent' WHERE id = 2; SELECT pg_sleep(900);",
        "SET application_name = 'dunning-job'; SELECT pg_sleep(1); UPDATE invoices SET notes = 'Paid by card' WHERE id = 2;",
    ].map(statement => sql(statement).catch(() => undefined));
    try {
        await frames.scene(page, 'insights-activity', async () => {
            await insights('Activity');
            const running = text(/UPDATE invoices SET notes/u);
            await running.waitFor();
            return { anchor: running, observed: { runningStatement: true } };
        });
    } finally {
        await sql("SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE application_name = 'dunning-job'");
        await Promise.all(sessions);
    }
    const findings = visible(page.getByTestId('database-insights-findings'));
    const openTableFindings = async () => {
        await insights('Findings');
        await tab('Tables').click();
        const table = visible(findings.getByText('invoice_lines', { exact: true }));
        await table.waitFor();
        return table;
    };
    await frames.scene(page, 'finding-list', async () => ({ anchor: await openTableFindings() }));
    const openFinding = async () => {
        await (await openTableFindings()).click();
        await button('Ask for investigation').waitFor();
    };
    await frames.scene(page, 'finding-detail', async () => {
        await openFinding();
        return { anchor: button('Ask for investigation') };
    });
    await frames.scene(page, 'finding-more', async () => {
        await openFinding();
        await visible(page.getByTestId('database-finding-more')).click();
        return { anchor: text('Send brief') };
    });

    const found = visible(page.getByRole('group', { name: 'Databases', exact: true }));
    await frames.scene(page, 'workspace-tab', async phone => {
        await open(services);
        await visible(found.getByRole('button').filter({ has: page.getByText(database.name, { exact: true }) }).filter({ hasText: database.variable })).click();
        await visible(button('Console').or(editor)).waitFor();
        return { anchor: phone ? visible(page.getByText(database.name, { exact: true }))
            : visible(page.getByTestId(/^workspace-tab-(?!close-)/u).filter({ hasText: database.name })) };
    });
    const undeclared = await openCheckout(fixture, 'landing-page', { '.env': 'SITE_NAME=landing\n' });
    const unaddressed = await openCheckout(fixture, 'billing-worker', { '.env': 'LOG_LEVEL=info\n', '.happier/project.json': declares('DATABASE_URL') });
    const openLooked = async (path: string, explanation: string) => {
        await open(path);
        await text('No databases found in this checkout’s services').waitFor();
        await text('Where Happier looked').click();
        return { anchor: text(explanation) };
    };
    await frames.scene(page, 'tab-not-found', () => openLooked(unaddressed.services, 'No database address'));
    await frames.scene(page, 'tab-not-found-undeclared', () => openLooked(undeclared.services,
        'Happier checks .env files only for variables this project’s setup declares as config, and it declares none'));

    const mysql = await startDatabaseWorkbenchMysql(fixture.testDir, () => console.error('The disposable MySQL container did not stop'));
    try {
        const { projectKey, workspace } = await openCheckout(fixture, 'shop-mysql',
            { '.env.local': `MYSQL_URL=${mysql.url}\n`, '.happier/project.json': declares('MYSQL_URL') });
        const target = DatabaseWorktreeTargetV1Schema.parse({ kind: 'worktree', accountId: fixture.accountId, installationId: fixture.installationId,
            projectKey, workspace, source: { kind: 'env_file', path: '.env.local', variable: 'MYSQL_URL' } });
        await frames.scene(page, 'mysql-recovery', async () => {
            await insights('Statements', target);
            const recovery = last(page.getByText(/MySQL statement statistics are turned off|can’t read MySQL statement statistics/u));
            await recovery.waitFor();
            return { anchor: recovery };
        });
    } finally {
        await mysql.stop();
    }
}

/** A repeated query across two recorded requests: the group, its executions, and the end of a long list of them. */
export async function captureDatabaseWorkbenchQueriesGallery({ page, open, frames, target }: Pick<Gallery, 'page' | 'open' | 'frames'> & Readonly<{
    target: DatabaseWorktreeTargetV1;
}>) {
    const { visible, tab, text } = controls(page);
    const executions = page.getByTestId(/^telemetry\.capture\.query\./u).filter({ visible: true });
    const openRepeated = async () => {
        await open(workbenchPath(target, { mode: 'insights' }));
        await tab('Queries').click();
        await visible(page.getByTestId('telemetry.capture.queryGroups').getByText(/^Likely N\+1/u)).click();
        await text('Executions').waitFor();
        await executions.first().waitFor();
    };
    await frames.scene(page, 'queries-detail', async () => {
        await openRepeated();
        return { anchor: text('Executions'), observed: { example: await text(/Example request/u).isVisible() } };
    });
    await frames.scene(page, 'queries-edge', async () => {
        await openRepeated();
        let seen = '';
        await expect.poll(async () => {
            const end = executions.last();
            await end.scrollIntoViewIfNeeded();
            const key = await end.getAttribute('data-testid') ?? '';
            const settled = key === seen;
            seen = key;
            return settled;
        }, { message: 'The end of Executions keeps moving', intervals: [500] }).toBe(true);
        assert(await executions.count() >= 17, 'The recorded request needs a list that scrolls');
        return { anchor: executions.last(), observed: { endOfList: true } };
    });
}
