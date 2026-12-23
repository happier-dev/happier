export function isCliTestBuildSkipped(env?: Readonly<Record<string, string | undefined>>): boolean;

export const CLI_IN_MEMORY_VITEST_CONFIG: string;
export const CLI_SOURCE_ONLY_PREPARATION: string;
export const CLI_SOURCE_ONLY_TESTS_ENV: string;

export function isCliSourceOnlyTestPath(file: unknown): boolean;
export function readCliSourceOnlyTests(value: string | undefined): string[] | undefined;
