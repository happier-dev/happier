/** @moduleRealm daemon */
import type { DeploymentTelemetryAssignmentsV1, DeploymentTelemetryCapabilitiesV1, DeploymentTelemetryFunnelV1Schema } from '@happier-dev/protocol/deployments/deploymentTelemetryV1';
import type {
    DatabaseAccessSummaryV1, DatabaseManagedDeploymentTargetV1, DatabaseOperationClassV1, DatabaseOperationInputV1, DatabaseTargetsListInputV1, DatabaseTargetsListResultV1,
} from '../database/projections.js';
import type { DatabaseReadAccessAttachInputV1, DatabaseReadAccessCreateInputV1, DatabaseReadAccessSetupResultV1 } from '../database/readAccess.js';
import type { DeploymentDatabaseEndpointV1, DeploymentDatabaseResolutionV1 } from '../deploymentTargets.js';
import type { AutomationDatabaseFindingSubjectV1 } from '../events/databaseSubjects.js';

/** Exact deployment admitted by the host's target-role invocation. No paths or source overrides. */
export type DeploymentSourceMaterializationRequestV1 = Readonly<{
    environmentId: string;
    deploymentId: string;
    expectedManifestFingerprint?: string;
}>;

/** Host-local custody of exact source. This handle is never serialized into a receipt. */
export interface DeploymentSourceMaterializationV1 {
    readonly environmentId: string;
    readonly environmentInstanceId: string;
    readonly deploymentId: string;
    readonly machineId: string;
    readonly installationId: string;
    readonly rootPath: string;
    readonly manifestFingerprint: string;
    /** Check invocation admission before commit; retained physical custody after commit. */
    assertCurrent(): Promise<void>;
    /** Settle owned staging custody, including after cancellation; never starts a workload. */
    commit(): Promise<void>;
    /** Remove only this uncommitted materialization, never a committed serving release. */
    abort(): Promise<void>;
}

/** Invocation admission chooses source, installation and destination from the approved target role. */
export interface DeploymentSourceMaterializationPortV1 {
    materialize(input: DeploymentSourceMaterializationRequestV1, options?: Readonly<{ signal?: AbortSignal }>): Promise<DeploymentSourceMaterializationV1>;
}

/** Home-authoritative assignments contain token hashes, never raw tokens. */
export type DeploymentTelemetryAssignmentV1 = DeploymentTelemetryAssignmentsV1['assignments'][number];

/** Same daemon's production collector, bound to its captured Account and Machine. */
export interface DeploymentTelemetryServiceV1 {
    /**
     * Authenticated Home of the assignment connection. Present only on the
     * daemon collector background materialization when the Home is identified.
     */
    readonly serverId?: string;
    /** Explicit deployed-App listener declaration; absent on ordinary Machines. */
    readonly deployedAppPort?: number;
    readAssignments(options?: Readonly<{ signal?: AbortSignal }>): Promise<readonly DeploymentTelemetryAssignmentV1[]>;
    subscribeAssignmentsChanged(refresh: () => Promise<void>): () => void;
    /** Reads one public page file from the Home bound to this collector. */
    readPublicPageFile?(file: Readonly<{ environmentId: string; filename: string }>, signal: AbortSignal): Promise<Response>;
    /** Local projection of the collector Account's admitted Environment bindings. */
    databaseBindings?: Readonly<{
        read(environmentId: string, signal: AbortSignal): Promise<readonly Readonly<{
            engine: string;
            hostname: string;
            port: number;
            database: string;
            subject: AutomationDatabaseFindingSubjectV1;
        }>[]>;
        subscribeChanged(listener: (change: Readonly<{ kind: 'changes'; environmentIds: readonly string[] }>
            | Readonly<{ kind: 'reset' | 'retired' }>) => void): () => void;
    }>;
    /** Runtime-only failure of Capture store bootstrap. A new receiver start clears the previous result. */
    reportReceiverStartupFailure?(code: 'daemon_database_quota_exceeded' | null): void;
    /** Runtime-only endpoint getter; launch never reads assignments or starts another listener. */
    exposeEndpoint(read: () => string | null): () => void;
}

/** Uses the existing deployment selection, admission and connection-custody owner. */
export interface DeploymentDatabasesServiceV1 {
    /** The credential-free endpoint selected for an admitted, exact provider link. */
    captureConnectionEndpoint?(target: DatabaseManagedDeploymentTargetV1): Promise<DeploymentDatabaseEndpointV1>;
    attachReadAccess?(input: DatabaseReadAccessAttachInputV1): Promise<Extract<DatabaseReadAccessSetupResultV1, { status: 'configured' }>>;
    createReadAccess?(input: DatabaseReadAccessCreateInputV1): Promise<DatabaseReadAccessSetupResultV1>;
    /** Raw collector reads use this invocation's Environment data authority and selected collector,
     * independently of the Machine that runs the App. Status transitions require Home's changeIssueStatus capability.
     * Absent on hosts without telemetry admission. */
    admitTelemetryRead?(input: Readonly<{ serverId: string; environmentId: string }>,
        requiredCapability?: 'changeIssueStatus'): Promise<Readonly<{
        environment: Readonly<{ serverId: string; environmentId: string; revision: number }>;
        collectorMachineId: string;
        capabilities: DeploymentTelemetryCapabilitiesV1;
        /** For capture.status, whether Home has stamped the collector assignment. */
        assignmentStamped?: boolean;
        /** The deployment serving from the admitted Environment's runtime Link. */
        servingDeploymentId?: string | null;
        /** Resolves the selected observation's endpoint through this admitted Environment's collector. */
        readFindingWorkflowSubject?: (endpointKey: string) => Promise<AutomationDatabaseFindingSubjectV1 | undefined>;
        /** Opens the admitted Environment content with the requester's Artifact projection. */
        readProductAnalytics?: () => Promise<Readonly<{
            eventsEnabled: boolean;
            funnel: ReturnType<typeof DeploymentTelemetryFunnelV1Schema.parse> | null;
        }>>;
    }>>;
    /** Admits a destructive partition clear as the Environment manager; a read admission cannot authorize it. */
    admitTelemetryClear?(input: Readonly<{ serverId: string; environmentId: string }>): Promise<void>;
    /** Records what a check after a deployment found, as one health condition of the Environment. The
     * Environment's saved alert settings decide who hears about it outside the App. */
    publishDeploymentComparison?(input: Readonly<{
        serverId: string; environmentId: string; deploymentId: string;
        /** Names the same check after every deployment, so only its own clean result ends a regression. */
        checkId: string;
        label: string;
        outcome: 'clean' | 'regression';
        changePercent?: number;
        /** The measured rate itself, in percent, when the window before was zero and no relative change exists. */
        percentFromZero?: number;
    }>): Promise<void>;
    listTargets(input: DatabaseTargetsListInputV1): Promise<DatabaseTargetsListResultV1>;
    resolve(input: DatabaseOperationInputV1, access: DatabaseOperationClassV1): Promise<DeploymentDatabaseResolutionV1>;
    /** This request's access through the server's current Environment authorization, without a credential or
     * connection; the same decision `resolve` makes. Refusals throw their typed code. */
    admit(input: DatabaseOperationInputV1, access: DatabaseOperationClassV1): Promise<Readonly<{
        access: DatabaseAccessSummaryV1;
        environment: Readonly<{ serverId: string; environmentId: string; revision: number }>;
    }>>;
}
