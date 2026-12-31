import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { DeploymentVersionDraftV1 } from '@happier-dev/protocol/deployments/deploymentVersionsV1';
import type { DeploymentPageEditRevisionV1, DeploymentPagePartV1, DeploymentPageTargetV1 } from '@happier-dev/protocol/deployments/deploymentPageEditsV1';
import type { DeploymentPageFileScope } from '@happier-dev/protocol/deployments/deploymentPageFileAddressesV1';
import type { BrowserViewTargetV1 } from '@happier-dev/protocol/browser/target/v1';
import type { PageEditorPreparedComparison } from './record';
import type { BrowserControlViewState } from '../control/state';

export type PageEditorBrowserView = Pick<BrowserControlViewState,
    'adapterKind' | 'engineKind' | 'platform' | 'target' | 'currentUrl' | 'pendingUrl'>;

export type PageEditorAvailability =
    | Readonly<{ kind: 'ready'; environmentId: string }>
    | Readonly<{ kind: 'connectedChrome' | 'unsupportedTarget' | 'noEnvironment' }>;

export type PageEditorPoint = Readonly<{ x: number; y: number }>;
/** What stands on the page, in its order, for finding a part somebody described. Its place in the list picks it. */
export type PageEditorListedPart = Readonly<{ kind: PageEditorPartKind; name: string; under: string | null }>;
export type PageEditorRect = Readonly<PageEditorPoint & { width: number; height: number }>;

export type PageEditorRectStore = Readonly<{
    getSnapshot: () => PageEditorRect | null;
    subscribe: (listener: () => void) => () => void;
}>;

export type PageEditorPartKind = NonNullable<StoredEditorEntry['partKind']>;

type StoredEditorDraft = NonNullable<DeploymentVersionDraftV1['pageEditor']>;
type StoredEditorVersion = StoredEditorDraft['versions'][number];
type StoredEditorEntry = StoredEditorVersion['entries'][number];

export type PageEditorPartTarget = Readonly<DeploymentPageTargetV1>;

export type PageEditorPartReference = Readonly<{
    kind: PageEditorPartKind;
    tag: string;
    partName: string | null;
    target: PageEditorPartTarget;
}>;

export type PageEditorPart = Readonly<PageEditorPartReference & {
    words: string | null;
    styles: Readonly<Partial<Record<PageEditorStyleProperty, string>>>;
    rect: PageEditorRect;
    fallback: Readonly<{ ordinal: number; within: string | null }> | null;
    matchCount: number;
    parents: readonly PageEditorPartReference[];
    previous: PageEditorPartReference | null;
    next: PageEditorPartReference | null;
    pageColors: readonly string[];
    linkAddress: string | null;
    imageAddress: string | null;
    sameParts: number;
    allTarget?: PageEditorPartTarget;
}>;

export const pageEditorStyleProperties = [
    'color', 'background-color', 'font-size', 'font-weight', 'font-family', 'line-height', 'letter-spacing', 'text-align',
    'padding', 'margin', 'border-radius', 'border', 'box-shadow', 'opacity', 'width', 'height', 'display',
] as const;
export type PageEditorStyleProperty = typeof pageEditorStyleProperties[number];

/** The part the pointer is over; it changes without drawing the editor again. */
export type PageEditorPartStore = Readonly<{
    getSnapshot: () => PageEditorPart | null;
    subscribe: (listener: () => void) => () => void;
}>;

export type PageEditorPick =
    | Readonly<{ kind: 'picked'; part: PageEditorPart }>
    | Readonly<{ kind: 'frame' | 'closedComponent' | 'noElement' | 'unavailable' }>;

export type PageEditorDevice = StoredEditorEntry['device'];
export type PageEditorVersionId = StoredEditorVersion['id'];
export type PageEditorSelection = string;
export type PageEditorWhere = StoredEditorDraft['where'];
export type PageEditorAudience = 'onlyUs' | 'share' | 'everybody';
export type PageEditorAuthor = Readonly<StoredEditorEntry['by']>;
export type PageEditorNewPart = Readonly<DeploymentPagePartV1>;
export type PageEditorPayload = Readonly<StoredEditorEntry['payload']>;
export type PageEditorEventRule = Readonly<Extract<PageEditorPayload, { kind: 'event' }>['rule']>;
export type PageEditorElementEdit = Extract<PageEditorPayload, { target: unknown }>;
export type PageEditorEntry = Readonly<StoredEditorEntry>;

export type PageEditorDraft = Readonly<{ entries: readonly PageEditorEntry[] }>;
export type PageEditorVersion = Readonly<PageEditorDraft & { id: PageEditorVersionId }>;
export type PageEditorPublishedPage = Readonly<{
    address: string;
    assetScope: DeploymentPageFileScope;
    revision: Omit<DeploymentPageEditRevisionV1, 'events'>;
}>;
export type PageEditorPublishedVersion = Readonly<{ id: PageEditorSelection; page: PageEditorPublishedPage }>;

export type PageEditorGroupCommand =
    | Readonly<{ kind: 'put'; entry: Omit<PageEditorEntry, 'by'>; gesture?: string }>
    | Readonly<{ kind: 'undo'; id: string }>
    | Readonly<{ kind: 'setHidden'; entryId: string; hidden: boolean }>;

export type PageEditorCommand =
    | PageEditorGroupCommand
    | Readonly<{ kind: 'group'; commands: readonly PageEditorGroupCommand[] }>
    | Readonly<{ kind: 'remove'; id: string }>
    | Readonly<{ kind: 'undoLast' }>
    | Readonly<{ kind: 'redo' }>
    | Readonly<{ kind: 'hideCode'; what: PageEditorBlockedCode }>
    | Readonly<{ kind: 'setDevice'; partTarget: PageEditorPartTarget; device: PageEditorDevice }>
    | Readonly<{ kind: 'setAllMatches'; partTarget: PageEditorPartTarget; all: boolean; allTarget?: PageEditorPartTarget }>
    | Readonly<{ kind: 'undoAgentTurn'; turnId: string }>;

/** The code of a version that the website keeps out; `versionCode` is its scripts and its styles. */
export type PageEditorBlockedCode = 'versionScript' | 'versionStyle' | 'versionCode';

export type PageEditorPolicyBlock = Readonly<{
    kind: 'sitePolicy';
    what: 'loader' | 'versionScript';
    url: string;
    directive: string;
    rule: string | null;
}> | Readonly<{
    kind: 'exactDeliveryUnavailable';
    what: PageEditorBlockedCode;
}>;

export type PageEditorPreviewResult =
    | Readonly<{ kind: 'applied' | 'removed' | 'scriptError' | 'unsupportedEdit' }>
    | Readonly<{ kind: 'partNotFound'; expected: number; actual: number | null }>
    | Readonly<{ kind: 'policyBlocked'; block: PageEditorPolicyBlock }>
    | Readonly<{ kind: 'eventCount'; count: number }>;

export type PageEditorPublishInput = Readonly<{
    audience: PageEditorAudience | 'unchanged';
    share: number | null;
    name: string;
    compareWithToday: boolean;
}>;

export type PageEditorPublishState = 'never' | Readonly<{
    share: number | null;
    audience: PageEditorAudience | null;
    named: readonly string[];
    revision: number;
    key: string;
    changedSince: boolean;
}>;

export type PageEditorPublicationRefusalReason = 'invalidShare' | 'addressNotChecked';

export type PageEditorOperationResult =
    | Readonly<{ kind: 'ok'; key?: never; revision?: never }>
    | Readonly<{ kind: 'ok'; key: string; revision: number }>
    | Readonly<{ kind: 'approvalNeeded'; approvalId: string }>
    | Readonly<{ kind: 'refused'; reason?: PageEditorPublicationRefusalReason; failure?: ActionExecuteFailure }>
    | Readonly<{ kind: 'changed'; failure?: ActionExecuteFailure }>
    | Readonly<{ kind: 'unavailable' }>;

export type PageEditorComparison = PageEditorPreparedComparison & Readonly<{
    reopenStarted: () => Promise<PageEditorOperationResult>;
}>;
export type PageEditorPublishResult = PageEditorOperationResult | Readonly<{
    kind: 'ok'; key?: never; comparison: PageEditorComparison;
}>;

export type PageEditorResult = PageEditorOperationResult | Readonly<{ kind: 'differentPart' }>;
export type PageEditorWriteReply = PageEditorResult | Readonly<{ kind: 'written'; text: string }>;

export type PageEditorPress<T = void> = ((point: PageEditorPoint) => T) & Readonly<{
    writing?: boolean;
    /** The pointer came into the page or left it. */
    pointer?: (inside: boolean) => void;
}>;

export type PageEditorAgentTurn = Readonly<{
    sessionId: string;
    agentId: string;
    turnId: string;
    state: 'working' | 'done' | 'stopped' | 'needsCode';
    currentStep: string | null;
    answer: string | null;
    wish?: string;
    pageAddress?: string;
}>;

export type PageEditorView = Readonly<{
    browser: PageEditorBrowserView;
    environmentId: string | null;
    navigationKey: string;
    openTarget: (
        target: BrowserViewTargetV1,
        options: { platform: PageEditorBrowserView['platform']; engineOverride: 'managed' },
    ) => Promise<void | PageEditorOperationResult>;
}>;

export type PageEditor = Readonly<{
    availability: PageEditorAvailability;
    openManaged: () => Promise<PageEditorOperationResult>;
    pick: (at: PageEditorPoint | Readonly<{ listed: number }>) => Promise<PageEditorPick>;
    selectedPart: PageEditorPart | null;
    writing: boolean;
    writeOnPage: (point: PageEditorPoint) => Promise<PageEditorResult>;
    clearSelection: () => void;
    selectedRect: PageEditorRectStore;
    hoveredPart: PageEditorPartStore;
    deviceShown: 'computers' | 'phones';
    versions: readonly (PageEditorVersion | PageEditorPublishedVersion)[];
    activeVersionId: PageEditorSelection;
    selectVersion: (id: PageEditorSelection) => void;
    addVersion: () => void;
    draft: PageEditorDraft;
    change: (command: PageEditorCommand) => void;
    /** Hides the code the website keeps out; it stays in the version. */
    takeOutBlocked: () => void;
    canUndo: boolean;
    canRedo: boolean;
    showToday: (held: boolean) => void;
    preview: Readonly<Partial<Record<string, PageEditorPreviewResult>>>;
    blocked: PageEditorPolicyBlock | null;
    where: PageEditorWhere;
    whereChoices: readonly Readonly<{ where: PageEditorWhere; visitorsPerWeek: number | null }>[];
    setWhere: (where: PageEditorWhere) => void;
    publishState: PageEditorPublishState;
    save: () => Promise<PageEditorOperationResult>;
    reopen: () => Promise<PageEditorOperationResult>;
    publish: (input: PageEditorPublishInput) => Promise<PageEditorPublishResult>;
    turnOff: () => Promise<PageEditorOperationResult>;
    tryEvent: (entryId: string) => Promise<PageEditorOperationResult>;
    say: (text: string) => Promise<Readonly<{ sessionId: string }>>;
    agentTurn: PageEditorAgentTurn | null;
    putAwayTurn: (turnId: string) => void;
    picture: (versionId: PageEditorSelection) => Promise<string | null>;
}>;
