import { CLIENT_UPGRADE_REQUIRED_ERROR_CODE, CLIENT_UPGRADE_REQUIRED_HTTP_STATUS, type AccountStoredContentUpgradeRequiredV1 } from '@happier-dev/protocol/clientCompatibility/upgradeRequiredV1';
import { ACCOUNT_STORED_CONTENT_COMPATIBILITY_HTTP_HEADER, ACCOUNT_STORED_CONTENT_PLUGIN_DATA_PROTOCOL_VERSION, ACCOUNT_STORED_CONTENT_SESSION_ACCESS_WITNESS_PROTOCOL_VERSION, ACCOUNT_STORED_CONTENT_MACHINE_POOL_CHANGE_PROTOCOL_VERSION, ACCOUNT_STORED_CONTENT_SAVED_SECRET_RESOURCE_CHANGE_PROTOCOL_VERSION, ACCOUNT_STORED_CONTENT_PROFILE_PRESERVING_SETTINGS_WRITER_PROTOCOL_VERSION, ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION_V2, parseAccountStoredContentCompatibilityHttpHeadersV1, parseAccountStoredContentCompatibilitySocketAuthV1, type AccountStoredContentCompatibilityDeclarationParseResult, type AccountStoredContentCompatibilityDeclarationV1, type AccountStoredContentCompatibilityServerRequirementsV1 } from '@happier-dev/protocol/clientCompatibility/accountStoredContentCompatibilityV1';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Socket } from 'socket.io';

export const CURRENT_ACCOUNT_STORED_CONTENT_REQUIREMENTS:
    AccountStoredContentCompatibilityServerRequirementsV1 = Object.freeze({
        v: 1,
        // V3 adds the closed pluginDomain projection. V4 is the current
        // cumulative declaration for the additive changes witness and the
        // profile-preserving Account Settings writer. V2 remains sufficient
        // for incumbent stored-content operations that do not require either.
        minimumProtocolVersion: ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION_V2,
        currentProtocolVersion:
            ACCOUNT_STORED_CONTENT_PROFILE_PRESERVING_SETTINGS_WRITER_PROTOCOL_VERSION,
        declarationTransport: 'http-header-and-socket-auth-v1',
    });

export type AccountStoredContentCompatibilityOutcome =
    | 'accepted'
    | 'legacy-missing'
    | 'legacy-malformed'
    | 'legacy-protocol-too-old';

export interface AccountStoredContentCompatibilityEvaluation {
    readonly supportsCurrentProtocol: boolean;
    /** Whether this peer can receive the additive pluginDomain change kind. */
    readonly supportsPluginDataProtocol: boolean;
    /** Whether this peer can receive the additive Session-access witness. */
    readonly supportsSessionAccessWitnessProtocol: boolean;
    /** Whether this peer can receive the additive machinePool change kind. */
    readonly supportsMachinePoolChangeProtocol: boolean;
    /** Whether this peer can receive Saved Secret resource invalidations. */
    readonly supportsSavedSecretResourceChangeProtocol: boolean;
    readonly outcome: AccountStoredContentCompatibilityOutcome;
    readonly declaration:
        AccountStoredContentCompatibilityDeclarationV1 | null;
    readonly upgradeRequired:
        AccountStoredContentUpgradeRequiredV1 | null;
}

export interface AccountStoredContentSocketCompatibilityResult {
    readonly parseResult:
        AccountStoredContentCompatibilityDeclarationParseResult;
    readonly evaluation: AccountStoredContentCompatibilityEvaluation;
}

export function buildAccountStoredContentUpgradeRequired():
    AccountStoredContentUpgradeRequiredV1 {
    return {
        error: CLIENT_UPGRADE_REQUIRED_ERROR_CODE,
        requirement: {
            v: 1,
            kind: 'account-stored-content',
            minimumProtocolVersion: ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION_V2,
        },
    };
}

/**
 * Plugin collection data is the one V3-only stored-content operation. Keeping
 * this requirement beside the shared declaration owner avoids teaching every
 * consumer to reinterpret a V2 upgrade result as V3-capable.
 */
export function buildPluginDataAccountStoredContentUpgradeRequired():
    AccountStoredContentUpgradeRequiredV1 {
    return {
        error: CLIENT_UPGRADE_REQUIRED_ERROR_CODE,
        requirement: {
            v: 1,
            kind: 'account-stored-content',
            minimumProtocolVersion:
                ACCOUNT_STORED_CONTENT_PLUGIN_DATA_PROTOCOL_VERSION,
        },
    };
}

export function buildProfilePreservingSettingsWriterUpgradeRequired():
    AccountStoredContentUpgradeRequiredV1 {
    return {
        error: CLIENT_UPGRADE_REQUIRED_ERROR_CODE,
        requirement: {
            v: 1,
            kind: 'account-stored-content',
            minimumProtocolVersion:
                ACCOUNT_STORED_CONTENT_PROFILE_PRESERVING_SETTINGS_WRITER_PROTOCOL_VERSION,
        },
    };
}

const FROZEN_BASE_UPGRADE_REQUIRED: AccountStoredContentUpgradeRequiredV1 = Object.freeze({
    error: CLIENT_UPGRADE_REQUIRED_ERROR_CODE,
    requirement: Object.freeze({
        v: 1 as const,
        kind: 'account-stored-content' as const,
        minimumProtocolVersion: ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION_V2,
    }),
});

const LEGACY_MISSING_ACCOUNT_STORED_CONTENT_COMPATIBILITY: AccountStoredContentCompatibilityEvaluation = Object.freeze({
    supportsCurrentProtocol: false,
    supportsPluginDataProtocol: false,
    supportsSessionAccessWitnessProtocol: false,
    supportsMachinePoolChangeProtocol: false,
    supportsSavedSecretResourceChangeProtocol: false,
    outcome: 'legacy-missing',
    declaration: null,
    upgradeRequired: FROZEN_BASE_UPGRADE_REQUIRED,
});

const LEGACY_MALFORMED_ACCOUNT_STORED_CONTENT_COMPATIBILITY: AccountStoredContentCompatibilityEvaluation = Object.freeze({
    supportsCurrentProtocol: false,
    supportsPluginDataProtocol: false,
    supportsSessionAccessWitnessProtocol: false,
    supportsMachinePoolChangeProtocol: false,
    supportsSavedSecretResourceChangeProtocol: false,
    outcome: 'legacy-malformed',
    declaration: null,
    upgradeRequired: FROZEN_BASE_UPGRADE_REQUIRED,
});

function buildFrozenAcceptedEvaluation(protocolVersion: number): AccountStoredContentCompatibilityEvaluation {
    return Object.freeze({
        supportsCurrentProtocol: true,
        supportsPluginDataProtocol: protocolVersion >= ACCOUNT_STORED_CONTENT_PLUGIN_DATA_PROTOCOL_VERSION,
        supportsSessionAccessWitnessProtocol:
            protocolVersion >= ACCOUNT_STORED_CONTENT_SESSION_ACCESS_WITNESS_PROTOCOL_VERSION,
        supportsMachinePoolChangeProtocol:
            protocolVersion >= ACCOUNT_STORED_CONTENT_MACHINE_POOL_CHANGE_PROTOCOL_VERSION,
        supportsSavedSecretResourceChangeProtocol:
            protocolVersion >= ACCOUNT_STORED_CONTENT_SAVED_SECRET_RESOURCE_CHANGE_PROTOCOL_VERSION,
        outcome: 'accepted' as const,
        declaration: Object.freeze({ v: 1 as const, protocolVersion }),
        upgradeRequired: null,
    });
}

const ACCEPTED_V2_ACCOUNT_STORED_CONTENT_COMPATIBILITY = buildFrozenAcceptedEvaluation(2);
const ACCEPTED_V3_ACCOUNT_STORED_CONTENT_COMPATIBILITY = buildFrozenAcceptedEvaluation(3);
const ACCEPTED_V4_ACCOUNT_STORED_CONTENT_COMPATIBILITY = buildFrozenAcceptedEvaluation(4);

export function evaluateAccountStoredContentCompatibility(
    parseResult: AccountStoredContentCompatibilityDeclarationParseResult,
): AccountStoredContentCompatibilityEvaluation {
    if (parseResult.status === 'missing') {
        return LEGACY_MISSING_ACCOUNT_STORED_CONTENT_COMPATIBILITY;
    }
    if (parseResult.status === 'malformed') {
        return LEGACY_MALFORMED_ACCOUNT_STORED_CONTENT_COMPATIBILITY;
    }

    const declaration = parseResult.declaration;
    const protocolVersion = declaration.protocolVersion;
    if (protocolVersion === 4) return ACCEPTED_V4_ACCOUNT_STORED_CONTENT_COMPATIBILITY;
    if (protocolVersion === 3) return ACCEPTED_V3_ACCOUNT_STORED_CONTENT_COMPATIBILITY;
    if (protocolVersion === 2) return ACCEPTED_V2_ACCOUNT_STORED_CONTENT_COMPATIBILITY;

    if (protocolVersion < ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION_V2) {
        return {
            supportsCurrentProtocol: false,
            supportsPluginDataProtocol: false,
            supportsSessionAccessWitnessProtocol: false,
            supportsMachinePoolChangeProtocol: false,
            supportsSavedSecretResourceChangeProtocol: false,
            outcome: 'legacy-protocol-too-old',
            declaration,
            upgradeRequired: buildAccountStoredContentUpgradeRequired(),
        };
    }

    return {
        supportsCurrentProtocol: true,
        supportsPluginDataProtocol:
            protocolVersion >= ACCOUNT_STORED_CONTENT_PLUGIN_DATA_PROTOCOL_VERSION,
        supportsSessionAccessWitnessProtocol:
            protocolVersion >= ACCOUNT_STORED_CONTENT_SESSION_ACCESS_WITNESS_PROTOCOL_VERSION,
        supportsMachinePoolChangeProtocol:
            protocolVersion >= ACCOUNT_STORED_CONTENT_MACHINE_POOL_CHANGE_PROTOCOL_VERSION,
        supportsSavedSecretResourceChangeProtocol:
            protocolVersion >= ACCOUNT_STORED_CONTENT_SAVED_SECRET_RESOURCE_CHANGE_PROTOCOL_VERSION,
        outcome: 'accepted',
        declaration,
        upgradeRequired: null,
    };
}

export function captureAccountStoredContentCompatibilityForHttpRequest(
    request: FastifyRequest,
): AccountStoredContentCompatibilityEvaluation {
    const headers = request.headers;
    let evaluation: AccountStoredContentCompatibilityEvaluation;
    // Node IncomingMessage (and fastify.inject) guarantees lowercase unique keys in `request.raw.headers`.
    if (request.raw && request.raw.headers === headers) {
        const raw = headers[ACCOUNT_STORED_CONTENT_COMPATIBILITY_HTTP_HEADER];
        if (raw === undefined) {
            evaluation = LEGACY_MISSING_ACCOUNT_STORED_CONTENT_COMPATIBILITY;
        } else if (raw === '4') {
            evaluation = ACCEPTED_V4_ACCOUNT_STORED_CONTENT_COMPATIBILITY;
        } else if (raw === '3') {
            evaluation = ACCEPTED_V3_ACCOUNT_STORED_CONTENT_COMPATIBILITY;
        } else if (raw === '2') {
            evaluation = ACCEPTED_V2_ACCOUNT_STORED_CONTENT_COMPATIBILITY;
        } else {
            evaluation = evaluateAccountStoredContentCompatibility(
                parseAccountStoredContentCompatibilityHttpHeadersV1(headers),
            );
        }
    } else {
        evaluation = evaluateAccountStoredContentCompatibility(
            parseAccountStoredContentCompatibilityHttpHeadersV1(headers),
        );
    }
    request.accountStoredContentCompatibility = evaluation;
    return evaluation;
}

export function readAccountStoredContentCompatibilityForHttpRequest(
    request: Pick<FastifyRequest, 'accountStoredContentCompatibility'>,
): AccountStoredContentCompatibilityEvaluation {
    return request.accountStoredContentCompatibility ?? LEGACY_MISSING_ACCOUNT_STORED_CONTENT_COMPATIBILITY;
}

export async function enforceCurrentAccountStoredContentCompatibilityForHttpRequest(
    request: FastifyRequest,
    reply: FastifyReply,
): Promise<boolean> {
    const evaluation =
        readAccountStoredContentCompatibilityForHttpRequest(request);
    if (!evaluation.supportsCurrentProtocol) {
        await reply.code(CLIENT_UPGRADE_REQUIRED_HTTP_STATUS).send(
            evaluation.upgradeRequired
            ?? buildAccountStoredContentUpgradeRequired(),
        );
    }
    return !reply.sent;
}

/**
 * Account Settings replacement is opaque to the server, so admission cannot
 * inspect whether one request contains Profile V2 rows. The writer declaration
 * is consequently enforced for every V1/V2 Settings replacement while reads
 * and unrelated stored-content operations remain available to older clients.
 */
export async function enforceProfilePreservingSettingsWriterCompatibilityForHttpRequest(
    request: FastifyRequest,
    reply: FastifyReply,
): Promise<boolean> {
    const evaluation =
        readAccountStoredContentCompatibilityForHttpRequest(request);
    const supportsProfilePreservingWriter =
        evaluation.declaration !== null
        && evaluation.declaration.protocolVersion
            >= ACCOUNT_STORED_CONTENT_PROFILE_PRESERVING_SETTINGS_WRITER_PROTOCOL_VERSION;
    if (!supportsProfilePreservingWriter) {
        await reply.code(CLIENT_UPGRADE_REQUIRED_HTTP_STATUS).send(
            buildProfilePreservingSettingsWriterUpgradeRequired(),
        );
    }
    return !reply.sent;
}

export function evaluateAccountStoredContentSocketCompatibility(
    auth: unknown,
): AccountStoredContentSocketCompatibilityResult {
    const parseResult =
        parseAccountStoredContentCompatibilitySocketAuthV1(auth);
    return {
        parseResult,
        evaluation: evaluateAccountStoredContentCompatibility(parseResult),
    };
}

export function writeAccountStoredContentCompatibilityForSocket(
    socket: Pick<Socket, 'data'>,
    compatibility: AccountStoredContentSocketCompatibilityResult,
): void {
    socket.data.accountStoredContentCompatibility =
        compatibility.evaluation;
}

export function readAccountStoredContentCompatibilityForSocketData(
    data: Socket['data'] | undefined,
): AccountStoredContentCompatibilityEvaluation {
    return data?.accountStoredContentCompatibility ?? LEGACY_MISSING_ACCOUNT_STORED_CONTENT_COMPATIBILITY;
}

export function readAccountStoredContentCompatibilityForSocket(
    socket: Readonly<{ data?: Socket['data'] }>,
): AccountStoredContentCompatibilityEvaluation {
    return readAccountStoredContentCompatibilityForSocketData(socket.data);
}

export function buildAccountStoredContentSocketUpgradeError(
    evaluation: AccountStoredContentCompatibilityEvaluation,
): Error & { data: AccountStoredContentUpgradeRequiredV1 } {
    const error = new Error(
        CLIENT_UPGRADE_REQUIRED_ERROR_CODE,
    ) as Error & { data: AccountStoredContentUpgradeRequiredV1 };
    error.data =
        evaluation.upgradeRequired
        ?? buildAccountStoredContentUpgradeRequired();
    return error;
}
