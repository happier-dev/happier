import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { hostedRealtimeBridgeProviderId } from '@/voice/providers/hostedRealtimeBridge';

import { applyPostgresMigrations } from '../prismaMigrations';

// Real PostgreSQL boundary; temporary tables isolate plan fixtures from retained data.
// SQL mirrors the named Prisma reads in presence/timeout, homeMonitorWorker,
// deploymentWorker and hostedVoiceLeaseSweeper, including their relation predicates.
describe.skipIf(process.env.HAPPIER_DB_PROVIDER !== 'postgres')('Stage 1 worker index plans', () => {
    const client = new Client({ connectionString: process.env.DATABASE_URL });
    const schema = `worker_index_${randomUUID().replaceAll('-', '')}`;
    beforeAll(async () => {
        await client.connect();
        await client.query(`CREATE SCHEMA ${schema}`);
        await client.query(`SET search_path TO ${schema}`);
        await applyPostgresMigrations({
            db: { exec: (sql) => client.query(sql), query: (sql) => client.query(sql) },
            migrationsDir: fileURLToPath(new URL('../../prisma/migrations', import.meta.url)),
        });
        await client.query(`
            CREATE TEMP TABLE "Machine" (id text PRIMARY KEY, "accountId" text, active boolean, "revokedAt" timestamp, "replacedByMachineId" text, "lastActiveAt" timestamp);
            CREATE TEMP TABLE "Session" (id text PRIMARY KEY, "accountId" text, active boolean, "archivedAt" timestamp, "lastActiveAt" timestamp, "updatedAt" timestamp);
            CREATE TEMP TABLE "SessionPin" ("sessionId" text PRIMARY KEY);
            CREATE TEMP TABLE "Automation" (id text PRIMARY KEY, enabled boolean, "deletedAt" timestamp);
            CREATE TEMP TABLE "AutomationTrigger" (id text PRIMARY KEY, "automationId" text, kind "AutomationTriggerKind", enabled boolean, "deletedAt" timestamp, "watcherMachineId" text, "eventPluginId" text, "eventLocalId" text, "scheduledAt" timestamp);
            CREATE TEMP TABLE "Deployment" (id text PRIMARY KEY, "environmentId" text, state text, "acceptedControllerMachineId" text, "acceptedHostedOperation" jsonb, "startedAt" timestamp);
            CREATE TEMP TABLE "VoiceSessionLease" (id text PRIMARY KEY, "providerId" text, "claimedAt" timestamp, "endedAt" timestamp, "expiresAt" timestamp, "lastHeartbeatAt" timestamp, "providerConversationId" text);
            CREATE TEMP TABLE "VoiceConversation" (id text PRIMARY KEY, "leaseId" text UNIQUE);
            INSERT INTO "Machine" SELECT lpad(i::text,8,'0'), 'a', i>19800, NULL, NULL, timestamp '2026-01-01' FROM generate_series(1,20000) i;
            INSERT INTO "Session" SELECT lpad(i::text,8,'0'), 'a', i>19700, CASE WHEN i%7=0 THEN timestamp '2026-01-01' END, timestamp '2026-01-01'+ i*interval '1 second', timestamp '2026-01-01'+ i*interval '1 second' FROM generate_series(1,20000) i;
            INSERT INTO "Automation" SELECT i::text, i>19800, NULL FROM generate_series(1,20000) i;
            INSERT INTO "AutomationTrigger" SELECT lpad(i::text,8,'0'), i::text, CASE WHEN i>19800 THEN 'pluginEvent'::"AutomationTriggerKind" ELSE 'schedule'::"AutomationTriggerKind" END, true, NULL, NULL, 'monitor', 'home-monitor', timestamp '2026-01-01'+i*interval '1 second' FROM generate_series(1,20000) i;
            INSERT INTO "Deployment" SELECT lpad(i::text,8,'0'), 'e', CASE WHEN i>19900 THEN 'queued' WHEN i>19800 THEN 'running' ELSE 'succeeded' END, NULL, '{}'::jsonb, timestamp '2026-01-01'+i*interval '1 second' FROM generate_series(1,20000) i;
        `);
        await client.query(`
            INSERT INTO "VoiceSessionLease" SELECT lpad(i::text,8,'0'), CASE WHEN i>19800 THEN $1 ELSE 'other' END, timestamp '2026-01-01', CASE WHEN i<=19800 THEN timestamp '2026-01-02' END, timestamp '2026-01-02'+i*interval '1 second', NULL, 'conversation' FROM generate_series(1,20000) i;
        `, [hostedRealtimeBridgeProviderId]);
        const indexNames = [...new Set(cases.map(([, index]) => index))];
        const indexes = await client.query<{ indexdef: string }>(`
            SELECT indexdef FROM pg_indexes WHERE schemaname = $1 AND indexname = ANY($2::text[])
        `, [schema, indexNames]);
        expect(indexes.rows).toHaveLength(indexNames.length);
        for (const { indexdef } of indexes.rows) {
            // Run the deployed definitions against selective data in this connection's temporary tables.
            await client.query(indexdef.replace(` ON ${schema}.`, ' ON pg_temp.'));
        }
        for (const table of ['Machine', 'Session', 'Automation', 'AutomationTrigger', 'Deployment', 'VoiceSessionLease', 'VoiceConversation', 'SessionPin']) {
            await client.query(`ANALYZE "${table}"`);
        }
    });
    afterAll(async () => {
        try {
            await client.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
        } finally {
            await client.end();
        }
    });
    const cases = [
        ['Machine bootstrap page', 'Machine_active_live_id_idx', `SELECT id,"accountId","lastActiveAt" FROM "Machine" WHERE active=true AND "revokedAt" IS NULL AND "replacedByMachineId" IS NULL AND id>'00019800' ORDER BY id LIMIT 1000`],
        ['Session next deadline', 'Session_active_unarchived_lastActiveAt_id_idx', `SELECT "lastActiveAt" FROM "Session" WHERE active=true AND "archivedAt" IS NULL ORDER BY "lastActiveAt" LIMIT 1`],
        ['Session expiry keyset', 'Session_active_unarchived_lastActiveAt_id_idx', `SELECT id,"accountId","lastActiveAt" FROM "Session" WHERE active=true AND "archivedAt" IS NULL AND "lastActiveAt"<=timestamp '2026-01-02' AND ("lastActiveAt">timestamp '2026-01-01 05:30' OR ("lastActiveAt"=timestamp '2026-01-01 05:30' AND id>'00019800')) ORDER BY "lastActiveAt",id LIMIT 100`],
        ['Inactive retention retains its existing range key', 'Session_lastActiveAt_updatedAt_idx', `SELECT id FROM "Session" s WHERE active=false AND "updatedAt"<timestamp '2026-01-01 00:00:20' AND "lastActiveAt"<timestamp '2026-01-01 00:00:20' AND NOT EXISTS (SELECT 1 FROM "SessionPin" p WHERE p."sessionId"=s.id)`],
        ['Session legacy active listing range', 'Session_active_unarchived_lastActiveAt_id_idx', `SELECT id FROM "Session" WHERE active=true AND "archivedAt" IS NULL AND "lastActiveAt">timestamp '2026-01-01 05:33'`],
        ['Home monitor deadline with Automation relation', 'AutomationTrigger_home_monitor_scheduled_v2_idx', `SELECT t.id FROM "AutomationTrigger" t WHERE kind='pluginEvent' AND enabled=true AND "deletedAt" IS NULL AND "watcherMachineId" IS NULL AND "eventPluginId"='monitor' AND "eventLocalId"='home-monitor' AND "scheduledAt" IS NOT NULL AND EXISTS (SELECT 1 FROM "Automation" a WHERE a.id=t."automationId" AND a.enabled=true AND a."deletedAt" IS NULL) ORDER BY "scheduledAt",id LIMIT 1`],
        ['Hosted deployment queue page', 'Deployment_hosted_queued_id_idx', `SELECT id,"environmentId" FROM "Deployment" WHERE state='queued' AND "acceptedControllerMachineId" IS NULL AND "acceptedHostedOperation" IS NOT NULL AND id>'00019900' ORDER BY id LIMIT 1`],
        ['Hosted running recovery page', 'Deployment_hosted_running_startedAt_id_idx', `SELECT id,"environmentId","startedAt" FROM "Deployment" WHERE state='running' AND "acceptedControllerMachineId" IS NULL AND "acceptedHostedOperation" IS NOT NULL AND "startedAt"<=timestamp '2026-01-02' AND ("startedAt">timestamp '2026-01-01 05:30' OR ("startedAt"=timestamp '2026-01-01 05:30' AND id>'00019800')) ORDER BY "startedAt",id LIMIT 32`],
        ['Hosted running next deadline', 'Deployment_hosted_running_startedAt_id_idx', `SELECT "startedAt" FROM "Deployment" WHERE state='running' AND "acceptedControllerMachineId" IS NULL AND "acceptedHostedOperation" IS NOT NULL AND "startedAt">timestamp '2026-01-01' ORDER BY "startedAt",id LIMIT 1`],
        ['Stale bridge leases with conversation anti-join', 'VoiceSessionLease_hosted_bridge_stale_v3_idx', `SELECT id,"providerConversationId","lastHeartbeatAt","claimedAt","expiresAt" FROM "VoiceSessionLease" l WHERE "providerId"=$1 AND "claimedAt" IS NOT NULL AND "endedAt" IS NULL AND ("lastHeartbeatAt"<=timestamp '2026-01-02' OR ("lastHeartbeatAt" IS NULL AND "claimedAt"<=timestamp '2026-01-02')) AND NOT EXISTS (SELECT 1 FROM "VoiceConversation" c WHERE c."leaseId"=l.id) ORDER BY "expiresAt",id LIMIT 100`, [hostedRealtimeBridgeProviderId]],
    ] as const;
    it.each(cases)('%s', async (_label, index, sql, bindings) => {
        const plan = await client.query(`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${sql}`, bindings ? [...bindings] : undefined);
        expect(JSON.stringify(plan.rows)).toContain(index);
    });
});
