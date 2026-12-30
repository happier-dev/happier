import { randomBytes } from 'node:crypto';
import { expect, it } from 'vitest';

import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';

import { createBrokerTestDatabase } from './privateBroker.testFixture';
import { createPrivateDeploymentBroker } from './privateDeploymentBroker';

// First credential store (8b480ea7d63) and first computer form store (22a7cb144f2).
const oldStore = `
    CREATE TABLE IF NOT EXISTS broker_credential_binding (
        resource_id text PRIMARY KEY,
        revision bigint NOT NULL CHECK (revision > 0),
        scope jsonb NOT NULL,
        target jsonb NOT NULL,
        signing_public_key text NOT NULL,
        proof_lifetime_ms bigint NOT NULL CHECK (proof_lifetime_ms > 0),
        envelope jsonb,
        withdrawn boolean NOT NULL DEFAULT false
    );
    CREATE TABLE IF NOT EXISTS broker_operation (
        operation_id uuid PRIMARY KEY,
        resource_id text NOT NULL REFERENCES broker_credential_binding(resource_id),
        credential_revision bigint NOT NULL,
        digest text NOT NULL,
        result jsonb
    );
    CREATE TABLE IF NOT EXISTS broker_computer_form (
        broker_id text NOT NULL,
        arm_id text NOT NULL,
        home_id text NOT NULL,
        account_id text NOT NULL,
        serialized_arm text NOT NULL,
        withdrawn boolean NOT NULL DEFAULT false,
        PRIMARY KEY (broker_id, arm_id)
    );
    CREATE TABLE IF NOT EXISTS broker_computer_operation (
        operation_id text PRIMARY KEY,
        broker_id text NOT NULL,
        arm_id text NOT NULL,
        scheduled_for bigint NOT NULL,
        provider_id text,
        launch jsonb,
        lease_expires_at bigint,
        expires_at bigint,
        result jsonb,
        completion jsonb,
        UNIQUE (broker_id, arm_id, scheduled_for),
        FOREIGN KEY (broker_id, arm_id) REFERENCES broker_computer_form (broker_id, arm_id)
    );`;

it('starts twice from a restored Broker database with older credentials, forms and operations', async () => {
    const storage = await createBrokerTestDatabase();
    const { publicKey, secretKey: privateKey } = await createXWingDraft11Recipient(randomBytes(32));
    const key = { keyId: 'test-key', publicKey, privateKey };
    try {
        await storage.database.exec(oldStore);
        await storage.database.exec(`
            INSERT INTO broker_credential_binding (resource_id, revision, scope, target, signing_public_key, proof_lifetime_ms, envelope)
            VALUES ('older-credential', 2, '{}', '{}', 'synthetic', 60000, '{"ciphertext":"old-envelope"}');
            INSERT INTO broker_operation (operation_id, resource_id, credential_revision, digest, result)
            VALUES ('97e6a959-f99b-442a-8fdc-f5b947d2c946', 'older-credential', 2, 'digest', '{"ok":true}');
            INSERT INTO broker_computer_form (broker_id, arm_id, home_id, account_id, serialized_arm)
            VALUES ('broker', 'older-arm', 'home', 'account', 'old-form');
            INSERT INTO broker_computer_operation (operation_id, broker_id, arm_id, scheduled_for, result)
            VALUES ('older-operation', 'broker', 'older-arm', 100, '{"state":"cleaned"}');
        `);

        for (const _start of [1, 2]) {
            const broker = await createPrivateDeploymentBroker({ databaseUrl: storage.url, brokerId: 'broker', key, submissionTokens: [] });
            try {
                await broker.app.ready();
                const credential = await storage.database.query(`
                    SELECT binding.envelope, operation.result, column_info.is_nullable
                    FROM broker_credential_binding binding JOIN broker_operation operation USING (resource_id)
                    JOIN information_schema.columns column_info ON column_info.table_schema = 'public'
                      AND column_info.table_name = 'broker_credential_binding' AND column_info.column_name = 'proof_lifetime_ms'
                    WHERE binding.resource_id = 'older-credential'`);
                expect(credential.rows).toEqual([{ envelope: { ciphertext: 'old-envelope' }, result: { ok: true }, is_nullable: 'YES' }]);
                const form = await storage.database.query(`
                    SELECT form.serialized_arm, form.withdrawal_receipt, operation.result
                    FROM broker_computer_form form JOIN broker_computer_operation operation USING (broker_id, arm_id)
                    WHERE form.arm_id = 'older-arm'`);
                expect(form.rows).toEqual([{ serialized_arm: 'old-form', withdrawal_receipt: null, result: { state: 'cleaned' } }]);
            } finally {
                await broker.close();
            }
        }
    } finally {
        privateKey.fill(0);
        await storage.close();
    }
});
