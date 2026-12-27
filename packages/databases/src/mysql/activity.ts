import type { DatabaseStatsReadV1 } from '@happier-dev/plugin-sdk/database';
import { statsBoolean, statsJsonArray, statsOptional, statsShape, statsSqlPlan, statsText } from '../stats.js';
import type { DatabaseStatsSqlPlanV1 } from '../stats.js';

type ActivityRead = Extract<DatabaseStatsReadV1, { group: 'activity' }>;

export function compileMariaDbActivityStatsV1(operation: ActivityRead, lockWaitsVisible = true): DatabaseStatsSqlPlanV1 {
    const { activityKey, page } = operation.selection;
    const parameters = [...(activityKey === undefined ? [] : [activityKey]), page.rows + 1, page.offset ?? 0];
    // Keep a sample row when no other session is visible so the lock read still checks PROCESS.
    // The stats decoder drops the sample row's null key.
    return statsSqlPlan('mysql', operation, { sql: `WITH requested AS (
        SELECT ID, STATE, COMMAND FROM information_schema.PROCESSLIST
        WHERE DB=DATABASE() AND ID<>CONNECTION_ID() ${activityKey === undefined ? '' : 'AND ID=?'}
        ORDER BY ID LIMIT ? OFFSET ?
    )
    SELECT CAST(r.ID AS CHAR) AS \`key\`, r.STATE AS state, r.COMMAND AS wait_class
    ${lockWaitsVisible ? `, (SELECT JSON_ARRAYAGG(DISTINCT CAST(holder.trx_mysql_thread_id AS CHAR))
        FROM information_schema.INNODB_TRX waiter
        JOIN information_schema.INNODB_LOCK_WAITS w ON w.requesting_trx_id=waiter.trx_id
        JOIN information_schema.INNODB_TRX holder ON holder.trx_id=w.blocking_trx_id
        WHERE waiter.trx_mysql_thread_id=COALESCE(r.ID, CONNECTION_ID())) AS blocking_keys` : ''}
    FROM ${lockWaitsVisible ? '(SELECT 1) sample LEFT JOIN requested r ON TRUE' : 'requested r'}
    ORDER BY r.ID`, parameters }, rows => rows.map(row => ({
        key: statsText(row, 'key'), ...statsOptional('state', statsText(row, 'state') || undefined), ...statsShape(undefined),
        ...statsOptional('waitClass', statsText(row, 'wait_class')), blockingKeys: statsJsonArray(row.blocking_keys).map(String),
    })), lockWaitsVisible ? ['partial_observation'] : ['partial_observation', 'visibility_restricted']);
}

// MySQL 8.4 mdl.cc, MDL_lock::m_object_lock_strategy. A granted lock on the
// same object is a blocker only if its mode conflicts with the request.
const grantedConflict = `CASE waiting.LOCK_TYPE
    WHEN 'EXCLUSIVE' THEN TRUE
    WHEN 'SHARED' THEN holder.LOCK_TYPE='EXCLUSIVE'
    WHEN 'SHARED_HIGH_PRIO' THEN holder.LOCK_TYPE='EXCLUSIVE'
    WHEN 'SHARED_READ' THEN holder.LOCK_TYPE IN ('EXCLUSIVE','SHARED_NO_READ_WRITE')
    WHEN 'SHARED_WRITE' THEN holder.LOCK_TYPE IN ('EXCLUSIVE','SHARED_NO_READ_WRITE','SHARED_NO_WRITE','SHARED_READ_ONLY')
    WHEN 'SHARED_WRITE_LOW_PRIO' THEN holder.LOCK_TYPE IN ('EXCLUSIVE','SHARED_NO_READ_WRITE','SHARED_NO_WRITE','SHARED_READ_ONLY')
    WHEN 'SHARED_UPGRADABLE' THEN holder.LOCK_TYPE IN ('EXCLUSIVE','SHARED_NO_READ_WRITE','SHARED_NO_WRITE','SHARED_UPGRADABLE')
    WHEN 'SHARED_READ_ONLY' THEN holder.LOCK_TYPE IN ('EXCLUSIVE','SHARED_NO_READ_WRITE','SHARED_WRITE','SHARED_WRITE_LOW_PRIO')
    WHEN 'SHARED_NO_WRITE' THEN holder.LOCK_TYPE IN ('EXCLUSIVE','SHARED_NO_READ_WRITE','SHARED_NO_WRITE','SHARED_UPGRADABLE','SHARED_WRITE','SHARED_WRITE_LOW_PRIO')
    WHEN 'SHARED_NO_READ_WRITE' THEN holder.LOCK_TYPE NOT IN ('SHARED','SHARED_HIGH_PRIO')
    ELSE FALSE END`;

// Default priority matrix. With a custom max_write_lock_count the active
// matrix also depends on per-lock counters that Performance Schema omits.
const defaultPriority = '@@GLOBAL.max_write_lock_count = 18446744073709551615';
const pendingConflict = `CASE holder.LOCK_TYPE
    WHEN 'EXCLUSIVE' THEN waiting.LOCK_TYPE NOT IN ('EXCLUSIVE','SHARED_HIGH_PRIO')
    WHEN 'SHARED_NO_READ_WRITE' THEN waiting.LOCK_TYPE IN ('SHARED_READ','SHARED_WRITE','SHARED_WRITE_LOW_PRIO','SHARED_READ_ONLY')
    WHEN 'SHARED_NO_WRITE' THEN waiting.LOCK_TYPE IN ('SHARED_WRITE','SHARED_WRITE_LOW_PRIO')
    WHEN 'SHARED_READ_ONLY' THEN waiting.LOCK_TYPE='SHARED_WRITE_LOW_PRIO'
    WHEN 'SHARED_WRITE' THEN waiting.LOCK_TYPE='SHARED_READ_ONLY'
    ELSE FALSE END`;

const metadataEdges = `WITH metadata_status AS (
    SELECT EXISTS(SELECT 1 FROM performance_schema.setup_instruments
        WHERE NAME='wait/lock/metadata/sql/mdl' AND ENABLED='YES') AS enabled,
        ${defaultPriority} AS default_priority
), metadata_edges AS (
    SELECT DISTINCT waiting.OWNER_THREAD_ID AS waiter, holder.OWNER_THREAD_ID AS blocker,
        waiting.OBJECT_NAME AS relation_name, waiting.LOCK_TYPE AS lock_mode
    FROM metadata_status status
    JOIN performance_schema.metadata_locks waiting ON status.enabled
    JOIN performance_schema.metadata_locks holder
      ON holder.OBJECT_TYPE=waiting.OBJECT_TYPE AND holder.OBJECT_SCHEMA=waiting.OBJECT_SCHEMA
      AND holder.OBJECT_NAME=waiting.OBJECT_NAME AND holder.OWNER_THREAD_ID<>waiting.OWNER_THREAD_ID
    WHERE waiting.OBJECT_TYPE='TABLE' AND waiting.OBJECT_SCHEMA=DATABASE() AND waiting.LOCK_STATUS='PENDING'
      AND ((holder.LOCK_STATUS='GRANTED' AND ${grantedConflict})
        OR (holder.LOCK_STATUS='PENDING' AND status.default_priority AND ${pendingConflict}))
), metadata_participants AS (
    SELECT waiter AS thread_id FROM metadata_edges
    UNION DISTINCT SELECT blocker FROM metadata_edges
)`;

export function compileMysqlActivityStatsV1(operation: ActivityRead, metadataVisible = true): DatabaseStatsSqlPlanV1 {
    const { activityKey, page } = operation.selection;
    const parameters = [...(activityKey === undefined ? [] : [activityKey]), page.rows + 1, page.offset ?? 0];
    const metadataColumns = metadataVisible ? `,
        (SELECT JSON_ARRAYAGG(CAST(m.blocker AS CHAR)) FROM metadata_edges m WHERE m.waiter=r.thread_id) AS metadata_blocking_keys,
        (SELECT JSON_ARRAYAGG(JSON_OBJECT('relation',m.relation_name,'mode',m.lock_mode,'granted',FALSE))
            FROM (SELECT DISTINCT waiter, relation_name, lock_mode FROM metadata_edges) m WHERE m.waiter=r.thread_id) AS metadata_locks,
        (SELECT enabled FROM metadata_status) AS metadata_enabled,
        (SELECT default_priority FROM metadata_status) AS metadata_default_priority` : '';
    const plan = statsSqlPlan('mysql', operation, { sql: `${metadataVisible ? metadataEdges + ',' : 'WITH'}
        requested AS (
            SELECT t.THREAD_ID AS thread_id, t.PROCESSLIST_STATE AS state, t.PROCESSLIST_COMMAND AS wait_class
            FROM performance_schema.threads t
            ${metadataVisible ? 'LEFT JOIN metadata_participants m ON m.thread_id=t.THREAD_ID' : ''}
            WHERE (t.PROCESSLIST_DB=DATABASE()${metadataVisible ? ' OR m.thread_id IS NOT NULL' : ''})
                AND NOT (t.PROCESSLIST_ID<=>CONNECTION_ID()) ${activityKey === undefined ? '' : 'AND t.THREAD_ID=?'}
            ORDER BY t.THREAD_ID LIMIT ? OFFSET ?
        )
        SELECT CAST(r.thread_id AS CHAR) AS \`key\`, r.state, r.wait_class, e.EVENT_NAME AS wait_event,
            @@GLOBAL.performance_schema AS instrumentation_enabled,
            (SELECT JSON_ARRAYAGG(CAST(w.BLOCKING_THREAD_ID AS CHAR)) FROM performance_schema.data_lock_waits w
                WHERE w.REQUESTING_THREAD_ID=r.thread_id) AS blocking_keys
            ${metadataColumns}
        FROM (SELECT 1) sample LEFT JOIN requested r ON TRUE
        LEFT JOIN performance_schema.events_statements_current e ON e.THREAD_ID=r.thread_id
        ORDER BY r.thread_id`, parameters }, rows => rows.map(row => ({
        key: statsText(row, 'key'), ...statsOptional('state', statsText(row, 'state')), ...statsShape(undefined),
        ...statsOptional('waitClass', statsText(row, 'wait_class')), ...statsOptional('waitEvent', statsText(row, 'wait_event')),
        blockingKeys: [...new Set([...statsJsonArray(row.blocking_keys), ...statsJsonArray(row.metadata_blocking_keys)].map(String))],
        ...statsOptional('locks', row.metadata_locks == null ? undefined : statsJsonArray(row.metadata_locks)),
    })));
    if (plan.status !== 'compiled') return plan;
    return { ...plan, decode(resultSets, context) {
        const observation = plan.decode(resultSets, context);
        if (observation.status === 'unavailable') return observation;
        const first = resultSets[0]?.[0] ?? {};
        const reason = !metadataVisible ? 'visibility_restricted'
            : !statsBoolean(first, 'metadata_enabled') ? 'instrumentation_disabled'
            : !statsBoolean(first, 'metadata_default_priority') ? 'partial_observation'
            : undefined;
        if (!reason) return observation;
        const reasons = observation.coverage.status === 'partial' ? observation.coverage.reasons : [];
        return { ...observation, coverage: { status: 'partial', reasons: [...reasons, reason] } };
    } };
}
