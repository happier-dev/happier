export function serializePostgresPassfileEntry(entry: Readonly<{
  host: string; port: string; database: string; user: string; password: string;
}>): string;
