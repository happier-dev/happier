import type { WorkflowActionLeafV1 } from '@happier-dev/protocol/workflows/workflowV1';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { SuiteStartingStateContext } from '@/sync/domains/workflows/workflowSuiteStartingState';

/** Where the suite runs: the Machine and the project folder its pickers read. */
export type SuitePlace = Readonly<{ serverId: string; machineId: string; directory: string }>;

export type SuiteScriptChoice = Readonly<{ name: string; command: string | null; source: string | null }>;
/** `input` starts exactly this service, as its owner's launch request says it. */
export type SuiteServiceChoice = Readonly<{ id: string; name: string; command: string | null; input: WorkflowActionLeafV1['input'] }>;
export type SuiteSignInChoice = Readonly<{ profileId: string; name: string }>;
export type SuiteDatabaseChoice = Readonly<{ environmentId: string; targetLinkId: string; name: string; platform: string }>;
export type SuiteAnswer = Readonly<{ method: string; path: string; hasQuery: boolean; status: number; bytes: number | null }>;

export type SuiteRead<T> = (signal: AbortSignal) => Promise<T>;

/** What the pickers of a suite's Starting state read from the place it runs in. Every read happens when a picker opens. */
export type SuiteStartingStateSources = Readonly<{
    context: SuiteStartingStateContext;
    machineName: string | null;
    /** The project's folder as the person knows it: "~/code/ledger". */
    directory: string | null;
    accountLifetime: ServerAccountScopeLifetime | null | undefined;
    readScripts: SuiteRead<readonly SuiteScriptChoice[]>;
    readServices: SuiteRead<readonly SuiteServiceChoice[]>;
    readSignIns: SuiteRead<readonly SuiteSignInChoice[]>;
    readDatabases: SuiteRead<readonly SuiteDatabaseChoice[]>;
    /** The text of a file of the project. */
    readFile: (path: string, signal: AbortSignal) => Promise<string>;
    /** Opens a new Session with the test data skill and this request in its composer; false when none could be opened. */
    writeTestData: (request: string) => Promise<boolean>;
}>;
