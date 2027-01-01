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

const setNote = (id: number) => `update items set note = $1 where id = ${id}`;
it.each([
    { edit: 'swaps two statements and their spacing', from: [`${setNote(1)} `, setNote(2)], to: [`${setNote(2)} `, setNote(1)], sent: ['beta', 'alpha'] },
    { edit: 'swaps them back to the first order', from: [setNote(2), `${setNote(1)} `], to: [setNote(1), `\n${setNote(2)} `], sent: ['beta', 'alpha'] },
    { edit: 'swaps two statements and changes both', from: [setNote(1), setNote(2)], to: [`${setNote(2)} and true`, `${setNote(1)} and true`], sent: [null, null] },
    { edit: 'swaps two statements and changes one', from: [setNote(1), setNote(2)], to: [`${setNote(2)} and true`, setNote(1)], sent: [null, 'alpha'] },
    { edit: 'changes one statement in place', from: [setNote(1), setNote(2)], to: [setNote(3), setNote(2)], sent: ['alpha', 'beta'] },
    { edit: 'changes the first of two equal statements', from: [setNote(1), setNote(1)], to: [setNote(3), setNote(1)], sent: ['alpha', 'beta'] },
    { edit: 'removes one of two equal statements', from: [setNote(1), setNote(1)], to: [setNote(1)], sent: [null] },
    { edit: 'adds a third equal statement', from: [setNote(1), setNote(1)], to: [setNote(1), setNote(1), setNote(1)], sent: [null, null, null] },
    { edit: 'copies the second statement before the first', from: [setNote(1), setNote(2)], to: [setNote(2), setNote(1), setNote(2)], sent: [null, 'alpha', null] },
    { edit: 'adds a statement before the others', from: [setNote(1), setNote(2)], to: [setNote(4), ` ${setNote(1)}`, setNote(2)], sent: [null, 'alpha', 'beta'] },
    { edit: 'removes a statement and changes the other', from: [setNote(1), setNote(2)], to: [`${setNote(2)} and true`], sent: [null] },
])('sends a typed value only with the statement it was typed for when one edit $edit', async ({ from, to, sent }) => {
    const text = createConsoleState({ read: async () => null, write: async () => {} });
    const console = createConsole({ consoleState: () => text, consoleSavedState: () => createConsoleSavedState(),
        target: () => ({ ...descriptor, engine: 'postgresql' }), statementRanges: databaseStatementRangesV1,
        client: { presentDeviceStorageError(error) { throw error; } } }, 'target');
    await console.setText(from.map(sql => `${sql};`).join('\n'));
    console.setMode('write');
    console.setParameters([[{ type: 'text', value: 'alpha' }], [{ type: 'text', value: 'beta' }]]);
    console.setEditorText(to.map(sql => `${sql};`).join('\n'));
    const typed = console.selectedStatements('write').map((statement, index) => console.readStatementInputs(index, statement.slots)[0]);
    expect(typed).toMatchObject(sent.map(value => value === null ? undefined : { text: value }));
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
    // A field nobody filled is no empty text and no NULL: nothing is sent.
    for (const inputs of [[], [{ type: 'integer' as const, text: '7' }]]) {
        console.setStatementInputs(0, inputs);
        expect(await console.run().controller.prepare({ signal: new AbortController().signal })).toBeNull();
        expect(console.execution.get('run').error).toEqual({ code: 'invalid_parameters', message: 'missing_parameter_value' });
    }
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


it.each(['late rows', 'late engine error', 'late page', 'settled page'] as const)(
    'opens another saved query on the same connection without showing its predecessor’s %s',
    async scenario => {
        const text = createConsoleState({ read: async () => null, write: async () => {} });
        const connectionRef = { ownerAccountId: 'owner', connectionId: 'connection' };
        const console = createConsole({
            consoleState: () => text, consoleSavedState: () => createConsoleSavedState(),
            target: () => ({ ...descriptor, target: { kind: 'connection', ...connectionRef } }),
            statementRanges: databaseStatementRangesV1,
            client: { presentDeviceStorageError(error) { throw error; } },
        }, 'target', 1);
        const savedQuery = (queryId: string, sql: string): Parameters<typeof console.openSaved>[0] => ({
            ...connectionRef, queryId, sql, rowId: queryId + ':1', revision: 1, label: queryId, connectionRef,
            parameters: [], visibility: 'private', contentDigest: 'a'.repeat(64), status: 'verified', access: 'owner',
        });
        const first = savedQuery('first', 'select 1');
        const second = savedQuery('second', 'select 2');
        const pageResult = (value: string) => ({
            ok: true, operation: 'statement.run', results: [{
                columns: [{ name: 'value', nativeType: 'INT', semanticType: 'integer' }],
                rows: [{ cells: [{ type: 'integer', value }] }],
                completeness: { complete: false, reason: 'page', continuation: {
                    kind: 'rerun', snapshot: false, input: 'original', demand: { rows: 1, window: { kind: 'rows', offset: 1 } },
                } },
            }],
        } as const);
        const firstPage = pageResult('1');
        const run = console.run();
        const next = console.next();
        const gesture = { signal: run.signal! };
        await console.openSaved(first);
        expect(await run.controller.prepare(gesture)).toMatchObject({ input: { savedQuery: { rowId: first.rowId } } });

        const alreadyPaged = scenario === 'late page' || scenario === 'settled page';
        if (alreadyPaged) {
            run.controller.onSettled({ ok: true, result: firstPage });
            expect(console.canContinue(console.execution.get('run').result)).toBe(true);
        }
        if (scenario === 'late page') {
            expect(await next.controller.prepare(gesture)).toMatchObject({ input: { savedQuery: { rowId: first.rowId } } });
        }

        await console.openSaved(second);
        expect(text.get().sql).toBe(second.sql);
        expect(console.execution.get('run')).toEqual({ mode: 'read', running: scenario !== 'settled page' });
        if (scenario !== 'settled page') {
            expect(gesture.signal.aborted).toBe(false);
            expect(await run.controller.prepare(gesture)).toBeNull();
        }
        if (scenario === 'late page') {
            next.controller.onSettled({ ok: true, result: pageResult('3') });
        } else if (scenario === 'late engine error') {
            run.controller.onSettled({ ok: true, result: { ok: false, status: 'failed', code: 'database_engine_error',
                cause: { source: 'engine', code: '395', message: 'Read failed' } } });
        } else if (scenario === 'late rows') {
            run.controller.onSettled({ ok: true, result: firstPage });
        }

        expect(console.execution.get('run')).toEqual({ mode: 'read', running: false });
        expect(await next.controller.prepare(gesture)).toBeNull();
        expect(text.get().history).toEqual([{ sql: first.sql, finishedAt: expect.any(Number),
            ...(scenario === 'late engine error' ? { failed: true } : {}) }]);

        expect(await run.controller.prepare(gesture)).toMatchObject({ input: { savedQuery: { rowId: second.rowId } } });
        const secondPage = pageResult('2');
        run.controller.onSettled({ ok: true, result: secondPage });
        expect(console.execution.get('run').result).toEqual(secondPage);
        expect(await next.controller.prepare(gesture)).toMatchObject({ input: { savedQuery: { rowId: second.rowId } } });
    },
);

it.each([
    {
        name: 'engine error',
        settlement: { ok: true, result: { ok: false, status: 'failed', code: 'database_engine_error',
            cause: { source: 'engine', code: '23514', message: 'Check constraint failed', position: 8 } } },
        error: { code: 'database_engine_error', sentAsWrite: true, transactionNotCommitted: true },
        history: { failed: true },
    },
    {
        name: 'native unknown outcome',
        settlement: { ok: true, result: { ok: false, status: 'outcome_unknown', code: 'database_outcome_unknown',
            cause: { source: 'transport', code: 'ECONNRESET', message: 'Connection reset during COMMIT' } } },
        error: { code: 'database_outcome_unknown', sentAsWrite: true, outcomeUnknown: true },
    },
    {
        name: 'host unknown outcome',
        settlement: { ok: false, errorCode: 'action_outcome_unknown', error: 'The Machine lost the receipt.',
            requestId: 'write-receipt', effectAttempted: true },
        error: { code: 'action_outcome_unknown', sentAsWrite: true, outcomeUnknown: true, requestId: 'write-receipt' },
    },
    {
        name: 'host refusal',
        settlement: { ok: false, errorCode: 'credential_scope_denied', error: 'Write access was refused.',
            failureCause: { phase: 'execution_authorization', errorClass: 'HttpStatusError',
                errorCode: 'machine_manage_required', httpStatus: 403 } },
        error: { code: 'credential_scope_denied', sentAsWrite: true, refusal: { code: 'credential_scope_denied' } },
    },
    {
        name: 'success',
        settlement: { ok: true, result: { ok: true, operation: 'statement.run', results: [] } },
        history: {},
    },
] as const)('reports a detached write $name without attaching it to the saved SQL', async scenario => {
    const text = createConsoleState({ read: async () => null, write: async () => {} });
    const connectionRef = { ownerAccountId: 'owner', connectionId: 'connection' };
    const console = createConsole({
        consoleState: () => text, consoleSavedState: () => createConsoleSavedState(),
        target: () => ({ ...descriptor, target: { kind: 'connection', ...connectionRef } }),
        statementRanges: databaseStatementRangesV1,
        client: { presentDeviceStorageError(error) { throw error; } },
    }, 'target');
    const write = 'update items set note = 1';
    await console.setText(write);
    console.setMode('write');
    const run = console.run();
    const gesture = { signal: run.signal! };
    expect(await run.controller.prepare(gesture)).toMatchObject({ input: { mode: 'write', statements: [{ sql: write }] } });

    await console.openSaved({ ...connectionRef, queryId: 'saved', rowId: 'saved:1', revision: 1, label: 'Saved',
        connectionRef, sql: 'select 2', parameters: [], visibility: 'private', contentDigest: 'a'.repeat(64),
        status: 'verified', access: 'owner' });
    run.controller.onSettled(scenario.settlement);

    // The write isn't the saved query's: its failure waits until the person is back in the Console.
    expect(console.execution.get('run')).toEqual({ mode: 'read', running: false });
    console.closeSaved();
    const state = console.execution.get('run');
    if ('error' in scenario) {
        expect(state).toMatchObject({ mode: 'read', running: false, error: scenario.error });
        expect(state.error).not.toHaveProperty('positionedIn');
        expect(state.error).not.toHaveProperty('range');
        expect(state.error).not.toHaveProperty('statementRange');
    } else {
        expect(state).toEqual({ mode: 'read', running: false });
    }
    expect(state).not.toHaveProperty('result');
    expect(state).not.toHaveProperty('rowOffset');
    expect(await console.next().controller.prepare(gesture)).toBeNull();
    expect(text.get().history).toEqual('history' in scenario
        ? [{ sql: write, finishedAt: expect.any(Number), ...scenario.history }]
        : []);

    await console.openSaved({ ...connectionRef, queryId: 'newer', rowId: 'newer:1', revision: 1, label: 'Newer',
        connectionRef, sql: 'select 3', parameters: [], visibility: 'private', contentDigest: 'a'.repeat(64),
        status: 'verified', access: 'owner' });
    await console.newQuery();
    expect(text.get().sql).toBe('');
    expect(console.execution.get('run')).toEqual(state);
});

it.each(['opened', 'saved'] as const)('keeps a failed Console write out of a query that is then %s', async how => {
    const text = createConsoleState({ read: async () => null, write: async () => {} });
    const connectionRef = { ownerAccountId: 'owner', connectionId: 'connection' };
    const console = createConsole({
        consoleState: () => text, consoleSavedState: () => createConsoleSavedState(),
        target: () => ({ ...descriptor, target: { kind: 'connection', ...connectionRef } }),
        statementRanges: databaseStatementRangesV1,
        client: { presentDeviceStorageError(error) { throw error; } },
    }, 'target');
    const run = console.run();
    const gesture = { signal: run.signal! };
    const failure = { ok: true, result: { ok: false, status: 'failed', code: 'database_engine_error',
        cause: { source: 'engine', code: '23514', message: 'Check constraint failed', position: 8 } } } as const;
    const query: Parameters<typeof console.openSaved>[0] = { ...connectionRef, queryId: 'saved', rowId: 'saved:1', revision: 1, label: 'Saved', connectionRef,
        sql: 'select 2', parameters: [], visibility: 'private', contentDigest: 'a'.repeat(64), status: 'draft', access: 'owner' };
    await console.setText('update items set note = 1');
    console.setMode('write');
    await run.controller.prepare(gesture);
    run.controller.onSettled(failure);
    expect(console.execution.get('run').error).toMatchObject({ message: 'Check constraint failed' });

    if (how === 'opened') await console.openSaved(query);
    else {
        await console.setText(query.sql);
        console.adoptSaved(query, query.sql);
    }
    expect(console.execution.get('run').error).toBeUndefined();

    console.setMode('read');
    await run.controller.prepare(gesture);
    run.controller.onSettled({ ok: true, result: { ok: true, operation: 'statement.run', results: [] } });
    expect(console.execution.get('run').error).toBeUndefined();

    console.closeSaved();
    expect(console.execution.get('run').error).toMatchObject({ message: 'Check constraint failed', sentAsWrite: true });
});

it('keeps the failure of the SQL that is then saved under its name', async () => {
    const text = createConsoleState({ read: async () => null, write: async () => {} });
    const connectionRef = { ownerAccountId: 'owner', connectionId: 'connection' };
    const console = createConsole({
        consoleState: () => text, consoleSavedState: () => createConsoleSavedState(),
        target: () => ({ ...descriptor, target: { kind: 'connection', ...connectionRef } }),
        statementRanges: databaseStatementRangesV1,
        client: { presentDeviceStorageError(error) { throw error; } },
    }, 'target');
    const run = console.run();
    const sql = 'select missing from items';
    await console.setText(sql);
    await run.controller.prepare({ signal: run.signal! });
    run.controller.onSettled({ ok: true, result: { ok: false, status: 'failed', code: 'database_engine_error',
        cause: { source: 'engine', code: '42703', message: 'Column missing' } } });
    console.adoptSaved({ ...connectionRef, queryId: 'saved', rowId: 'saved:1', revision: 1, label: 'Saved', connectionRef,
        parameters: [], visibility: 'private', contentDigest: 'a'.repeat(64), status: 'draft', access: 'owner' }, sql);
    expect(console.execution.get('run').error).toMatchObject({ message: 'Column missing' });
});

const adoptionConnection = { ownerAccountId: 'owner', connectionId: 'connection' };

function adoptionConsole(engine: 'bigquery' | 'sqlite' = 'bigquery') {
    const text = createConsoleState({ read: async () => null, write: async () => {} });
    return createConsole({
        consoleState: () => text, consoleSavedState: () => createConsoleSavedState(), target: () => ({
            ...descriptor, engine, target: { kind: 'connection', ...adoptionConnection },
            capabilities: [{ operation: 'statement.run', available: true, pricing: 'provider_bytes' }],
        }),
        statementRanges: databaseStatementRangesV1,
        client: { presentDeviceStorageError(error) { throw error; } },
    }, 'target', 1);
}

function adoptionQuery(sql: string, revision = 1): Parameters<ReturnType<typeof adoptionConsole>['openSaved']>[0] {
    return { ...adoptionConnection, queryId: 'query', rowId: 'query:' + revision, revision, label: 'Query',
        connectionRef: adoptionConnection, sql, parameters: [], visibility: 'private', contentDigest: 'a'.repeat(64),
        status: 'draft', access: 'owner' };
}

const adoptionPage = {
    ok: true, operation: 'statement.run', results: [{
        columns: [{ name: 'value', nativeType: 'INT64', semanticType: 'integer' }],
        rows: [{ cells: [{ type: 'integer', value: '1' }] }],
        completeness: { complete: false, reason: 'page', continuation: {
            kind: 'rerun', snapshot: false, input: 'original', demand: { rows: 1, window: { kind: 'rows', offset: 1 } },
        } },
    }],
} as const;

it.each([
    { name: 'the query that ran', draft: 'select 1', savedSql: 'select 1;', keepRows: true },
    { name: 'a different query', draft: 'select 1', savedSql: 'select 2', keepRows: false },
    { name: 'only the selection', draft: 'select 1 + 2', selected: 'select 1', savedSql: 'select 1', keepRows: false },
    { name: 'the full draft after a selection ran', draft: 'select 1 + 2', selected: 'select 1', savedSql: 'select 1 + 2', keepRows: true },
])('keeps rows and Next only when saving the draft the run started from ($name)', async ({ draft, selected, savedSql, keepRows }) => {
    const console = adoptionConsole();
    const run = console.run();
    const gesture = { signal: run.signal! };
    await console.setText(draft);
    if (selected !== undefined) console.setSelection({ start: 0, end: selected.length });
    expect(await run.controller.prepare(gesture)).toMatchObject({ input: { statement: { sql: selected ?? draft } } });
    run.controller.onSettled({ ok: true, result: adoptionPage });
    expect(console.execution.get('run').result).toEqual(adoptionPage);

    await console.setText(savedSql);
    const query = adoptionQuery(savedSql);
    expect(console.adoptSaved(query, query.sql)).toBe(true);
    expect(console.execution.get('run').result).toEqual(keepRows ? adoptionPage : undefined);
    const next = await console.next().controller.prepare(gesture);
    if (keepRows) {
        expect(next).toMatchObject({ input: { statement: { sql: selected ?? draft }, demand: { window: { offset: 1 } } } });
    } else {
        expect(next).toBeNull();
    }
});

it("keeps the selected read when a different statement's default changes", async () => {
    const console = adoptionConsole();
    const sql = 'select @other; select @picked';
    const picked = 'select @picked';
    const query = (revision: number, value: string) => ({
        ...adoptionQuery(sql, revision),
        parameters: [{ name: 'other', defaultValue: { type: 'text' as const, value } }],
    });
    await console.openSaved(query(1, 'north'));
    console.setStatementInputs(0, [undefined, { type: 'text', text: 'picked' }]);
    console.setSelection({ start: sql.indexOf(picked), end: sql.length });
    const run = console.run();
    const gesture = { signal: run.signal! };
    const operand = { sql: picked, parameters: [{ type: 'text', value: 'picked' }] };
    expect(await run.controller.prepare(gesture)).toMatchObject({ input: { statement: operand } });
    run.controller.onSettled({ ok: true, result: adoptionPage });
    console.setSelection({ start: 0, end: 0 });

    expect(console.adoptSaved(query(2, 'south'), sql)).toBe(true);
    expect(console.execution.get('run').result).toMatchObject(adoptionPage);
    expect(await console.next().controller.prepare(gesture)).toMatchObject({ input: { statement: operand } });
});

it('keeps a raw read when the Console value has a different spelling of the same float', async () => {
    const console = adoptionConsole();
    const sql = 'select @value as report';
    const query = {
        ...adoptionQuery(sql, 2), parameters: [{ name: 'value', defaultValue: { type: 'float' as const, value: 5 } }],
    };
    await console.openSaved({ ...adoptionQuery('select @value'), parameters: query.parameters });
    await console.setText(sql);
    console.setStatementInputs(0, [{ type: 'float', text: '5.0' }]);
    const run = console.run();
    const gesture = { signal: run.signal! };
    const operand = { sql, parameters: [{ type: 'float', value: 5 }] };
    expect(await run.controller.prepare(gesture)).toMatchObject({ input: { statement: operand } });
    run.controller.onSettled({ ok: true, result: adoptionPage });
    console.setStatementInputs(0, [{ type: 'float', text: '5' }]);

    expect(console.adoptSaved(query, sql)).toBe(true);
    expect(console.execution.get('run').result).toMatchObject(adoptionPage);
    expect(await console.next().controller.prepare(gesture)).toMatchObject({ input: { statement: operand } });
});

it.each([
    { action: 'run', change: 'SQL' },
    { action: 'run', change: 'parameter defaults' },
    { action: 'run', change: 'an inherited raw parameter default' },
    { action: 'explain', change: 'SQL' },
    { action: 'estimate', change: 'SQL' },
] as const)('drops a late $action answer after saving revised $change', async ({ action, change }) => {
    const console = adoptionConsole();
    const raw = change === 'an inherited raw parameter default';
    const defaultsChanged = raw || change === 'parameter defaults';
    const sql = defaultsChanged ? 'select @value' : 'select 1';
    const parameters = (value: string) => defaultsChanged
        ? [{ name: 'value', defaultValue: { type: 'integer' as const, value } }]
        : [];
    const first = { ...adoptionQuery(sql), parameters: parameters('1') };
    const rawSql = 'select @value as report';
    const second = { ...adoptionQuery(raw ? rawSql : defaultsChanged ? sql : 'select 2', 2), parameters: parameters('2') };
    await console.openSaved(first);
    if (raw) await console.setText(rawSql);
    const binding = console[action]();
    const gesture = { signal: binding.signal! };
    const prepared = await binding.controller.prepare(gesture);
    if (raw) {
        expect(prepared).toMatchObject({ input: { statement: { sql: rawSql, parameters: [{ type: 'integer', value: '1' }] } } });
    } else {
        expect(prepared).toMatchObject({ input: action === 'explain'
            ? { statement: { sql: first.sql }, operation: 'statement.explain' }
            : { savedQuery: { rowId: first.rowId }, ...(action === 'estimate' ? { pricing: { kind: 'estimate' } } : {}) },
        });
    }

    await console.setText(second.sql);
    expect(console.adoptSaved(second, second.sql)).toBe(true);
    expect(console.execution.get('run').running).toBe(true);
    const result = action === 'explain'
        ? { ok: true, operation: 'statement.explain', format: 'text', plan: 'Plan for first revision', completeness: { complete: true } }
        : action === 'estimate'
            ? { ok: true, operation: 'statement.run', results: [], cost: { estimatedBytes: '1', preview: 'first revision' } }
            : raw ? adoptionPage : { ...adoptionPage, provenance: { savedQuery: { ownerAccountId: first.ownerAccountId,
                rowId: first.rowId, revision: first.revision }, status: first.status } };
    binding.controller.onSettled({ ok: true, result });

    expect(console.execution.get('run')).toEqual({ mode: 'read', running: false });
    expect(await console.next().controller.prepare(gesture)).toBeNull();
    await console.openSaved(second);
    expect(await console.run().controller.prepare(gesture)).toMatchObject({ input: { savedQuery: { rowId: second.rowId } } });
});

it('preserves an uncertain write after adopting a query for different SQL', async () => {
    const console = adoptionConsole('sqlite');
    const run = console.run();
    const gesture = { signal: run.signal! };
    const update = 'update items set note = 1';
    const remove = 'delete from temp_items';
    const draft = 'select 1;\n' + update + ';\n' + remove + ';\nselect 2';
    await console.setText(draft);
    console.setSelection({ start: draft.indexOf(update), end: draft.indexOf(remove) + remove.length });
    console.setMode('write');
    expect(await run.controller.prepare(gesture)).toMatchObject({ input: {
        mode: 'write', statements: [{ sql: update }, { sql: remove }],
    } });

    const query = adoptionQuery('select 2');
    await console.setText(query.sql);
    expect(console.adoptSaved(query, query.sql)).toBe(true);
    run.controller.onSettled({ ok: false, errorCode: 'action_outcome_unknown', error: 'Confirmation unavailable',
        requestId: 'write-receipt', effectAttempted: true });
    expect(console.execution.get('run')).toEqual({ mode: 'read', running: false });
    console.closeSaved();
    expect(console.execution.get('run').error).toMatchObject({ code: 'action_outcome_unknown', sentAsWrite: true,
        outcomeUnknown: true, requestId: 'write-receipt' });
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
