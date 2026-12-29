import { expect, it } from 'vitest';
import { createDatabaseDescriptorV1Fixture } from '@happier-dev/database-protocol/testing/v1';
import { databaseStatementRangesV1 } from '@happier-dev/databases/statements';
import { createConsole, createConsoleSavedState, type WorkbenchConsoleHost } from './console.js';
import { createConsoleState } from './consoleState.js';

const descriptor = createDatabaseDescriptorV1Fixture();

it('uses the held read connection for Run and Explain without borrowing it for writes', async () => {
    const text = createConsoleState({ read: async () => null, write: async () => {} });
    const reads: unknown[] = [];
    const client = {
        presentDeviceStorageError(error: unknown) { throw error; },
        async readDemandSubscriptionId(target: typeof descriptor.target) {
            reads.push(target);
            return 'held-connection';
        },
    };
    const console = createConsole({ consoleState: () => text, consoleSavedState: () => createConsoleSavedState(), target: () => descriptor,
        statementRanges: databaseStatementRangesV1, client }, 'target');
    const gesture = { signal: new AbortController().signal };
    await console.setText('select 1');
    const run = console.run();
    expect(await run.controller.prepare(gesture)).toMatchObject({ input: { subscriptionId: 'held-connection' } });
    run.controller.onSettled({ ok: true, result: { ok: true, operation: 'statement.run', results: [] } });
    const explain = console.explain();
    expect(await explain.controller.prepare(gesture)).toMatchObject({ input: { subscriptionId: 'held-connection' } });
    explain.controller.onSettled({ ok: false, errorCode: 'aborted', error: 'Stopped' });
    await console.setText('update selected set flag = 1');
    console.setMode('write');
    expect((await run.controller.prepare(gesture))?.input).not.toHaveProperty('subscriptionId');
    expect(reads).toEqual([descriptor.target, descriptor.target]);
});

it.each([true, false])('runs the saved revision with its own parameters and matching held demand (%s)', async (sameConnection) => {
    const text = createConsoleState({ read: async () => null, write: async () => {} });
    const savedConnection = { ownerAccountId: 'owner', connectionId: 'connection' };
    const target = { kind: 'connection' as const, ...(sameConnection ? savedConnection : { ...savedConnection, connectionId: 'neighbor' }) };
    const demandReads: typeof target[] = [];
    const console = createConsole({
        consoleState: () => text,
        consoleSavedState: () => createConsoleSavedState(),
        target: () => ({ ...descriptor, target }),
        statementRanges: databaseStatementRangesV1,
        client: {
            presentDeviceStorageError(error) { throw error; },
            async readDemandSubscriptionId(requested) {
                expect(requested).toEqual(target);
                demandReads.push(target);
                return 'held-connection';
            },
        },
    }, 'target');
    await console.setText('select $1');
    console.setParameters([[{ type: 'text', value: 'previous statement value' }]]);
    await console.openSaved({
        ownerAccountId: 'owner', rowId: 'query:1', revision: 1, queryId: 'query',
        label: 'Saved query', connectionRef: { ownerAccountId: 'owner', connectionId: 'connection' },
        status: 'verified', visibility: 'private', access: 'owner', contentDigest: 'a'.repeat(64),
        sql: 'select $1', parameters: [{ name: '$1', defaultValue: { type: 'text', value: 'saved default' } }],
    });

    const preparation = await console.run().controller.prepare({ signal: new AbortController().signal });
    expect({ input: preparation?.input, demandReads }).toEqual({
        input: {
            operation: 'statement.run', mode: 'read',
            savedQuery: { ownerAccountId: 'owner', rowId: 'query:1', revision: 1 },
            parameters: [],
            ...(sameConnection ? { subscriptionId: 'held-connection' } : {}),
        },
        demandReads: sameConnection ? [target] : [],
    });
});

it('runs the highlighted SQL fragment instead of the full saved revision', async () => {
    const text = createConsoleState({ read: async () => null, write: async () => {} });
    const console = createConsole({
        consoleState: () => text,
        consoleSavedState: () => createConsoleSavedState(),
        target: () => descriptor,
        statementRanges: databaseStatementRangesV1,
        client: { presentDeviceStorageError(error) { throw error; } },
    }, 'target');
    const fragment = 'select 1';
    await console.openSaved({
        ownerAccountId: 'owner', rowId: 'query:1', revision: 1, queryId: 'query',
        label: 'Saved query', connectionRef: { ownerAccountId: 'owner', connectionId: 'connection' },
        status: 'verified', visibility: 'private', access: 'owner', contentDigest: 'a'.repeat(64),
        sql: fragment + ' union all select 2', parameters: [],
    });
    console.setSelection({ start: 0, end: fragment.length });

    const preparation = await console.run().controller.prepare({ signal: new AbortController().signal });
    expect(preparation?.input).toEqual({
        operation: 'statement.run', mode: 'read', target: descriptor.target,
        statement: { sql: fragment, parameters: [] },
    });
});

it('binds only the parameters used by the current Console statement', async () => {
    const text = createConsoleState({ read: async () => null, write: async () => {} });
    const console = createConsole({ consoleState: () => text, consoleSavedState: () => createConsoleSavedState(), target: () => descriptor,
        statementRanges: databaseStatementRangesV1,
        client: { presentDeviceStorageError(error) { throw error; } } }, 'target');
    const binding = console.run();
    const gesture = { signal: new AbortController().signal };
    await console.setText('update ui_stage set note = $1');
    console.setMode('write');
    const parameter = { type: 'text', value: 'previous value' } as const;
    console.setParameters([[parameter]]);
    expect(await binding.controller.prepare(gesture)).toMatchObject({ input: { mode: 'write', statements: [
        { sql: 'update ui_stage set note = $1', parameters: [parameter] },
    ] } });
    binding.controller.onSettled({ ok: true, result: { ok: true, operation: 'statement.run', results: [] } });

    console.setMode('read');
    await console.setText('select pg_sleep(600) /* next statement */');
    expect(await binding.controller.prepare(gesture)).toMatchObject({ input: { mode: 'read', statement: {
        sql: 'select pg_sleep(600) /* next statement */', parameters: [],
    } } });
});

it.each(['run', 'explain'] as const)('prepares %s for the selected SQL while the remaining draft is unfinished', async (action) => {
    const text = createConsoleState({ read: async () => null, write: async () => {} });
    const console = createConsole({ consoleState: () => text, consoleSavedState: () => createConsoleSavedState(), target: () => ({ ...descriptor, engine: 'postgresql' }),
        statementRanges: databaseStatementRangesV1,
        client: { presentDeviceStorageError(error) { throw error; } } }, 'target');
    const fragment = 'select 1;';
    await console.setText(`${fragment}\nselect 'unfinished`);
    console.setSelection({ start: 0, end: fragment.length });

    await expect(console[action]().controller.prepare({ signal: new AbortController().signal }))
        .resolves.toMatchObject({ input: { statement: { sql: fragment, parameters: [] } } });
});

it('prepares current SQL only when the host control asks and keeps parameters out of history', async () => {
    const text = createConsoleState({ read: async () => null, write: async () => {} });
    let dispatched = 0;
    const client = { commit: async () => { dispatched++; return { ok: true as const, operation: 'statement.run' as const, results: [] }; },
        presentDeviceStorageError: (error: unknown) => { throw error; } };
    const host: WorkbenchConsoleHost = { consoleState: () => text, consoleSavedState: () => createConsoleSavedState(), target: () => descriptor,
        statementRanges: sql => [{ start: 0, end: sql.length }], client };
    const console = createConsole(host, 'target');
    await console.setText('select $1');
    console.setParameters([[{ type: 'text', value: 'private parameter' }]]);
    const binding = console.run();
    expect(dispatched).toBe(0);
    const preparation = await binding.controller.prepare({ signal: new AbortController().signal });
    expect(preparation?.input).toMatchObject({ operation: 'statement.run', mode: 'read', statement: {
        sql: 'select $1', parameters: [{ type: 'text', value: 'private parameter' }] } });
    binding.controller.onSettled({ ok: true, result: { ok: true, operation: 'statement.run', results: [] } });
    expect(console.execution.get('run').running).toBe(false);
    expect(text.get().history).toEqual([{ sql: 'select $1', finishedAt: expect.any(Number) }]);
});

it('explains the caret statement with read access and projects Unicode engine positions into the original document', async () => {
    const sql = 'select 1;\r\nselect 😀;';
    const start = sql.indexOf('select 😀');
    const text = createConsoleState({ read: async () => null, write: async () => {} });
    const client = { commit: async () => { throw new Error('Only the host control may execute'); },
        presentDeviceStorageError(error: unknown) { throw error; } };
    const console = createConsole({ consoleState: () => text, consoleSavedState: () => createConsoleSavedState(), target: () => descriptor, client,
        statementRanges: () => [{ start: 0, end: start - 2 }, { start, end: sql.length }] }, 'target');
    await console.setText(sql);
    console.setMode('write');
    console.setSelection({ start: sql.length, end: sql.length });
    const binding = console.explain('analyze');
    const prepared = await binding.controller.prepare({ signal: new AbortController().signal });
    expect(prepared?.input).toMatchObject({ operation: 'statement.explain', accessMode: 'read', mode: 'analyze', statement: { sql: 'select 😀' } });
    binding.controller.onSettled({ ok: true, result: { ok: false, status: 'failed', code: 'syntax_error',
        cause: { source: 'engine', code: '42601', message: 'Positioned error', position: 8 } } });
    expect(console.execution.get('run').error).toMatchObject({ range: { start: start + 7, end: start + 9 },
        positionedIn: sql, statementRange: { start, end: sql.length - 1 } });
    expect(text.get().history).toEqual([]);
});

it('keeps the typed phase and request of a failed mounted Console write without claiming rollback', async () => {
    const text = createConsoleState({ read: async () => null, write: async () => {} });
    const console = createConsole({ consoleState: () => text, consoleSavedState: () => createConsoleSavedState(), target: () => descriptor,
        statementRanges: sql => [{ start: 0, end: sql.length }],
        client: { presentDeviceStorageError(error) { throw error; } } }, 'target');
    await console.setText('update selected set flag = 1');
    console.setMode('write');
    const binding = console.run();
    await binding.controller.prepare({ signal: new AbortController().signal });
    binding.controller.onSettled({ ok: false, errorCode: 'action_outcome_unknown', error: 'The Machine lost the receipt.',
        requestId: 'console-receipt', effectAttempted: true, details: { layer: 'transport', phase: 'settlement' } });
    expect(console.execution.get('run')).toMatchObject({ running: false, error: {
        code: 'action_outcome_unknown', message: 'The Machine lost the receipt.',
        requestId: 'console-receipt', phase: 'settlement', outcomeUnknown: true,
    } });
    expect(text.get().history).toEqual([]);
});

it('keeps the native write outcome unknown when the driver loses the COMMIT acknowledgement', async () => {
    const text = createConsoleState({ read: async () => null, write: async () => {} });
    const console = createConsole({ consoleState: () => text, consoleSavedState: () => createConsoleSavedState(), target: () => descriptor,
        statementRanges: sql => [{ start: 0, end: sql.length }],
        client: { presentDeviceStorageError(error) { throw error; } } }, 'target');
    await console.setText('update selected set flag = 1');
    console.setMode('write');
    const binding = console.run();
    await binding.controller.prepare({ signal: new AbortController().signal });
    const result = { ok: false as const, status: 'outcome_unknown', code: 'database_outcome_unknown',
        cause: { source: 'transport', code: 'ECONNRESET', message: 'Connection reset during COMMIT' } };
    binding.controller.onSettled({ ok: true, result });
    expect(console.execution.get('run')).toMatchObject({ running: false, result, error: {
        code: 'database_outcome_unknown', outcomeUnknown: true,
    } });
    expect(text.get().history).toEqual([]);
});

it('sends Explain the parameters shown for its own statement among several', async () => {
    const text = createConsoleState({ read: async () => null, write: async () => {} });
    const console = createConsole({ consoleState: () => text, consoleSavedState: () => createConsoleSavedState(), target: () => descriptor,
        statementRanges: databaseStatementRangesV1, client: { presentDeviceStorageError(error) { throw error; } } }, 'target');
    const sql = 'select $1; select $1;';
    await console.setText(sql);
    console.setMode('write');
    console.setParameters([[{ type: 'text', value: 'first' }], [{ type: 'text', value: 'second' }]]);
    for (const [selection, value] of [[{ start: sql.length, end: sql.length }, 'second'], [{ start: 11, end: 20 }, 'second'],
        [{ start: 0, end: 0 }, 'first']] as const) {
        console.setSelection(selection);
        const binding = console.explain();
        expect(await binding.controller.prepare({ signal: new AbortController().signal })).toMatchObject({
            input: { statement: { parameters: [{ type: 'text', value }] } } });
        binding.controller.onSettled({ ok: false, errorCode: 'aborted', error: 'Stopped' });
    }
});

it('stops the exact host control signal and leaves the same console ready for another deliberate run', async () => {
    const text = createConsoleState({ read: async () => null, write: async () => {} });
    const console = createConsole({ consoleState: () => text, consoleSavedState: () => createConsoleSavedState(), target: () => descriptor,
        statementRanges: sql => [{ start: 0, end: sql.length }],
        client: { presentDeviceStorageError(error) { throw error; } } }, 'target');
    await console.setText('select 1');
    const binding = console.run();
    await binding.controller.prepare({ signal: new AbortController().signal });
    const signal: unknown = Reflect.get(binding, 'signal');
    expect(signal).toBeInstanceOf(AbortSignal);
    if (!(signal instanceof AbortSignal)) throw new Error('The host Action control needs its existing cancellation signal');
    await console.cancel();
    expect(signal.aborted).toBe(true);
    binding.controller.onSettled({ ok: false, errorCode: 'aborted', error: 'Stopped' });
    expect(console.run()).toBe(binding);
    const next: unknown = Reflect.get(binding, 'signal');
    expect(next).toBeInstanceOf(AbortSignal);
    expect(next).not.toBe(signal);
    if (!(next instanceof AbortSignal)) throw new Error('The next deliberate Run needs its own signal');
    expect(next.aborted).toBe(false);
    expect(await binding.controller.prepare({ signal: next })).toMatchObject({ input: { statement: { sql: 'select 1' } } });
});

it('leaves the Console as it was when the person cancels the question before a write', async () => {
    const text = createConsoleState({ read: async () => null, write: async () => {} });
    const console = createConsole({ consoleState: () => text, consoleSavedState: () => createConsoleSavedState(), target: () => descriptor,
        statementRanges: sql => [{ start: 0, end: sql.length }],
        client: { presentDeviceStorageError(error) { throw error; } } }, 'target');
    await console.setText('update invoices set paid = true');
    console.setMode('write');
    const run = console.run();
    await run.controller.prepare({ signal: new AbortController().signal });
    run.controller.onSettled({ ok: false, errorCode: 'plugin_action_current_intent_rejected', error: 'plugin_action_current_intent_rejected' });
    expect(console.execution.get('run')).toMatchObject({ running: false });
    expect(console.execution.get('run')).not.toHaveProperty('error');
});

it('publishes typed parameter inputs locally and submits them without persisting values', async () => {
    const writes: unknown[] = [];
    const text = createConsoleState({ read: async () => null, write: async value => { writes.push(value); } });
    const console = createConsole({ consoleState: () => text, consoleSavedState: () => createConsoleSavedState(), target: () => descriptor,
        statementRanges: sql => [{ start: 0, end: sql.length }], client: { presentDeviceStorageError(error) { throw error; } } }, 'target');
    await console.setText('select $1, $2');
    console.setStatementInputs(0, [{ type: 'integer', text: 'invalid private value' }]);
    expect(await console.run().controller.prepare({ signal: new AbortController().signal })).toBeNull();
    expect(console.execution.get('run').error).toEqual({ code: 'invalid_parameters', message: 'A parameter does not match its selected type.' });
    expect(JSON.stringify(console.execution.get('run'))).not.toContain('invalid private value');
    console.setStatementInputs(0, [{ type: 'integer', text: '9007199254740993' }, { type: 'text', text: 'secret parameter' }]);
    expect(console.readStatementInputs(0, console.selectedStatements('read')[0]!.slots)[0]).toEqual({ type: 'integer', text: '9007199254740993' });
    const binding = console.run();
    expect(await binding.controller.prepare({ signal: new AbortController().signal })).toMatchObject({ input: { statement: { parameters: [
        { type: 'integer', value: '9007199254740993' }, { type: 'text', value: 'secret parameter' }] } } });
    binding.controller.onSettled({ ok: true, result: { ok: true, operation: 'statement.run', results: [] } });
    expect(JSON.stringify(writes)).not.toContain('secret parameter');
    expect(JSON.stringify(text.get())).not.toContain('9007199254740993');
    console.close();
    expect(console.parameterInputs.get('parameters')).toEqual([]);
});

it('retries the same admitted page after a failed or stopped Next, even after editing', async () => {
    const text = createConsoleState({ read: async () => null, write: async () => {} });
    let subscriptionId = 'initial';
    const console = createConsole({
        consoleState: () => text, consoleSavedState: () => createConsoleSavedState(),
        target: () => ({ ...descriptor, engine: 'clickhouse' }),
        statementRanges: databaseStatementRangesV1,
        client: { presentDeviceStorageError(error) { throw error; }, readDemandSubscriptionId: async () => subscriptionId },
    }, 'target', 1);
    const gesture = { signal: new AbortController().signal };
    await console.setText('select 1');
    const run = console.run();
    expect(await run.controller.prepare(gesture)).toMatchObject({ input: { demand: { rows: 1 } } });
    run.controller.onSettled({ ok: true, result: { ok: true, operation: 'statement.run', results: [{
        columns: [{ name: 'value', nativeType: 'INT', semanticType: 'integer' }],
        rows: [{ cells: [{ type: 'integer', value: '1' }] }],
        completeness: { complete: false, reason: 'page', continuation: {
            kind: 'rerun', snapshot: false, input: 'original', demand: { rows: 1, window: { kind: 'rows', offset: 1 } },
        } },
    }] } });
    await console.setText('select 2');
    subscriptionId = 'replacement';
    expect(typeof console.next).toBe('function');
    const next = console.next();
    expect(next.action).toBe(run.action);
    expect(await next.controller.prepare(gesture)).toMatchObject({ input: {
        operation: 'statement.run', target: descriptor.target, mode: 'read', statement: { sql: 'select 1', parameters: [] },
        subscriptionId: 'replacement', demand: { rows: 1, window: { kind: 'rows', offset: 1 } },
    } });
    const firstPage = console.execution.get('run').result;
    next.controller.onSettled({ ok: true, result: { ok: false, status: 'failed', code: 'database_engine_error',
        cause: { source: 'engine', code: '395', message: 'Read failed' } } });
    expect(console.execution.get('run')).toMatchObject({ running: false, result: firstPage,
        error: { code: 'database_engine_error', cause: { code: '395' } } });
    const error = console.execution.get('run').error!;
    console.dismissError(error);
    expect(console.execution.get('run')).toEqual({ mode: 'read', running: false, result: firstPage });
    const retry = { input: { statement: { sql: 'select 1' }, demand: { window: { offset: 1 } } } };
    expect(await next.controller.prepare(gesture)).toMatchObject(retry);
    await console.cancel();
    next.controller.onSettled({ ok: false, errorCode: 'aborted', error: 'Stopped' });
    expect(console.canContinue(console.execution.get('run').result)).toBe(true);
    expect(await next.controller.prepare(gesture)).toMatchObject(retry);
    next.controller.onSettled({ ok: true, result: { ok: true, operation: 'statement.run', results: [{
        columns: [{ name: 'value', nativeType: 'INT', semanticType: 'integer' }],
        rows: [{ cells: [{ type: 'integer', value: '2' }] }],
        completeness: { complete: true },
    }] } });
    expect(console.execution.get('run').result).toMatchObject({ ok: true, results: [{ rows: [
        { cells: [{ type: 'integer', value: '2' }] },
    ] }] });
    expect(await next.controller.prepare(gesture)).toBeNull();
});


it('runs a contributed ClickHouse query from the ordinary Console cursor', async () => {
    const text = createConsoleState({ read: async () => null, write: async () => {} });
    const console = createConsole({
        consoleState: () => text,
        consoleSavedState: () => createConsoleSavedState(),
        target: () => ({ ...descriptor, engine: 'clickhouse' }),
        statementRanges: databaseStatementRangesV1,
        client: { presentDeviceStorageError(error) { throw error; } },
    }, 'target');
    const sql = "SELECT number, 'a;b' FROM numbers(2)";
    await console.setText(sql);
    await expect(console.run().controller.prepare({ signal: new AbortController().signal })).resolves.toMatchObject({ input: {
        operation: 'statement.run', mode: 'read', target: descriptor.target,
        statement: { sql, parameters: [] },
    } });
});


it('previews a priced read and runs a changed interactive statement without a ceiling', async () => {
    const text = createConsoleState({ read: async () => null, write: async () => {} });
    const console = createConsole({
        consoleState: () => text, consoleSavedState: () => createConsoleSavedState(), target: () => ({
            ...descriptor, engine: 'bigquery', capabilities: [{ operation: 'statement.run', available: true, pricing: 'provider_bytes' }],
        }),
        statementRanges: databaseStatementRangesV1,
        client: { presentDeviceStorageError(error) { throw error; } },
    }, 'target', 1);
    const gesture = { signal: new AbortController().signal };
    await console.setText('select 1');
    const run = console.run();
    const estimate = console.estimate();
    expect(estimate.action).toBe(run.action);
    expect(await estimate.controller.prepare(gesture)).toMatchObject({ input: {
        operation: 'statement.run', pricing: { kind: 'estimate' },
    } });
    estimate.controller.onSettled({ ok: true, result: { ok: true, operation: 'statement.run',
        results: [], cost: { estimatedBytes: '17179869184', preview: 'provider-issued-preview' },
    } });
    expect(console.execution.get('run').result).toMatchObject({ cost: { estimatedBytes: '17179869184' } });
    await console.setText('select 2');
    expect(await run.controller.prepare(gesture)).toEqual({ input: {
        operation: 'statement.run', mode: 'read', target: descriptor.target,
        statement: { sql: 'select 2', parameters: [] }, demand: { rows: 1 },
    } });
});

it('counts actual rows across uneven provider pages and resets for Write', async () => {
    const text = createConsoleState({ read: async () => null, write: async () => {} });
    const console = createConsole({
        consoleState: () => text, consoleSavedState: () => createConsoleSavedState(),
        target: () => ({
            ...descriptor, engine: 'bigquery',
            capabilities: [{ operation: 'statement.run', available: true, pricing: 'provider_bytes' }],
        }),
        statementRanges: databaseStatementRangesV1,
        client: { presentDeviceStorageError(error) { throw error; } },
    }, 'target', 10);
    const gesture = { signal: new AbortController().signal };
    const run = console.run();
    const next = console.next();
    const settlePage = (control: typeof run, values: number[], cursor?: string) =>
        control.controller.onSettled({ ok: true, result: { ok: true, operation: 'statement.run', results: [{
            columns: [{ name: 'value', nativeType: 'INT64', semanticType: 'integer' }],
            rows: values.map(value => ({ cells: [{ type: 'integer', value: String(value) }] })),
            completeness: cursor ? { complete: false, reason: 'page', continuation: {
                kind: 'provider', input: 'original', request: { kind: 'page', cursor },
            } } : { complete: true },
        }] } });
    await console.setText('select value from selected');
    expect(await run.controller.prepare(gesture)).toMatchObject({ input: { mode: 'read' } });
    settlePage(run, [1, 2], 'second-page');
    expect(await next.controller.prepare(gesture)).toMatchObject({ input: { pricing: { kind: 'page', cursor: 'second-page' } } });
    settlePage(next, [3], 'third-page');
    expect.soft(console.execution.get('run').rowOffset).toBe(2);
    expect(await next.controller.prepare(gesture)).toMatchObject({ input: { pricing: { kind: 'page', cursor: 'third-page' } } });
    settlePage(next, [4, 5]);
    expect.soft(console.execution.get('run').rowOffset).toBe(3);
    await console.setText('update selected set value = 0 where value = 5');
    console.setMode('write');
    expect(await run.controller.prepare(gesture)).toMatchObject({ input: { mode: 'write' } });
    run.controller.onSettled({ ok: true, result: { ok: true, operation: 'statement.run', results: [{
        columns: [], rows: [], affectedRows: '1', completeness: { complete: true },
    }] } });
    expect(console.execution.get('run').rowOffset).toBeUndefined();
});

it('reopens a priced revision and uses its pinned request without one-time pricing input', async () => {
    const text = createConsoleState({ read: async () => null, write: async () => {} });
    const target = { kind: 'connection', ownerAccountId: 'owner', connectionId: 'bigquery' } as const;
    const console = createConsole({
        consoleState: () => text, consoleSavedState: () => createConsoleSavedState(), target: () => ({
            ...descriptor, target, engine: 'bigquery', capabilities: [{ operation: 'statement.run', available: true, pricing: 'provider_bytes' }],
        }),
        statementRanges: databaseStatementRangesV1,
        client: { presentDeviceStorageError(error) { throw error; } },
    }, 'target', 1);
    const ref = { ownerAccountId: 'owner', rowId: 'saved:2', revision: 2 };
    await console.openSaved({ ...ref, queryId: 'saved', label: 'Saved query', connectionRef: target, sql: 'select 1',
        parameters: [], visibility: 'private', contentDigest: 'a'.repeat(64), status: 'draft', access: 'owner',
    });
    const prepared = await console.run().controller.prepare({ signal: new AbortController().signal });
    expect(prepared).toEqual({ input: { operation: 'statement.run', mode: 'read', savedQuery: ref,
        parameters: [], demand: { rows: 1 },
    } });
});
