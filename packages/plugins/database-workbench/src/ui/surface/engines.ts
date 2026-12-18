const ENGINE_NAMES: Readonly<Record<string, string>> = {
  postgresql: 'PostgreSQL',
  mysql: 'MySQL',
  sqlite: 'SQLite',
};

/** The engine as people name it ("PostgreSQL"), never its id; an engine a plugin adds keeps its own id. */
export function databaseEngineName(engine: string, version?: string): string {
  const name = ENGINE_NAMES[engine] ?? engine;
  return version ? `${name} ${version}` : name;
}

/** Where a database lives, as people name it: its admitted Environment when the origin names only the managed provider. */
export function databaseOriginName(origin: Readonly<{ label: string; environmentName?: string; projectName?: string }>): string {
  return [origin.projectName, origin.environmentName ?? origin.label].filter(Boolean).join(' · ');
}

/**
 * One fact line under a database's name: its engine and where it lives. The page header, the rail tab's picker rows,
 * read setup and the Dev servers row all say it from here.
 */
export function databaseFacts(descriptor: Readonly<{ engine: string; engineVersion?: string; origin: Parameters<typeof databaseOriginName>[0] }>): string {
  return [databaseEngineName(descriptor.engine, descriptor.engineVersion), databaseOriginName(descriptor.origin)]
    .filter(Boolean)
    .join(' · ');
}
