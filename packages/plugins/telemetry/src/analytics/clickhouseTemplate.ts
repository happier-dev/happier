export const CLICKHOUSE_ANALYTICS_IMAGE = 'clickhouse/clickhouse-server:24.8-alpine';

// Mount this file read-only in a single-node Docker or Dokploy service.
export const CLICKHOUSE_ANALYTICS_CONFIG_PATH = '/etc/clickhouse-server/config.d/low-ram.xml';
export const CLICKHOUSE_ANALYTICS_LOW_RAM_CONFIG = `
<clickhouse>
  <logger>
    <level>warning</level>
    <console>1</console>
  </logger>
  <query_log remove="1"/>
  <query_thread_log remove="1"/>
  <query_views_log remove="1"/>
  <part_log remove="1"/>
  <metric_log remove="1"/>
  <asynchronous_metric_log remove="1"/>
  <trace_log remove="1"/>
  <session_log remove="1"/>
  <processors_profile_log remove="1"/>
  <mark_cache_size>268435456</mark_cache_size>
  <uncompressed_cache_size>134217728</uncompressed_cache_size>
  <max_server_memory_usage_to_ram_ratio>0.75</max_server_memory_usage_to_ram_ratio>
  <merge_tree>
    <old_parts_lifetime>30</old_parts_lifetime>
  </merge_tree>
</clickhouse>
`.trimStart();

// Set these variables on the container. They make ClickHouse return freed memory at once. In the benchmark with 2 GiB,
// repeated reads that were too big made the system end the store without them, and were only refused with them.
export const CLICKHOUSE_ANALYTICS_ENVIRONMENT = { MALLOC_CONF: 'dirty_decay_ms:0,muzzy_decay_ms:0' };

// Merge these elements inside <clickhouse> in low-ram.xml. Use an AWS S3 bucket URL
// or https://<account-id>.r2.cloudflarestorage.com/<bucket>/analytics/ as the endpoint.
// Mount the backup configuration only on the ClickHouse operator's instance.
export const CLICKHOUSE_ANALYTICS_S3_BACKUP_CONFIG = `
<storage_configuration>
  <disks>
    <analytics_backups>
      <type>s3</type>
      <endpoint>https://BUCKET.s3.REGION.amazonaws.com/analytics/</endpoint>
      <access_key_id from_env="ANALYTICS_BACKUP_ACCESS_KEY_ID"/>
      <secret_access_key from_env="ANALYTICS_BACKUP_SECRET_ACCESS_KEY"/>
    </analytics_backups>
  </disks>
</storage_configuration>
<backups>
  <allowed_disk>analytics_backups</allowed_disk>
</backups>
`.trimStart();

// Use a fresh object name for each backup. Run both statements in the analytics
// database. Restore to a new table to verify it before any production cutover.
export const CLICKHOUSE_ANALYTICS_S3_BACKUP_SQL = `
BACKUP TABLE analytics_events TO Disk('analytics_backups', 'analytics-events-2026-12-04.zip');
RESTORE TABLE analytics_events AS analytics_events_restored
    FROM Disk('analytics_backups', 'analytics-events-2026-12-04.zip');
SELECT count() FROM analytics_events_restored FINAL;
`.trimStart();
