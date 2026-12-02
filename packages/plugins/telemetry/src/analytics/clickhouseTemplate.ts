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
  <max_server_memory_usage_to_ram_ratio>0.5</max_server_memory_usage_to_ram_ratio>
</clickhouse>
`.trimStart();
