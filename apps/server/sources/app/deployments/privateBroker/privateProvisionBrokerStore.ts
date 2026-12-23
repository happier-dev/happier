import type { Pool } from 'pg';
import { z } from 'zod/mini';

import { HomeConnectionDescriptorV1Schema, type HomeConnectionDescriptorV1 } from '@happier-dev/protocol/auth/accountDirectory';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import type { PrivateBrokerCredentialEnvelopeV1 } from '@happier-dev/protocol/crypto/xWingBoxV1';
import { PrivateBrokerCredentialEnvelopeV1Schema } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { DeploymentIdentifierV1Schema } from '@happier-dev/protocol/deployments/deploymentIdentifiersV1';
import { AcquireResultV1Schema, type AcquireResultV1 } from '@happier-dev/protocol/machines/managed/providerFactsV1';

const install = `
    CREATE TABLE IF NOT EXISTS broker_provision_enrollment (
        broker_id text NOT NULL,
        home_id text NOT NULL,
        account_id text NOT NULL,
        funding_grant_id text NOT NULL,
        wrapping_key_id text NOT NULL,
        wrapping_public_key text NOT NULL,
        account_signing_public_key text NOT NULL,
        PRIMARY KEY (broker_id, funding_grant_id)
    );
    CREATE TABLE IF NOT EXISTS broker_provision_funding_grant (
        broker_id text NOT NULL,
        home_id text NOT NULL,
        account_id text NOT NULL,
        funding_grant_id text NOT NULL,
        billing_adjustment_key text NOT NULL,
        provider_id text NOT NULL,
        resource_tier text NOT NULL,
        rate_micros_per_hour bigint NOT NULL CHECK (rate_micros_per_hour > 0),
        max_lease_seconds bigint NOT NULL CHECK (max_lease_seconds > 0),
        reserved_credits bigint NOT NULL CHECK (reserved_credits > 0),
        max_spend_micros bigint NOT NULL CHECK (max_spend_micros > 0),
        withdrawn boolean NOT NULL DEFAULT false,
        PRIMARY KEY (broker_id, funding_grant_id),
        UNIQUE (broker_id, billing_adjustment_key),
        FOREIGN KEY (broker_id, funding_grant_id)
            REFERENCES broker_provision_enrollment (broker_id, funding_grant_id)
    );
    CREATE TABLE IF NOT EXISTS broker_provision_funded_provider (
        broker_id text NOT NULL,
        funding_grant_id text NOT NULL,
        e2b_template_id text NOT NULL,
        PRIMARY KEY (broker_id, funding_grant_id),
        FOREIGN KEY (broker_id, funding_grant_id)
            REFERENCES broker_provision_funding_grant (broker_id, funding_grant_id)
    );
    CREATE TABLE IF NOT EXISTS broker_provision_home_descriptor (
        broker_id text NOT NULL,
        funding_grant_id text NOT NULL,
        home_id text NOT NULL,
        descriptor jsonb NOT NULL,
        PRIMARY KEY (broker_id, funding_grant_id),
        FOREIGN KEY (broker_id, funding_grant_id)
            REFERENCES broker_provision_funding_grant (broker_id, funding_grant_id)
    );
    CREATE TABLE IF NOT EXISTS broker_provision_arm (
        broker_id text NOT NULL,
        home_id text NOT NULL,
        account_id text NOT NULL,
        funding_grant_id text NOT NULL,
        arm_id text NOT NULL,
        automation_id text NOT NULL,
        template_version bigint NOT NULL CHECK (template_version > 0),
        trigger_id text NOT NULL,
        serialized_arm text NOT NULL,
        withdrawn boolean NOT NULL DEFAULT false,
        PRIMARY KEY (broker_id, arm_id),
        FOREIGN KEY (broker_id, funding_grant_id)
            REFERENCES broker_provision_funding_grant (broker_id, funding_grant_id)
    );
    CREATE TABLE IF NOT EXISTS broker_provision_operation (
        operation_id text PRIMARY KEY,
        broker_id text NOT NULL,
        home_id text NOT NULL,
        account_id text NOT NULL,
        funding_grant_id text NOT NULL,
        arm_id text NOT NULL,
        automation_id text NOT NULL,
        template_version bigint NOT NULL,
        trigger_id text NOT NULL,
        scheduled_for bigint NOT NULL,
        digest text NOT NULL,
        provider_id text NOT NULL,
        e2b_template_id text NOT NULL,
        resource_tier text NOT NULL,
        rate_micros_per_hour bigint NOT NULL,
        max_lease_seconds bigint NOT NULL,
        reserved_credits bigint NOT NULL,
        max_spend_micros bigint NOT NULL,
        expires_at bigint NOT NULL CHECK (expires_at > 0),
        result jsonb,
        completion jsonb,
        UNIQUE (broker_id, funding_grant_id),
        FOREIGN KEY (broker_id, arm_id) REFERENCES broker_provision_arm (broker_id, arm_id)
    );
    CREATE TABLE IF NOT EXISTS broker_provision_withdrawal (
        broker_id text NOT NULL,
        arm_id text NOT NULL,
        result jsonb,
        PRIMARY KEY (broker_id, arm_id),
        FOREIGN KEY (broker_id, arm_id) REFERENCES broker_provision_arm (broker_id, arm_id)
    );
    CREATE TABLE IF NOT EXISTS broker_provision_provider_credential (
        broker_id text NOT NULL,
        provider_id text NOT NULL CHECK (provider_id = 'e2b'),
        envelope jsonb NOT NULL,
        PRIMARY KEY (broker_id, provider_id)
    );`;

export type PrivateProvisionReservation = Readonly<{
    providerId: string;
    e2bTemplateId: string;
    resourceTier: string;
    rateMicrosPerHour: number;
    maxLeaseSeconds: number;
    reservedCredits: number;
    maxSpendMicros: number;
}>;
export type PrivateProvisionEnrollment = Readonly<{
    brokerId: string;
    homeId: string;
    accountId: string;
    fundingGrantId: string;
    wrappingKeyId: string;
    wrappingPublicKey: string;
    accountSigningPublicKey: string;
}>;
export type PrivateProvisionFundingGrant = PrivateProvisionReservation & Readonly<{
    brokerId: string;
    homeId: string;
    accountId: string;
    fundingGrantId: string;
    billingAdjustmentKey: string;
}>;
export type PrivateProvisionHomeConnection = Readonly<{
    brokerId: string;
    homeId: string;
    fundingGrantId: string;
    descriptor: HomeConnectionDescriptorV1;
}>;
export type PrivateProvisionArm = Readonly<{
    brokerId: string;
    homeId: string;
    accountId: string;
    fundingGrantId: string;
    armId: string;
    automationId: string;
    templateVersion: number;
    triggerId: string;
    serializedArm: string;
}>;
export type PrivateProvisionArmSelector = Omit<PrivateProvisionArm, 'serializedArm'>;
export type PrivateProvisionProviderCredential = Readonly<{
    brokerId: string;
    providerId: 'e2b';
    envelope: PrivateBrokerCredentialEnvelopeV1;
}>;
export type PrivateProvisionConsumeInput = PrivateProvisionArmSelector & Readonly<{
    scheduledFor: number;
    operationId: string;
    digest: string;
    leaseExpiresAt: number;
    reservation: PrivateProvisionReservation;
}>;
export type PrivateProvisionPersistedOperation = Readonly<{
    operationId: string;
    arm: PrivateProvisionArm;
    fundingGrant: PrivateProvisionFundingGrant;
    expiresAt: number;
    result: unknown;
    completion: unknown;
}>;

export const privateProvisionErasureCleanupOutcomeSchema = z.strictObject({
    state: z.literal('cleaned'),
    runId: DeploymentIdentifierV1Schema,
    managedId: z.uuid(),
});
type PrivateProvisionErasureCleanupOutcome = z.output<typeof privateProvisionErasureCleanupOutcomeSchema>;

/** The provider refused the create, so this operation never held a resource. Matches `operationKeepsArm` below. */
export function isProviderRefusedProvisionResult(result: unknown): boolean {
    return typeof result === 'object' && result !== null && (result as { kind?: unknown }).kind === 'rejected';
}

type EnrollmentRow = {
    broker_id: string; home_id: string; account_id: string; funding_grant_id: string;
    wrapping_key_id: string; wrapping_public_key: string; account_signing_public_key: string;
};
type FundingRow = {
    broker_id: string; home_id: string; account_id: string; funding_grant_id: string; billing_adjustment_key: string;
    provider_id: string; e2b_template_id: string; resource_tier: string; rate_micros_per_hour: string; max_lease_seconds: string;
    reserved_credits: string; max_spend_micros: string; withdrawn: boolean;
};
type HomeDescriptorRow = { broker_id: string; funding_grant_id: string; home_id: string; descriptor: unknown };
type ArmRow = {
    broker_id: string; home_id: string; account_id: string; funding_grant_id: string; arm_id: string;
    automation_id: string; template_version: string; trigger_id: string; serialized_arm: string; withdrawn: boolean;
};
type OperationRow = {
    operation_id: string; broker_id: string; home_id: string; account_id: string; funding_grant_id: string;
    arm_id: string; automation_id: string; template_version: string; trigger_id: string; scheduled_for: string;
    digest: string; provider_id: string; resource_tier: string; rate_micros_per_hour: string;
    e2b_template_id: string; max_lease_seconds: string; reserved_credits: string; max_spend_micros: string;
    expires_at: string; result: unknown; completion: unknown;
};
type OutcomeRow = { digest: string; result: unknown };
type WithdrawalOutcomeRow = { result: unknown };
type ProviderCredentialRow = { broker_id: string; provider_id: string; envelope: unknown };
type ProvisionAdmissionRow = ArmRow & {
    enrollment: EnrollmentRow | null;
    funding: FundingRow | null;
    credential: ProviderCredentialRow | null;
};
type FundingAdmissionRow = EnrollmentRow & {
    funding: FundingRow | null;
    credential: ProviderCredentialRow | null;
};

/**
 * An admitted operation keeps its sealed arm only while a provider resource may exist for it: until the exact
 * erasure cleanup is recorded. A provider-refused create never held one (`isProviderRefusedProvisionResult`). Both shred paths use this.
 */
const operationKeepsArm = `EXISTS (SELECT 1 FROM broker_provision_operation operation
    WHERE operation.broker_id = arm.broker_id AND operation.arm_id = arm.arm_id
        AND operation.result ->> 'state' IS DISTINCT FROM 'cleaned'
        AND operation.result ->> 'kind' IS DISTINCT FROM 'rejected')`;

const fundedGrantRows = `SELECT f.broker_id, f.home_id, f.account_id, f.funding_grant_id,
    f.billing_adjustment_key, f.provider_id, p.e2b_template_id, f.resource_tier,
    f.rate_micros_per_hour::text, f.max_lease_seconds::text, f.reserved_credits::text, f.max_spend_micros::text, f.withdrawn
    FROM broker_provision_funding_grant f
    JOIN broker_provision_funded_provider p ON p.broker_id = f.broker_id AND p.funding_grant_id = f.funding_grant_id`;

function wholePositive(value: number, field: string): void {
    if (!Number.isSafeInteger(value) || value <= 0) throw new TypeError(`${field} must be a positive safe integer`);
}
function allocationExpiresAt(now: number, maxLeaseSeconds: number): number {
    wholePositive(now, 'broker clock');
    wholePositive(maxLeaseSeconds, 'maxLeaseSeconds');
    const durationMs = maxLeaseSeconds * 1_000;
    if (!Number.isSafeInteger(durationMs) || durationMs > Number.MAX_SAFE_INTEGER - now) {
        throw new TypeError('Private broker allocation deadline is not representable');
    }
    return now + durationMs;
}
function assertReservation(reservation: PrivateProvisionReservation): void {
    if (!reservation.e2bTemplateId.trim()) throw new TypeError('e2bTemplateId must not be empty');
    wholePositive(reservation.rateMicrosPerHour, 'rateMicrosPerHour');
    wholePositive(reservation.maxLeaseSeconds, 'maxLeaseSeconds');
    wholePositive(reservation.reservedCredits, 'reservedCredits');
    wholePositive(reservation.maxSpendMicros, 'maxSpendMicros');
}
function serializable(value: unknown): string {
    const json = JSON.stringify(value);
    if (json === undefined) throw new TypeError('Broker result must be JSON serializable');
    return json;
}
function enrollmentFromRow(row: EnrollmentRow): PrivateProvisionEnrollment {
    return { brokerId: row.broker_id, homeId: row.home_id, accountId: row.account_id, fundingGrantId: row.funding_grant_id,
        wrappingKeyId: row.wrapping_key_id, wrappingPublicKey: row.wrapping_public_key, accountSigningPublicKey: row.account_signing_public_key };
}
function fundingFromRow(row: FundingRow): PrivateProvisionFundingGrant {
    return { brokerId: row.broker_id, homeId: row.home_id, accountId: row.account_id, fundingGrantId: row.funding_grant_id,
        billingAdjustmentKey: row.billing_adjustment_key, providerId: row.provider_id, e2bTemplateId: row.e2b_template_id,
        resourceTier: row.resource_tier,
        rateMicrosPerHour: Number(row.rate_micros_per_hour), maxLeaseSeconds: Number(row.max_lease_seconds),
        reservedCredits: Number(row.reserved_credits), maxSpendMicros: Number(row.max_spend_micros) };
}
function homeConnectionFromRow(row: HomeDescriptorRow): PrivateProvisionHomeConnection | undefined {
    const parsed = HomeConnectionDescriptorV1Schema.safeParse(row.descriptor);
    return !parsed.success || parsed.data.homeServerIdentityId !== row.home_id ? undefined : {
        brokerId: row.broker_id,
        homeId: row.home_id,
        fundingGrantId: row.funding_grant_id,
        descriptor: parsed.data,
    };
}
function armFromRow(row: ArmRow): PrivateProvisionArm {
    return { brokerId: row.broker_id, homeId: row.home_id, accountId: row.account_id, fundingGrantId: row.funding_grant_id,
        armId: row.arm_id, automationId: row.automation_id, templateVersion: Number(row.template_version),
        triggerId: row.trigger_id, serializedArm: row.serialized_arm };
}
function providerCredentialFromRow(row: ProviderCredentialRow): PrivateProvisionProviderCredential | undefined {
    if (row.provider_id !== 'e2b') return undefined;
    const parsed = PrivateBrokerCredentialEnvelopeV1Schema.safeParse(row.envelope);
    return parsed.success ? { brokerId: row.broker_id, providerId: 'e2b', envelope: parsed.data } : undefined;
}
function sameEnrollment(left: PrivateProvisionEnrollment, right: PrivateProvisionEnrollment): boolean {
    return left.homeId === right.homeId && left.accountId === right.accountId && left.wrappingKeyId === right.wrappingKeyId
        && left.wrappingPublicKey === right.wrappingPublicKey && left.accountSigningPublicKey === right.accountSigningPublicKey;
}
function sameFunding(left: PrivateProvisionFundingGrant, right: PrivateProvisionFundingGrant): boolean {
    return left.homeId === right.homeId && left.accountId === right.accountId && left.billingAdjustmentKey === right.billingAdjustmentKey
        && left.providerId === right.providerId && left.e2bTemplateId === right.e2bTemplateId
        && left.resourceTier === right.resourceTier
        && left.rateMicrosPerHour === right.rateMicrosPerHour && left.maxLeaseSeconds === right.maxLeaseSeconds
        && left.reservedCredits === right.reservedCredits && left.maxSpendMicros === right.maxSpendMicros;
}
function sameArm(left: PrivateProvisionArm, right: PrivateProvisionArm): boolean {
    return left.homeId === right.homeId && left.accountId === right.accountId && left.fundingGrantId === right.fundingGrantId
        && left.automationId === right.automationId && left.templateVersion === right.templateVersion
        && left.triggerId === right.triggerId && left.serializedArm === right.serializedArm;
}
function sameArmSelector(left: PrivateProvisionArm, right: PrivateProvisionArmSelector): boolean {
    return left.brokerId === right.brokerId && left.homeId === right.homeId && left.accountId === right.accountId
        && left.fundingGrantId === right.fundingGrantId && left.armId === right.armId
        && left.automationId === right.automationId && left.templateVersion === right.templateVersion
        && left.triggerId === right.triggerId;
}
function sameOperation(row: OperationRow, input: PrivateProvisionConsumeInput): boolean {
    return row.operation_id === input.operationId && row.broker_id === input.brokerId && row.home_id === input.homeId
        && row.account_id === input.accountId && row.funding_grant_id === input.fundingGrantId && row.arm_id === input.armId
        && row.automation_id === input.automationId && Number(row.template_version) === input.templateVersion
        && row.trigger_id === input.triggerId && Number(row.scheduled_for) === input.scheduledFor && row.digest === input.digest
        && row.provider_id === input.reservation.providerId && row.resource_tier === input.reservation.resourceTier
        && row.e2b_template_id === input.reservation.e2bTemplateId
        && Number(row.rate_micros_per_hour) === input.reservation.rateMicrosPerHour
        && Number(row.max_lease_seconds) === input.reservation.maxLeaseSeconds
        && Number(row.reserved_credits) === input.reservation.reservedCredits
        && Number(row.max_spend_micros) === input.reservation.maxSpendMicros;
}
function sameOperationArm(row: OperationRow, arm: PrivateProvisionArm): boolean {
    return arm.brokerId === row.broker_id && arm.homeId === row.home_id && arm.accountId === row.account_id
        && arm.fundingGrantId === row.funding_grant_id && arm.armId === row.arm_id
        && arm.automationId === row.automation_id && arm.templateVersion === Number(row.template_version)
        && arm.triggerId === row.trigger_id;
}
function sameOperationFunding(row: OperationRow, funding: PrivateProvisionFundingGrant): boolean {
    return funding.brokerId === row.broker_id && funding.homeId === row.home_id && funding.accountId === row.account_id
        && funding.fundingGrantId === row.funding_grant_id && funding.providerId === row.provider_id
        && funding.e2bTemplateId === row.e2b_template_id
        && funding.resourceTier === row.resource_tier && funding.rateMicrosPerHour === Number(row.rate_micros_per_hour)
        && funding.maxLeaseSeconds === Number(row.max_lease_seconds)
        && funding.reservedCredits === Number(row.reserved_credits)
        && funding.maxSpendMicros === Number(row.max_spend_micros);
}

/** Private authority for finite funding, a signed arm, and the native receipt. */
export async function connectPrivateProvisionBrokerStore(pool: Pool, input: Readonly<{ now?: () => number }> = {}) {
    await pool.query(install);
    const now = input.now ?? (() => Date.now());
    const readFunding = async (brokerId: string, fundingGrantId: string) => {
        const { rows } = await pool.query<FundingRow>(`${fundedGrantRows}
            WHERE f.broker_id = $1 AND f.funding_grant_id = $2`, [brokerId, fundingGrantId]);
        return rows[0];
    };
    const readArm = async (brokerId: string, armId: string) => {
        const { rows } = await pool.query<ArmRow>(`SELECT broker_id, home_id, account_id, funding_grant_id, arm_id,
            automation_id, template_version, trigger_id, serialized_arm, withdrawn FROM broker_provision_arm
            WHERE broker_id = $1 AND arm_id = $2`, [brokerId, armId]);
        return rows[0];
    };
    const readOperation = async (operationId: string): Promise<OperationRow | undefined> => {
        const { rows } = await pool.query<OperationRow>(`SELECT operation_id, broker_id, home_id, account_id,
            funding_grant_id, arm_id, automation_id, template_version, trigger_id, scheduled_for, digest,
            provider_id, e2b_template_id, resource_tier, rate_micros_per_hour, max_lease_seconds, reserved_credits,
            max_spend_micros, expires_at, result, completion FROM broker_provision_operation WHERE operation_id = $1`, [operationId]);
        return rows[0];
    };
    const readOutcome = async (operationId: string): Promise<OutcomeRow | undefined> => {
        const operation = await readOperation(operationId);
        return operation === undefined ? undefined : { digest: operation.digest, result: operation.result };
    };
    const readWithdrawalOutcome = async (brokerId: string, armId: string): Promise<WithdrawalOutcomeRow | undefined> => {
        const { rows } = await pool.query<WithdrawalOutcomeRow>(
            'SELECT result FROM broker_provision_withdrawal WHERE broker_id = $1 AND arm_id = $2', [brokerId, armId]);
        return rows[0];
    };
    const readProviderCredential = async (brokerId: string, providerId: 'e2b'): Promise<PrivateProvisionProviderCredential | undefined> => {
        const { rows } = await pool.query<ProviderCredentialRow>(`SELECT broker_id, provider_id, envelope
            FROM broker_provision_provider_credential WHERE broker_id = $1 AND provider_id = $2`, [brokerId, providerId]);
        return rows[0] === undefined ? undefined : providerCredentialFromRow(rows[0]);
    };
    const readHomeConnectionDescriptor = async (brokerId: string, fundingGrantId: string): Promise<PrivateProvisionHomeConnection | undefined> => {
        const { rows } = await pool.query<HomeDescriptorRow>(`SELECT broker_id, funding_grant_id, home_id, descriptor
            FROM broker_provision_home_descriptor WHERE broker_id = $1 AND funding_grant_id = $2`, [brokerId, fundingGrantId]);
        return rows[0] === undefined ? undefined : homeConnectionFromRow(rows[0]);
    };
    const pinnedOperationFromRow = async (operation: OperationRow): Promise<PrivateProvisionPersistedOperation | undefined> => {
        const expiresAt = Number(operation.expires_at);
        if (!Number.isSafeInteger(expiresAt) || expiresAt <= 0) return undefined;
        const currentArm = await readArm(operation.broker_id, operation.arm_id);
        const currentFunding = await readFunding(operation.broker_id, operation.funding_grant_id);
        if (currentArm === undefined || currentFunding === undefined) return undefined;
        const arm = armFromRow(currentArm);
        const fundingGrant = fundingFromRow(currentFunding);
        return sameOperationArm(operation, arm) && sameOperationFunding(operation, fundingGrant)
            ? { operationId: operation.operation_id, arm, fundingGrant, expiresAt,
                result: operation.result, completion: operation.completion }
            : undefined;
    };
    return {
        async pinVerifiedEnrollment(enrollment: PrivateProvisionEnrollment): Promise<boolean> {
            const inserted = await pool.query(`INSERT INTO broker_provision_enrollment (
                broker_id, home_id, account_id, funding_grant_id, wrapping_key_id, wrapping_public_key, account_signing_public_key
            ) VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT DO NOTHING`, [
                enrollment.brokerId, enrollment.homeId, enrollment.accountId, enrollment.fundingGrantId,
                enrollment.wrappingKeyId, enrollment.wrappingPublicKey, enrollment.accountSigningPublicKey,
            ]);
            if (inserted.rowCount === 1) return true;
            const { rows } = await pool.query<EnrollmentRow>(`SELECT broker_id, home_id, account_id, funding_grant_id,
                wrapping_key_id, wrapping_public_key, account_signing_public_key FROM broker_provision_enrollment
                WHERE broker_id = $1 AND funding_grant_id = $2`, [enrollment.brokerId, enrollment.fundingGrantId]);
            return rows[0] !== undefined && sameEnrollment(enrollmentFromRow(rows[0]), enrollment);
        },
        async readEnrollment(input: Pick<PrivateProvisionEnrollment, 'brokerId' | 'fundingGrantId'>): Promise<PrivateProvisionEnrollment | undefined> {
            const { rows } = await pool.query<EnrollmentRow>(`SELECT broker_id, home_id, account_id, funding_grant_id,
                wrapping_key_id, wrapping_public_key, account_signing_public_key FROM broker_provision_enrollment
                WHERE broker_id = $1 AND funding_grant_id = $2`, [input.brokerId, input.fundingGrantId]);
            return rows[0] === undefined ? undefined : enrollmentFromRow(rows[0]);
        },
        async readFundingGrant(input: Pick<PrivateProvisionFundingGrant, 'brokerId' | 'fundingGrantId'>): Promise<PrivateProvisionFundingGrant | undefined> {
            const row = await readFunding(input.brokerId, input.fundingGrantId);
            return row === undefined || row.withdrawn ? undefined : fundingFromRow(row);
        },
        async pinHomeConnectionDescriptor(connection: PrivateProvisionHomeConnection): Promise<boolean> {
            const descriptor = HomeConnectionDescriptorV1Schema.parse(connection.descriptor);
            if (descriptor.homeServerIdentityId !== connection.homeId) return false;
            const inserted = await pool.query(`INSERT INTO broker_provision_home_descriptor (
                broker_id, funding_grant_id, home_id, descriptor
            ) SELECT $1, $2, $3, $4::jsonb FROM broker_provision_funding_grant
            WHERE broker_id = $1 AND funding_grant_id = $2 AND home_id = $3 AND NOT withdrawn
            ON CONFLICT DO NOTHING`, [
                connection.brokerId, connection.fundingGrantId, connection.homeId, serializable(descriptor),
            ]);
            if (inserted.rowCount === 1) return true;
            const current = await readHomeConnectionDescriptor(connection.brokerId, connection.fundingGrantId);
            return current !== undefined && current.homeId === connection.homeId
                && createCanonicalJsonSigningInput(current.descriptor) === createCanonicalJsonSigningInput(descriptor);
        },
        async readHomeConnectionDescriptor(input: Pick<PrivateProvisionHomeConnection, 'brokerId' | 'fundingGrantId'>): Promise<PrivateProvisionHomeConnection | undefined> {
            return await readHomeConnectionDescriptor(input.brokerId, input.fundingGrantId);
        },
        async readPinnedArm(input: Pick<PrivateProvisionArm, 'brokerId' | 'armId'>): Promise<Readonly<{
            arm: PrivateProvisionArm; withdrawn: boolean;
        }> | undefined> {
            const current = await readArm(input.brokerId, input.armId);
            return current === undefined ? undefined : { arm: armFromRow(current), withdrawn: current.withdrawn };
        },
        async readFundingAdmission(input: Readonly<{
            brokerId: string; fundingGrantId: string; providerId: 'e2b';
        }>) {
            const { rows } = await pool.query<FundingAdmissionRow>(`SELECT e.*,
                row_to_json(f) AS funding, row_to_json(c) AS credential
                FROM broker_provision_enrollment e
                LEFT JOIN (${fundedGrantRows}) f ON f.broker_id = e.broker_id AND f.funding_grant_id = e.funding_grant_id
                LEFT JOIN broker_provision_provider_credential c ON c.broker_id = e.broker_id AND c.provider_id = $3
                WHERE e.broker_id = $1 AND e.funding_grant_id = $2`, [input.brokerId, input.fundingGrantId, input.providerId]);
            const row = rows[0];
            if (!row) return undefined;
            return {
                enrollment: enrollmentFromRow(row),
                fundingGrant: row.funding && !row.funding.withdrawn ? fundingFromRow(row.funding) : undefined,
                providerCredential: row.credential ? providerCredentialFromRow(row.credential) : undefined,
            };
        },
        async readProvisionAdmission(input: Pick<PrivateProvisionArm, 'brokerId' | 'armId'>) {
            const { rows } = await pool.query<ProvisionAdmissionRow>(`SELECT a.*,
                row_to_json(e) AS enrollment, row_to_json(f) AS funding, row_to_json(c) AS credential
                FROM broker_provision_arm a
                LEFT JOIN broker_provision_enrollment e ON e.broker_id = a.broker_id AND e.funding_grant_id = a.funding_grant_id
                LEFT JOIN (${fundedGrantRows}) f ON f.broker_id = a.broker_id AND f.funding_grant_id = a.funding_grant_id
                LEFT JOIN broker_provision_provider_credential c ON c.broker_id = a.broker_id AND c.provider_id = f.provider_id
                WHERE a.broker_id = $1 AND a.arm_id = $2`, [input.brokerId, input.armId]);
            const row = rows[0];
            if (!row) return undefined;
            return {
                arm: armFromRow(row),
                withdrawn: row.withdrawn,
                enrollment: row.enrollment ? enrollmentFromRow(row.enrollment) : undefined,
                fundingGrant: row.funding && !row.funding.withdrawn ? fundingFromRow(row.funding) : undefined,
                providerCredential: row.credential ? providerCredentialFromRow(row.credential) : undefined,
            };
        },
        async readProvisionOperation(input: Readonly<{ brokerId: string; operationId: string }>): Promise<PrivateProvisionPersistedOperation | undefined> {
            const operation = await readOperation(input.operationId);
            return operation === undefined || operation.broker_id !== input.brokerId
                ? undefined
                : await pinnedOperationFromRow(operation);
        },
        async pinOperatorFundingGrant(grant: PrivateProvisionFundingGrant): Promise<boolean> {
            assertReservation(grant);
            await pool.query(`INSERT INTO broker_provision_funding_grant (
                broker_id, home_id, account_id, funding_grant_id, billing_adjustment_key, provider_id, resource_tier,
                rate_micros_per_hour, max_lease_seconds, reserved_credits, max_spend_micros
            ) SELECT $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11 FROM broker_provision_enrollment
            WHERE broker_id = $1 AND home_id = $2 AND account_id = $3 AND funding_grant_id = $4 ON CONFLICT DO NOTHING`, [
                grant.brokerId, grant.homeId, grant.accountId, grant.fundingGrantId, grant.billingAdjustmentKey,
                grant.providerId, grant.resourceTier, grant.rateMicrosPerHour, grant.maxLeaseSeconds,
                grant.reservedCredits, grant.maxSpendMicros,
            ]);
            await pool.query(`INSERT INTO broker_provision_funded_provider (
                broker_id, funding_grant_id, e2b_template_id
            ) SELECT $1, $2, $3 FROM broker_provision_funding_grant
            WHERE broker_id = $1 AND funding_grant_id = $2 AND provider_id = 'e2b'
            ON CONFLICT DO NOTHING`, [grant.brokerId, grant.fundingGrantId, grant.e2bTemplateId]);
            const current = await readFunding(grant.brokerId, grant.fundingGrantId);
            return current !== undefined && !current.withdrawn && sameFunding(fundingFromRow(current), grant);
        },
        async pinProviderCredential(credential: PrivateProvisionProviderCredential): Promise<boolean> {
            const envelope = PrivateBrokerCredentialEnvelopeV1Schema.parse(credential.envelope);
            const inserted = await pool.query(`INSERT INTO broker_provision_provider_credential (broker_id, provider_id, envelope)
                VALUES ($1, $2, $3::jsonb)
                ON CONFLICT DO NOTHING`, [
                credential.brokerId, credential.providerId, serializable(envelope),
            ]);
            return inserted.rowCount === 1;
        },
        readProviderCredential,
        async pinVerifiedArm(arm: PrivateProvisionArm): Promise<boolean> {
            wholePositive(arm.templateVersion, 'templateVersion');
            const inserted = await pool.query(`INSERT INTO broker_provision_arm (
                broker_id, home_id, account_id, funding_grant_id, arm_id, automation_id, template_version, trigger_id, serialized_arm
            ) SELECT $1, $2, $3, $4, $5, $6, $7, $8, $9 FROM broker_provision_funding_grant
            WHERE broker_id = $1 AND home_id = $2 AND account_id = $3 AND funding_grant_id = $4 AND NOT withdrawn ON CONFLICT DO NOTHING`, [
                arm.brokerId, arm.homeId, arm.accountId, arm.fundingGrantId, arm.armId, arm.automationId,
                arm.templateVersion, arm.triggerId, arm.serializedArm,
            ]);
            if (inserted.rowCount === 1) return true;
            const current = await readArm(arm.brokerId, arm.armId);
            return current !== undefined && !current.withdrawn && sameArm(armFromRow(current), arm);
        },
        /**
         * Account erasure clears sealed arms that no operation keeps: never admitted, or refused by the provider. It
         * takes the arm row lock that allocation admission takes before inserting its operation; an operation whose
         * allocation may exist keeps the arm for its exact cleanup.
         */
        async closeAccountArms(homeId: string, accountId: string): Promise<void> {
            const client = await pool.connect();
            try {
                await client.query('BEGIN');
                await client.query(`SELECT 1 FROM broker_provision_arm WHERE home_id = $1 AND account_id = $2 FOR UPDATE`,
                    [homeId, accountId]);
                await client.query(`UPDATE broker_provision_arm arm SET withdrawn = true, serialized_arm = ''
                    WHERE arm.home_id = $1 AND arm.account_id = $2 AND arm.serialized_arm <> ''
                        AND NOT ${operationKeepsArm}`, [homeId, accountId]);
                await client.query('COMMIT');
            } catch (error) {
                await client.query('ROLLBACK').catch(() => undefined);
                throw error;
            } finally {
                client.release();
            }
        },
        async consumeWithdrawal(input: PrivateProvisionArmSelector): Promise<
            | Readonly<{ kind: 'withdrawn'; arm: PrivateProvisionArm }>
            | Readonly<{ kind: 'replay'; result: unknown }>
            | null
        > {
            wholePositive(input.templateVersion, 'templateVersion');
            const { rows } = await pool.query<ArmRow>(`WITH active AS (
                SELECT broker_id, home_id, account_id, funding_grant_id, arm_id, automation_id,
                    template_version, trigger_id, serialized_arm, withdrawn
                FROM broker_provision_arm
                WHERE broker_id = $1 AND home_id = $2 AND account_id = $3 AND funding_grant_id = $4
                    AND arm_id = $5 AND automation_id = $6 AND template_version = $7 AND trigger_id = $8
                    AND NOT withdrawn
                FOR UPDATE
            ), marked AS (
                UPDATE broker_provision_arm arm SET withdrawn = true
                FROM active
                WHERE arm.broker_id = active.broker_id AND arm.arm_id = active.arm_id
                RETURNING active.broker_id, active.home_id, active.account_id, active.funding_grant_id, active.arm_id,
                    active.automation_id, active.template_version, active.trigger_id, active.serialized_arm, true AS withdrawn
            ), recorded AS (
                INSERT INTO broker_provision_withdrawal (broker_id, arm_id)
                SELECT broker_id, arm_id FROM marked
                ON CONFLICT DO NOTHING
                RETURNING arm_id
            ) SELECT marked.* FROM marked CROSS JOIN recorded`, [
                input.brokerId, input.homeId, input.accountId, input.fundingGrantId, input.armId,
                input.automationId, input.templateVersion, input.triggerId,
            ]);
            if (rows[0]) return { kind: 'withdrawn', arm: armFromRow(rows[0]) };

            const current = await readArm(input.brokerId, input.armId);
            if (!current || !current.withdrawn || !sameArmSelector(armFromRow(current), input)) return null;
            const outcome = await readWithdrawalOutcome(input.brokerId, input.armId);
            return outcome?.result !== null && outcome?.result !== undefined
                ? { kind: 'replay', result: outcome.result }
                : { kind: 'withdrawn', arm: armFromRow(current) };
        },
        async consumeProvision(input: PrivateProvisionConsumeInput): Promise<
            | Readonly<{ kind: 'consumed'; arm: PrivateProvisionArm; fundingGrant: PrivateProvisionFundingGrant; expiresAt: number }>
            | Readonly<{ kind: 'in_progress'; arm: PrivateProvisionArm; fundingGrant: PrivateProvisionFundingGrant; expiresAt: number;
                nativeResult?: AcquireResultV1 }>
            | Readonly<{ kind: 'replay'; result: unknown }>
            | null
        > {
            wholePositive(input.templateVersion, 'templateVersion');
            wholePositive(input.scheduledFor, 'scheduledFor');
            assertReservation(input.reservation);
            wholePositive(input.leaseExpiresAt, 'leaseExpiresAt');
            const admittedAt = now();
            const expiresAt = Math.min(input.leaseExpiresAt, allocationExpiresAt(admittedAt, input.reservation.maxLeaseSeconds));
            const { rows } = await pool.query<ArmRow & FundingRow>(`WITH active AS (
                SELECT a.broker_id, a.home_id, a.account_id, a.funding_grant_id, a.arm_id, a.automation_id,
                    a.template_version, a.trigger_id, a.serialized_arm, a.withdrawn, f.billing_adjustment_key,
                    f.provider_id, p.e2b_template_id, f.resource_tier, f.rate_micros_per_hour, f.max_lease_seconds,
                    f.reserved_credits, f.max_spend_micros
                FROM broker_provision_arm a JOIN broker_provision_funding_grant f
                    ON f.broker_id = a.broker_id AND f.funding_grant_id = a.funding_grant_id
                JOIN broker_provision_funded_provider p
                    ON p.broker_id = f.broker_id AND p.funding_grant_id = f.funding_grant_id
                WHERE a.broker_id = $1 AND a.home_id = $2 AND a.account_id = $3 AND a.funding_grant_id = $4
                    AND a.arm_id = $5 AND a.automation_id = $6 AND a.template_version = $7 AND a.trigger_id = $8
                    AND NOT a.withdrawn AND NOT f.withdrawn AND f.provider_id = $12 AND f.resource_tier = $13
                    AND f.rate_micros_per_hour = $14 AND f.max_lease_seconds = $15 AND f.reserved_credits = $16 AND f.max_spend_micros = $17
                    AND p.e2b_template_id = $18 AND $19::bigint > $20::bigint
                FOR UPDATE OF a, f
            ), consumed AS (
                INSERT INTO broker_provision_operation (
                    operation_id, broker_id, home_id, account_id, funding_grant_id, arm_id, automation_id, template_version,
                    trigger_id, scheduled_for, digest, provider_id, resource_tier, rate_micros_per_hour, max_lease_seconds,
                    reserved_credits, max_spend_micros, e2b_template_id, expires_at
                ) SELECT $10, $1, $2, $3, $4, $5, $6, $7, $8, $9, $11, $12, $13, $14, $15, $16, $17, $18, $19 FROM active
                ON CONFLICT DO NOTHING RETURNING operation_id
            ) SELECT active.* FROM active CROSS JOIN consumed`, [
                input.brokerId, input.homeId, input.accountId, input.fundingGrantId, input.armId, input.automationId,
                input.templateVersion, input.triggerId, input.scheduledFor, input.operationId, input.digest,
                input.reservation.providerId, input.reservation.resourceTier, input.reservation.rateMicrosPerHour,
                input.reservation.maxLeaseSeconds, input.reservation.reservedCredits, input.reservation.maxSpendMicros,
                input.reservation.e2bTemplateId, expiresAt, admittedAt,
            ]);
            if (rows[0]) return { kind: 'consumed', arm: armFromRow(rows[0]), fundingGrant: fundingFromRow(rows[0]), expiresAt };
            const previous = await readOperation(input.operationId);
            if (previous === undefined || !sameOperation(previous, input)) return null;
            const native = AcquireResultV1Schema.safeParse(previous.result);
            if (previous.result != null && !native.success) return { kind: 'replay', result: previous.result };

            // Withdrawal affects a later admission. This operation was admitted before a
            // lost broker response, so it may only resume through the provider's existing
            // managed-id reconciliation boundary with its original private facts.
            const persisted = await pinnedOperationFromRow(previous);
            return persisted !== undefined
                ? { kind: 'in_progress', arm: persisted.arm, fundingGrant: persisted.fundingGrant, expiresAt: persisted.expiresAt,
                    ...(native.success ? { nativeResult: native.data } : {}) }
                : null;
        },
        readOutcome,
        async hasArmOperation(arm: PrivateProvisionArmSelector): Promise<boolean> {
            const { rows } = await pool.query<{ admitted: boolean }>(`SELECT EXISTS (SELECT 1 FROM broker_provision_operation
                WHERE broker_id = $1 AND home_id = $2 AND account_id = $3 AND arm_id = $4) AS admitted`,
            [arm.brokerId, arm.homeId, arm.accountId, arm.armId]);
            return rows[0]?.admitted === true;
        },
        /** Preserve the exact cleanup acknowledgement without retaining the sealed arm or guest receipt. */
        async settleErasureCleanup(input: Readonly<{
            operationId: string;
            arm: PrivateProvisionArmSelector;
            outcome: PrivateProvisionErasureCleanupOutcome;
        }>): Promise<boolean> {
            const client = await pool.connect();
            const scope = [input.arm.brokerId, input.arm.homeId, input.arm.accountId, input.arm.armId];
            try {
                await client.query('BEGIN');
                // Serialize with provision admission and with cleanup of any other operation of this arm.
                await client.query(`SELECT 1 FROM broker_provision_arm
                    WHERE broker_id = $1 AND home_id = $2 AND account_id = $3 AND arm_id = $4 FOR UPDATE`, scope);
                const recorded = await client.query(`UPDATE broker_provision_operation SET result = $6::jsonb
                    WHERE broker_id = $1 AND home_id = $2 AND account_id = $3 AND arm_id = $4 AND operation_id = $5`,
                [...scope, input.operationId, serializable(input.outcome)]);
                if (recorded.rowCount !== 1) {
                    await client.query('ROLLBACK');
                    return false;
                }
                await client.query(`UPDATE broker_provision_arm arm SET withdrawn = true,
                    serialized_arm = CASE WHEN ${operationKeepsArm} THEN arm.serialized_arm ELSE '' END
                    WHERE arm.broker_id = $1 AND arm.home_id = $2 AND arm.account_id = $3 AND arm.arm_id = $4`, scope);
                await client.query('COMMIT');
                return true;
            } catch (error) {
                await client.query('ROLLBACK').catch(() => undefined);
                throw error;
            } finally {
                client.release();
            }
        },
        async recordNativeProvisionResult(operationId: string, result: AcquireResultV1): Promise<void> {
            // Before guest enrollment this column carries the native acquisition result. Once sealed, it carries the receipt.
            const updated = await pool.query(`UPDATE broker_provision_operation SET result = $2::jsonb
                WHERE operation_id = $1 AND (result IS NULL OR (result ? 'kind'
                    AND (result ->> 'kind' IN ('unknown', 'pending') OR result = $2::jsonb)))`,
            [operationId, serializable(result)]);
            if (updated.rowCount !== 1) throw new Error('Private provision operation already has a different result');
        },
        async settleProvision(operationId: string, result: unknown): Promise<boolean> {
            const updated = await pool.query(`UPDATE broker_provision_operation SET result = $2::jsonb
                WHERE operation_id = $1 AND (result IS NULL OR result = ($2::jsonb -> 'nativeResult')) RETURNING operation_id`,
                [operationId, serializable(result)]);
            return updated.rowCount === 1;
        },
        async settleCompletion(operationId: string, result: unknown): Promise<unknown | undefined> {
            await pool.query(`UPDATE broker_provision_operation SET completion = $2::jsonb
                WHERE operation_id = $1 AND completion IS NULL`, [operationId, serializable(result)]);
            return (await readOperation(operationId))?.completion;
        },
        async readWithdrawalOutcome(input: Pick<PrivateProvisionArm, 'brokerId' | 'armId'>): Promise<unknown | undefined> {
            return (await readWithdrawalOutcome(input.brokerId, input.armId))?.result;
        },
        async settleWithdrawal(input: Pick<PrivateProvisionArm, 'brokerId' | 'armId'>, result: unknown): Promise<boolean> {
            const updated = await pool.query(`UPDATE broker_provision_withdrawal SET result = $3::jsonb
                WHERE broker_id = $1 AND arm_id = $2 AND result IS NULL RETURNING arm_id`, [input.brokerId, input.armId, serializable(result)]);
            return updated.rowCount === 1;
        },
    };
}
