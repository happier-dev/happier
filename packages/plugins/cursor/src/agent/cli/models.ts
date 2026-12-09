type CursorLegacyCommandRunner = Readonly<{
  run(input: Readonly<{
    kind: 'binary';
    executablePath: string;
    args?: readonly string[];
    cwd?: string;
    env?: Readonly<Record<string, string>>;
  }>): Promise<Readonly<{
    stdout: string;
    exitCode: number | null;
  }>>;
}>;

export type CursorCliModelDescriptor = Readonly<{
  id: string;
  name: string;
  current: boolean;
  default: boolean;
}>;

const CURSOR_MODELS_ARGS = Object.freeze(['models'] as const);
const MODEL_ROW_PATTERN = /^([^\s]+)\s+-\s+(.+)$/u;
const MODEL_CURRENT_PATTERN = /\(current(?:,\s*default)?\)/iu;
const MODEL_DEFAULT_PATTERN = /\((?:current,\s*)?default\)/iu;
const MODEL_MARKER_PATTERN = /\s*\((?:current,\s*default|current|default)\)/giu;

export function parseCursorCliModelsOutput(output: string): readonly CursorCliModelDescriptor[] {
  const models: CursorCliModelDescriptor[] = [];
  for (const rawLine of output.split(/\r?\n/u)) {
    const line = rawLine.trim();
    const match = MODEL_ROW_PATTERN.exec(line);
    if (!match) continue;
    const id = match[1]?.trim() ?? '';
    const rawName = match[2]?.trim() ?? '';
    if (!id || !rawName || id === 'Tip:') continue;
    const current = MODEL_CURRENT_PATTERN.test(rawName);
    const isDefault = MODEL_DEFAULT_PATTERN.test(rawName);
    const name = rawName.replace(MODEL_MARKER_PATTERN, '').trim();
    models.push({ id, name, current, default: isDefault });
  }
  return models;
}

export async function readCursorCliModels(params: Readonly<{
  exec: CursorLegacyCommandRunner;
  executablePath: string;
  cwd?: string;
  env?: Readonly<Record<string, string>>;
}>): Promise<readonly CursorCliModelDescriptor[]> {
  const result = await params.exec.run({
    kind: 'binary',
    executablePath: params.executablePath,
    args: CURSOR_MODELS_ARGS,
    ...(params.cwd ? { cwd: params.cwd } : {}),
    ...(params.env ? { env: params.env } : {}),
  });
  if (result.exitCode !== 0) {
    return [];
  }
  return parseCursorCliModelsOutput(result.stdout);
}
