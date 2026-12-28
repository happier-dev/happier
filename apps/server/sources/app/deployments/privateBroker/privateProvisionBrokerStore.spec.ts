import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { HomeComputerLaunch } from '@/app/sandboxes/homeComputeProviders';

import { createBrokerTestDatabase } from './privateBroker.testFixture';
import { closeBrokerAccount } from './privateBrokerAccountStore';
import { connectPrivateProvisionBrokerStore } from './privateProvisionBrokerStore';

const entry = (provider: string) => ({ provider,
    launch: { provider: { pluginId: 'happier.machine.boat', localId: 'boat' }, schemaVersion: 1, choices: { at: provider } } }) as const;
const first = entry('first');
const refusal = { kind: 'rejected', code: 'credential_unavailable' } as const;
const receipt = { state: 'withdrawn' };
const homeId = `srv_${'d'.repeat(32)}`;

describe('private provision broker store', () => {
    let storage: Awaited<ReturnType<typeof createBrokerTestDatabase>>;
    let pool: Pool;
    let store: Awaited<ReturnType<typeof connectPrivateProvisionBrokerStore>>;
    let now: number;

    beforeEach(async () => {
        now = Date.UTC(2027, 0, 1, 0, 0, 1);
        storage = await createBrokerTestDatabase();
        pool = new Pool({ connectionString: storage.url });
        const sql = vi.spyOn(pool, 'query');
        store = await connectPrivateProvisionBrokerStore(pool, { now: () => now });
        expect.soft(sql.mock.calls, 'one private schema bootstrap round trip').toHaveLength(1);
        sql.mockRestore();
    });
    afterEach(async () => {
        await pool.end();
        await storage.close();
    });

    async function pin(name: string, accountId = 'account-d') {
        const form = { brokerId: 'private-broker', armId: randomUUID(), homeId, accountId, serializedArm: `sealed-${name}` };
        await expect(store.pinForm(form)).resolves.toBe(true);
        /** One due time of the form, and how the Home asks for its computer. */
        const due = (scheduledFor = now) => {
            const operationId = `${form.armId}:${scheduledFor}`;
            const leaseExpiresAt = now + 300_000;
            const { brokerId, armId } = form;
            return { brokerId, armId, scheduledFor, operationId,
                ask: (at: { provider: string; launch: HomeComputerLaunch | null }) => store.consumeProvision({
                    brokerId, armId, scheduledFor, operationId, leaseExpiresAt, maxLeaseSeconds: 3_600, ...at }) };
        };
        return { form, due };
    }

    it('gives a computer to another entry only after the first one refused it, and never twice', async () => {
        const { ask, operationId } = (await pin('moves')).due();
        await expect(ask(first)).resolves.toMatchObject({ kind: 'admitted', operation: { launch: first.launch } });
        await expect(ask(entry('second')), 'the first entry has not answered').resolves.toBeNull();
        await store.recordNativeProvisionResult(operationId, 'first', refusal);
        const moved = await Promise.all([ask(entry('second')), ask(entry('third'))]);
        expect(moved.filter(Boolean)).toEqual([expect.objectContaining({ kind: 'admitted' })]);
        const at = moved[0] ? 'second' : 'third';
        await expect(store.recordNativeProvisionResult(operationId, 'first', refusal), 'an entry that was left has no say').rejects.toThrow();
        // A lost answer: from here on this entry may hold the computer, so its refusal frees nothing.
        await expect(ask(entry(at))).resolves.toMatchObject({ kind: 'admitted', nativeResult: { kind: 'unknown' } });
        await expect(store.recordNativeProvisionResult(operationId, at, refusal)).rejects.toThrow();
        await expect(ask(entry('fourth'))).resolves.toBeNull();
        await expect(store.readOperation(operationId)).resolves.toMatchObject(entry(at));
        // The operator took the entry off the list: what is there goes on with the launch it was made with.
        await expect(ask({ provider: at, launch: null })).resolves.toMatchObject({ kind: 'admitted', operation: { launch: entry(at).launch } });

        const withdrawn = await pin('withdrawn');
        const waiting = withdrawn.due();
        await waiting.ask(first);
        await store.recordNativeProvisionResult(waiting.operationId, 'first', refusal);
        await store.withdrawForm(withdrawn.form.brokerId, withdrawn.form.armId, receipt);
        await expect(waiting.ask(entry('second'))).resolves.toBeNull();
    });

    it('records an unavailable provider only on fresh admission and replays its refusal until the operation moves', async () => {
        const { ask, operationId } = (await pin('unavailable')).due();
        const unavailable = { provider: 'first', launch: null };
        const answer = { kind: 'refused', code: 'provider_unavailable' };
        await expect(ask(unavailable)).resolves.toEqual(answer);
        await expect(store.readOperation(operationId)).resolves.toBeUndefined();
        await expect(ask(first)).resolves.toEqual(answer);
        await expect(ask({ ...unavailable, provider: 'elsewhere' })).resolves.toBeNull();
        await expect(ask(entry('second'))).resolves.toMatchObject({ kind: 'admitted', operation: { provider: 'second' } });
        await expect(ask(unavailable)).resolves.toBeNull();
        await expect(ask(entry('third'))).resolves.toBeNull();
    });

    it('admits every due time of a form once, and answers a repeated request with what it made', async () => {
        const { due } = await pin('repeats');
        const tonight = due();
        await expect(tonight.ask(first)).resolves.toMatchObject({ kind: 'admitted', operation: { expiresAt: now + 300_000 } });
        const racing = due(now + 1);
        const answers = await Promise.all([racing.ask(first), racing.ask(entry('second'))]);
        expect(answers.filter(Boolean), 'two requests for one due time').toHaveLength(1);

        const nativeResult = { kind: 'bound' as const, resource: { contributionRef: first.launch.provider, schemaVersion: 1, value: { sandboxId: 'sandbox-a' } } };
        await store.recordNativeProvisionResult(tonight.operationId, 'first', nativeResult);
        await store.settleProvision(tonight.operationId, { nativeResult });
        await expect(tonight.ask(first)).resolves.toEqual({ kind: 'replay', result: { nativeResult } });

        // Its computer is gone again. That closes this due time, not the form.
        await store.settleCleanup({ ...tonight, outcome: { state: 'cleaned' }, erasure: false });
        await expect(tonight.ask(first)).resolves.toBeNull();
        await expect(due(now + 86_400_000).ask(first)).resolves.toMatchObject({ kind: 'admitted' });
    });

    it('never makes the computer of a due time that was closed before', async () => {
        const { due } = await pin('closed');
        const closed = due();
        await expect(store.closeUnmade({ ...closed, erasure: false })).resolves.toBe(true);
        await expect(closed.ask(first)).resolves.toBeNull();
        await expect(store.readCleaned(closed.operationId)).resolves.toEqual({ state: 'cleaned' });
        const made = due(now + 1);
        await made.ask(first);
        await expect(store.closeUnmade({ ...made, erasure: false }), 'there may be a computer').resolves.toBe(false);
    });

    it('starts nothing from a form that was turned off, and does not take it back', async () => {
        const { form, due } = await pin('off');
        await store.withdrawForm(form.brokerId, form.armId, receipt);
        await expect(due().ask(first)).resolves.toBeNull();
        await expect(store.pinForm(form)).resolves.toBe(false);
        await expect(store.readForm(form.brokerId, form.armId), 'nothing of the Workflow is left, only that it is off').resolves
            .toEqual({ withdrawn: true, withdrawalReceipt: receipt, form: { ...form, serializedArm: '' } });
    });

    it('keeps a form that was turned off only until its last computer is gone', async () => {
        const { form, due } = await pin('running');
        const { brokerId, armId } = form;
        const sealed = async () => (await store.readForm(brokerId, armId))?.form.serializedArm;
        const [made, refused] = [due(), due(now + 1)];
        for (const { ask } of [made, refused]) await ask(first);
        await store.withdrawForm(brokerId, armId, receipt);
        await expect(sealed()).resolves.toBe('sealed-running');
        await expect(due(now + 2).ask(first), 'no new due time starts').resolves.toBeNull();
        await store.settleCleanup({ ...made, outcome: { state: 'cleaned' }, erasure: false });
        await expect(sealed(), 'the other request is still open').resolves.toBe('sealed-running');
        // The provider made nothing for it, and the Home closes that due time.
        await store.recordNativeProvisionResult(refused.operationId, 'first', refusal);
        await expect(store.closeUnmade({ ...refused, erasure: false })).resolves.toBe(true);
        await expect(sealed()).resolves.toBe('');
    });

    it('takes a Broker database from before it kept receipts', async () => {
        const { form } = await pin('older');
        await pool.query('ALTER TABLE broker_computer_form DROP COLUMN withdrawal_receipt');
        await pool.query('UPDATE broker_computer_form SET withdrawn = true');
        const reopened = await connectPrivateProvisionBrokerStore(pool);
        await expect(reopened.readForm(form.brokerId, form.armId), 'without a receipt the form stays, to sign one').resolves
            .toEqual({ withdrawn: true, withdrawalReceipt: null, form });
        await reopened.withdrawForm(form.brokerId, form.armId, receipt);
        await expect(reopened.readForm(form.brokerId, form.armId)).resolves
            .toMatchObject({ withdrawalReceipt: receipt, form: { serializedArm: '' } });
    });

    it('empties on Account close every form whose computers are gone or were never made', async () => {
        const { due: dueRefused, form: refusedForm } = await pin('refused');
        const refused = dueRefused();
        await refused.ask(first);
        await store.recordNativeProvisionResult(refused.operationId, 'first', refusal);
        // The create outcome is unconfirmed: a sandbox may exist, so the exact cleanup owner keeps the form.
        const { due: dueUncertain, form: uncertainForm } = await pin('uncertain');
        const uncertain = dueUncertain();
        await uncertain.ask(first);
        await store.recordNativeProvisionResult(uncertain.operationId, 'first', { kind: 'unknown',
            recovery: { reference: 'sandbox-uncertain', reason: 'e2b_acquisition_unconfirmed' } });
        const { form: otherForm } = await pin('other', 'account-other');

        await closeBrokerAccount(pool, { homeId, accountId: 'account-d' }, client => store.eraseAccountForms(client, homeId, 'account-d'));

        const read = (form: typeof refusedForm) => store.readForm(form.brokerId, form.armId);
        expect.soft(await read(refusedForm)).toMatchObject({ withdrawn: true, form: { serializedArm: '' } });
        expect.soft(await read(uncertainForm)).toMatchObject({ withdrawn: true, form: { serializedArm: 'sealed-uncertain' } });
        expect.soft(await read(otherForm)).toMatchObject({ withdrawn: false, form: { serializedArm: 'sealed-other' } });
        await expect(store.pinForm({ ...refusedForm, armId: randomUUID() }), 'a form that arrives after the close').resolves.toBe(false);

        await store.settleCleanup({ ...uncertain, outcome: { state: 'cleaned', providerResource: { sandboxId: 'sandbox-uncertain' } }, erasure: true });
        expect(await read(uncertainForm)).toMatchObject({ form: { serializedArm: '' } });
        await expect(store.readCleaned(uncertain.operationId), 'an erased Account leaves no computer name behind').resolves.toEqual({ state: 'cleaned' });
    });
});
