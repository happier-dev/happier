import type { ProjectServiceDeclarationRefV1 } from '@happier-dev/protocol/local/services/actions/v1';
import type { SavedSecretReferenceV1 } from '@happier-dev/protocol/profiles/secretReferenceOverlayV1';
import type { WorkflowActionLeafV1 } from '@happier-dev/protocol/workflows/workflowV1';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { SuiteSignInImportResult } from '@/components/browser/profile/importSuiteSignIns';
import type { WorkspaceWriteFileResponse } from '@/sync/ops/workspaceFileSystem/fileReadWrite';
import type { SuitePage, SuiteStartingStateContext } from '@/sync/domains/workflows/workflowSuiteStartingState';

/** Where the suite runs: the Machine and the project folder its pickers read. */
export type SuitePlace = Readonly<{ serverId: string; machineId: string; directory: string }>;

export type SuiteScriptChoice = Readonly<{ name: string; command: string | null; source: string | null }>;
/** `input` starts exactly this service, as its owner's launch request says it. */
export type SuiteServiceChoice = Readonly<{ id: string; name: string; command: string | null; input: WorkflowActionLeafV1['input'] }>;
/** `service` names it the way the suite keeps it. */
export type SuiteDatabaseServiceChoice = Readonly<{ id: string; name: string; command: string | null; service: ProjectServiceDeclarationRefV1['selection'] }>;
export type SuiteSecretChoice = Readonly<{ name: string; secret: SavedSecretReferenceV1 }>;
export type SuiteSignInChoice = Readonly<{ profileId: string; name: string }>;
export type SuiteDatabaseChoice = Readonly<{ environmentId: string; targetLinkId: string; name: string; platform: string }>;
export type SuiteDatabaseParentPage = Readonly<{
    linkedParentId: string;
    branches: readonly Readonly<{ branchId: string; name: string }>[];
    nextCursor: string | null;
}>;
export type SuiteAnswer = Readonly<{ method: string; path: string; hasQuery: boolean; status: number; bytes: number | null }>;

/** Launcher service target ID to the names of its matching connection variables. */
export type SuiteRunDatabaseVariables = Readonly<Record<string, readonly string[]>>;

export type SuiteRead<T> = (signal: AbortSignal) => Promise<T>;

/** What the pickers of a suite's Starting state read from the place it runs in. Every read happens when a picker opens. */
export type SuiteStartingStateSources = Readonly<{
    context: SuiteStartingStateContext;
    machineId: string;
    machineName: string | null;
    /** The project's folder as the person knows it: "~/code/ledger". */
    directory: string | null;
    accountLifetime: ServerAccountScopeLifetime | null | undefined;
    /** The variables the project says its app reads, by name. */
    readProjectVariables: SuiteRead<Readonly<{ secrets: readonly string[]; config: readonly string[] }>>;
    /** The person's Saved Secrets a run may use, by name; never what is in one. */
    readSavedSecrets: SuiteRead<readonly SuiteSecretChoice[]>;
    /** Every service the project declares, one that runs already included. */
    readProjectServices: SuiteRead<readonly Omit<SuiteServiceChoice, 'input'>[]>;
    /** The project's services a run can start a second time, on its own: those of a Compose file. */
    readDatabaseServices: SuiteRead<readonly SuiteDatabaseServiceChoice[]>;
    readScripts: SuiteRead<readonly SuiteScriptChoice[]>;
    readServices: SuiteRead<readonly SuiteServiceChoice[]>;
    readServiceReadyUrl: (targetId: string, signal: AbortSignal) => Promise<string | null>;
    readSignIns: SuiteRead<readonly SuiteSignInChoice[]>;
    /** Opens the app's page with this profile and the sheet that brings sign-ins into it; settles once the sheet is closed. */
    importSignIns: (input: SuitePage & Readonly<{ profile: SuiteSignInChoice }>) => Promise<SuiteSignInImportResult>;
    readRunDatabaseVariables: SuiteRead<SuiteRunDatabaseVariables>;
    readDatabases: SuiteRead<readonly SuiteDatabaseChoice[]>;
    readDatabaseParents: (input: Pick<SuiteDatabaseChoice, 'environmentId' | 'targetLinkId'> & Readonly<{ cursor?: string }>,
        signal: AbortSignal) => Promise<SuiteDatabaseParentPage>;
    /** The recording text and the hash of the exact file bytes read. */
    readFile: (path: string, signal: AbortSignal) => Promise<Readonly<{ text: string; hash: string }>>;
    writeRecordingFile: (path: string, text: string, expectedHash: string) => Promise<WorkspaceWriteFileResponse>;
    /** Lets the person choose a file of the project; null when they choose none. */
    chooseFile: () => Promise<string | null>;
    /** The root of the selected checkout, or null for a plain folder. */
    readCheckoutRoot: (signal: AbortSignal) => Promise<string | null>;
    /** What the file holds at this moment: its SHA-256, or that there is no such file. */
    readRecordingHash: (path: string, signal: AbortSignal) => Promise<string>;
    /** Whether the exact current recording is already in the committed tree; null in a folder without source control. */
    readRecordingCommit: (path: string, signal: AbortSignal) => Promise<boolean | null>;
    /** Opens the project's changes with only this file taken for the commit; false when they can't be opened. */
    openRecordingCommit: (path: string) => Promise<boolean>;
    /** Opens a new Session with the test data skill and this request in its composer; false when none could be opened. */
    writeTestData: (request: string) => Promise<boolean>;
}>;
