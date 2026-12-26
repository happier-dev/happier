type ExtendedDbProvider = 'postgres' | 'mysql';

type DbContainerPlan<Db extends ExtendedDbProvider, Env extends Readonly<Record<string, string>>> = Readonly<{
  db: Db;
  name: string;
  image: string;
  env: Env;
  ports: Readonly<{ containerPort: number; publishSpec: string }>;
  healthCmd: string;
}>;

export function sanitizeDockerEnv(env?: Readonly<Record<string, string | undefined>>): NodeJS.ProcessEnv;

export function buildDbContainerPlan(input: Readonly<{ db: 'postgres'; name?: string }>):
  DbContainerPlan<'postgres', Readonly<{ POSTGRES_DB: string; POSTGRES_USER: string; POSTGRES_PASSWORD: string }>>;
export function buildDbContainerPlan(input: Readonly<{ db: 'mysql'; name?: string }>):
  DbContainerPlan<'mysql', Readonly<{ MYSQL_ROOT_PASSWORD: string; MYSQL_DATABASE: string }>>;

export function parseDockerPortLine(line: string): { host: string; port: number };

export function buildDatabaseUrlForContainer(input: Readonly<{
  db: ExtendedDbProvider;
  host: string;
  port: number | string;
}>): string;

export function buildExtendedDbCommandPlan(input: Readonly<{
  db: ExtendedDbProvider;
  mode: 'e2e' | 'ui' | 'contract' | 'extended' | 'session-system-record-upgrade';
  databaseUrl: string;
  contractFile?: string | readonly string[];
  contractReport?: string;
  contractWorkspace?: 'server' | 'cli';
  e2eFile?: string | readonly string[];
  uiFile?: string;
  uiGrep?: string;
  containerId?: string;
  env?: Readonly<Record<string, string | undefined>>;
}>): Array<{ kind: string; command: string; args: string[]; env: Record<string, string> }>;
