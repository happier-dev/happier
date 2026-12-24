import { hash } from "node:crypto";
import type { Fastify } from "@/app/api/types";
import { readWebLatencyRequestId } from "@/utils/webLatencyTrace";
import { PluginAvailabilityActionHttpPathsV1, PLUGIN_AVAILABILITY_COLLECTION_WRITERS_CLAIM_BATCH_HTTP_PATH_V1,
    PLUGIN_AVAILABILITY_INTENT_READ_ACTION_ID, type PluginAvailabilityIntentsListActionOutputV1 } from '@happier-dev/protocol/plugins/availability/actions';
import { evaluateApiTokenGrantV1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import {
    COLLECTION_WRITER_CLAIM_FORMAT_HEADER, COLLECTION_WRITER_SHARED_ACTION_SCHEMAS_V1,
    unpackCollectionWriterClaimBodyV1,
} from '@happier-dev/protocol/plugins/availability/collectionWriterClaimWire';
import {
    encodePluginAccountAvailabilityMaterializationsReadV1,
    PLUGIN_AVAILABILITY_COMPACT_CENSUS_MEDIA_TYPE,
    PLUGIN_AVAILABILITY_GROUP_REPORT_TIME_QUERY,
    PLUGIN_AVAILABILITY_INCLUDE_INTENT_CENSUS_QUERY,
    PLUGIN_AVAILABILITY_OMIT_INTENT_DECLARATIONS_QUERY,
} from '@happier-dev/protocol/plugins/availability/v1';
import type { FastifyReply } from "fastify";
import { EPHEMERAL_HOSTED_WEB_ASSET_DELIVERY_HEADERS_V1 } from '@happier-dev/protocol/plugins/ui/hostedWebAssetPolicy';

import {
    PluginInstallationPublisherProofError,
    verifyPluginInstallationPublisherHeader,
} from "@/app/plugins/installations/publisherProof";

import {
    PluginAvailabilityOperationError,
    claimBatchTurns,
    createPluginAvailabilityOperations,
    type PluginAvailabilityOperations,
} from "./operations";
import {
    BROWSER_ARTIFACT_CAPABILITY_ROUTE_PATH,
} from "./browserArtifactCapability";

export type PluginAvailabilityRoutesOptions = Readonly<{
    operations?: PluginAvailabilityOperations;
}>;

function requestUserId(request: Readonly<{ userId?: unknown }>): string {
    if (typeof request.userId === "string" && request.userId.length > 0) {
        return request.userId;
    }
    throw new PluginAvailabilityOperationError(
        "plugin_availability_authentication_required",
    );
}

async function sendOperationError(
    reply: FastifyReply,
    error: unknown,
): Promise<void> {
    if (error instanceof PluginAvailabilityOperationError) {
        if (error.code === "managed_resources_review_required") {
            reply.code(409).send({ error: error.code, resources: error.resources });
            return;
        }
        const statusCode = error.code.endsWith("_not_found")
            ? 404
            : error.code === "plugin_availability_authentication_required"
                ? 401
                : error.code === "plugin_ui_artifact_hosting_unsupported"
                    || error.code === "plugin_package_asset_hosting_unsupported"
                    || error.code === "plugin_release_content_conflict"
                    || error.code === "plugin_intent_revision_conflict"
                    || error.code === "plugin_intent_release_selected"
                    || error.code === "plugin_collection_contract_conflict"
                    || error.code === "collection_contract_inconsistent"
                    || error.code === "plugin_package_asset_conflict"
                    || error.code === "collection_quota_incompatible"
                    ? 409
                    : 400;
        reply.code(statusCode).send(
            error.code === "collection_quota_incompatible"
            && error.dimension !== undefined
            && error.effectiveMaximum !== undefined
                ? {
                    error: error.code,
                    dimension: error.dimension,
                    effectiveMaximum: error.effectiveMaximum,
                }
                : {
                    error: error.code,
                    ...(error.collectionId === undefined ? {} : { collectionId: error.collectionId }),
                },
        );
        return;
    }
    if (error instanceof PluginInstallationPublisherProofError) {
        const code = error.code === "required"
            ? "plugin_availability_publisher_proof_required"
            : error.code === "expired"
                ? "plugin_availability_publisher_proof_expired"
                : "plugin_availability_publisher_proof_invalid";
        reply.code(403).send({ error: code });
        return;
    }
    throw error;
}

/**
 * What a cold computer learns about the person's plugins: only which ones are off. One that is limited to certain
 * projects stays limited, without the projects: this computer has none.
 */
function projectPluginSwitches(list: PluginAvailabilityIntentsListActionOutputV1): PluginAvailabilityIntentsListActionOutputV1 {
    return { availabilityCursor: 0, pluginIds: list.pluginIds, failedPluginIds: list.failedPluginIds,
        intentReads: list.intentReads.map(({ pluginId, response: { hostingCapability, intent } }) => ({ pluginId, response: {
            availabilityCursor: 0, hostingCapability, release: null, uiArtifacts: [], packageAssets: [],
            intent: intent && { pluginId, desiredVersion: null, enabled: intent.enabled, offlineUiHosting: "disabled",
                writableCollections: [], revision: "0", ...(intent.projectScope ? { projectScope: { kind: "only", projectKeys: [] } } : {}) },
        } })) };
}

/**
 * The one HTTP projection of the Availability action family. Present-user
 * operations are Account-authenticated; only machine publication additionally
 * requires the incumbent installation-publisher proof.
 */
export function registerPluginAvailabilityRoutes(
    app: Fastify,
    options: PluginAvailabilityRoutesOptions = {},
): void {
    const operations = options.operations ?? createPluginAvailabilityOperations();
    const intentReadPath = PluginAvailabilityActionHttpPathsV1[PLUGIN_AVAILABILITY_INTENT_READ_ACTION_ID];
    const intentsListPath = PluginAvailabilityActionHttpPathsV1[
        "account.plugins.availability.intents.list"
    ];
    const intentSetPath = PluginAvailabilityActionHttpPathsV1[
        "account.plugins.availability.intent.set"
    ];
    const collectionWritersClaimPath = PluginAvailabilityActionHttpPathsV1[
        "account.plugins.availability.collectionWriters.claim"
    ];
    const releaseReadPath = PluginAvailabilityActionHttpPathsV1[
        "account.plugins.availability.release.read"
    ];
    const releasePublishPath = PluginAvailabilityActionHttpPathsV1[
        "account.plugins.availability.release.publish"
    ];
    const materializationsReportPath = PluginAvailabilityActionHttpPathsV1[
        "account.plugins.availability.materializations.report"
    ];
    const materializationsReadPath = PluginAvailabilityActionHttpPathsV1[
        "account.plugins.availability.materializations.read"
    ];
    const uiArtifactPublishPath = PluginAvailabilityActionHttpPathsV1[
        "account.plugins.availability.uiArtifact.publish"
    ];
    const uiArtifactReadPath = PluginAvailabilityActionHttpPathsV1[
        "account.plugins.availability.uiArtifact.read"
    ];
    const uiArtifactRemovePath = PluginAvailabilityActionHttpPathsV1[
        "account.plugins.availability.uiArtifact.remove"
    ];
    const uiArtifactBrowserFrameIssuePath = PluginAvailabilityActionHttpPathsV1[
        "account.plugins.availability.uiArtifact.browserFrame.issue"
    ];
    const packageAssetPublishPath = PluginAvailabilityActionHttpPathsV1[
        "account.plugins.availability.packageAsset.publish"
    ];
    const packageAssetReadPath = PluginAvailabilityActionHttpPathsV1[
        "account.plugins.availability.packageAsset.read"
    ];
    const packageAssetRemovePath = PluginAvailabilityActionHttpPathsV1[
        "account.plugins.availability.packageAsset.remove"
    ];

    // This is intentionally the sole unauthenticated Availability route. The
    // opaque bearer path has no Account/API authority; its operation rechecks
    // the sealed scope, deployment origin, current hosting, and static policy
    // before returning a byte response.
    app.get(BROWSER_ARTIFACT_CAPABILITY_ROUTE_PATH, async (request, reply) => {
        for (const [name, value] of Object.entries(
            EPHEMERAL_HOSTED_WEB_ASSET_DELIVERY_HEADERS_V1,
        )) {
            reply.header(name, value);
        }
        try {
            const params = request.params as Readonly<{
                capability?: unknown;
                "*"?: unknown;
            }>;
            const response = await operations.readBrowserArtifactFrame({
                capability: typeof params.capability === "string" ? params.capability : "",
                requestPath: typeof params["*"] === "string" ? params["*"] : "",
                request: {
                    protocol: request.protocol,
                    host: request.host,
                },
            });
            reply.header("content-type", response.contentType);
            for (const [name, value] of Object.entries(response.headers)) {
                reply.header(name, value);
            }
            return reply.send(Buffer.from(response.bytes));
        } catch (error) {
            if (error instanceof PluginAvailabilityOperationError) {
                return reply.code(404).send({ error: "Not found" });
            }
            throw error;
        }
    });

    app.post(intentReadPath, {
        preHandler: app.authenticate,
        config: { allowApiToken: true, allowScopedApiToken: true },
    }, async (request, reply) => {
        if (request.apiTokenPrincipal && !evaluateApiTokenGrantV1({
            grant: request.apiTokenPrincipal.grant,
            actionId: PLUGIN_AVAILABILITY_INTENT_READ_ACTION_ID,
        }).ok) return reply.code(403).send({ error: "credential_scope_denied" });
        try {
            return await operations.readIntent({
                accountId: requestUserId(request),
                input: request.body,
            });
        } catch (error) {
            await sendOperationError(reply, error);
            return reply;
        }
    });

    app.post(intentsListPath, {
        preHandler: app.authenticate,
    }, async (request, reply) => {
        try {
            const list = await operations.listIntentIds({
                accountId: requestUserId(request),
                input: request.body,
            });
            return request.restrictedMachineRunAdmission ? projectPluginSwitches(list) : list;
        } catch (error) {
            await sendOperationError(reply, error);
            return reply;
        }
    });

    app.post(intentSetPath, {
        preHandler: app.authenticate,
    }, async (request, reply) => {
        try {
            return await operations.setIntent({
                accountId: requestUserId(request),
                input: request.body,
            });
        } catch (error) {
            await sendOperationError(reply, error);
            return reply;
        }
    });

    for (const [path, claim] of [
        [collectionWritersClaimPath, operations.claimCollectionWriters],
        [PLUGIN_AVAILABILITY_COLLECTION_WRITERS_CLAIM_BATCH_HTTP_PATH_V1, operations.claimCollectionWritersBatch],
    ] as const) {
        app.post(path, { preHandler: app.authenticate }, async (request, reply) => {
            try {
                const accountId = requestUserId(request);
                reply.header(COLLECTION_WRITER_CLAIM_FORMAT_HEADER, COLLECTION_WRITER_SHARED_ACTION_SCHEMAS_V1);
                const decoded = unpackCollectionWriterClaimBodyV1(request.body, {
                    batch: path === PLUGIN_AVAILABILITY_COLLECTION_WRITERS_CLAIM_BATCH_HTTP_PATH_V1,
                    bodyLimit: request.routeOptions.bodyLimit,
                    utf8Bytes: Buffer.byteLength,
                });
                if ('error' in decoded) {
                    if (decoded.error === 'body_too_large') {
                        return reply.code(413).send({
                            statusCode: 413, code: 'FST_ERR_CTP_BODY_TOO_LARGE',
                            error: 'Payload Too Large', message: 'Request body is too large',
                        });
                    }
                    throw new PluginAvailabilityOperationError('plugin_availability_invalid_request');
                }
                const verifyPublisher = () => verifyPluginInstallationPublisherHeader({
                    accountId, request: { method: request.method, headers: request.headers, body: decoded.body }, path,
                    cooperativeBodyBinding: 'decoded-collection-claims',
                });
                const publisher = await (path === PLUGIN_AVAILABILITY_COLLECTION_WRITERS_CLAIM_BATCH_HTTP_PATH_V1
                    ? claimBatchTurns.inLock(verifyPublisher) : verifyPublisher());
                return await claim({
                    accountId, input: decoded.body, ...(publisher ? { publisher } : {}),
                    decodedJson: true,
                });
            } catch (error) {
                await sendOperationError(reply, error);
                return reply;
            }
        });
    }

    app.post(releaseReadPath, {
        preHandler: app.authenticate,
    }, async (request, reply) => {
        try {
            return await operations.readRelease({
                accountId: requestUserId(request),
                input: request.body,
            });
        } catch (error) {
            await sendOperationError(reply, error);
            return reply;
        }
    });

    app.post<{ Querystring: {
        [PLUGIN_AVAILABILITY_GROUP_REPORT_TIME_QUERY]?: string;
        [PLUGIN_AVAILABILITY_INCLUDE_INTENT_CENSUS_QUERY]?: string;
        [PLUGIN_AVAILABILITY_OMIT_INTENT_DECLARATIONS_QUERY]?: string;
    } }>(materializationsReadPath, {
        preHandler: app.authenticate,
    }, async (request, reply) => {
        try {
            const timings: string[] = [];
            const record = (phase: string, duration: number) => timings.push(`${phase};dur=${duration.toFixed(3)}`);
            const accountId = requestUserId(request);
            const inventoryStarted = performance.now();
            const materializations = await operations.readMaterializations({ accountId, input: request.body });
            record('inventory', performance.now() - inventoryStarted);
            const includeIntents = request.query[PLUGIN_AVAILABILITY_INCLUDE_INTENT_CENSUS_QUERY] === '1';
            const projectionStarted = performance.now();
            let body = encodePluginAccountAvailabilityMaterializationsReadV1(materializations, {
                compactCensus: request.headers.accept === PLUGIN_AVAILABILITY_COMPACT_CENSUS_MEDIA_TYPE,
                groupReportTime: request.query[PLUGIN_AVAILABILITY_GROUP_REPORT_TIME_QUERY] === '1',
                sha256Hex: identity => hash('sha256', identity),
            });
            record('projection', performance.now() - projectionStarted);

            if (includeIntents) {
                const intentStarted = performance.now();
                const knownPluginIds = new Set<string>();
                for (const snapshot of materializations.snapshots) {
                    for (const row of snapshot.materializations) knownPluginIds.add(row.pluginId);
                }
                try {
                    const omitDeclarations = request.query[PLUGIN_AVAILABILITY_OMIT_INTENT_DECLARATIONS_QUERY] === '1';
                    const intentCensus = await operations.listIntentIds({ accountId, input: {
                        knownPluginIds: [...knownPluginIds], ...(omitDeclarations ? { omitDeclarations: true } : {}),
                    } });
                    body = { ...body, intentCensus };
                } catch (error) {
                    // Preserve the admitted inventory and let the existing census
                    // retry classify the failure through the ordinary intent route.
                    request.log.warn({ code: error instanceof PluginAvailabilityOperationError ? error.code : undefined },
                        'Combined plugin Availability census could not include its first intent page');
                }
                record('intent', performance.now() - intentStarted);
            }

            // Serialize once before sending the header. Compression and network
            // delivery happen after these server preparation timings.
            const serializeStarted = performance.now();
            const json = reply.serialize(body);
            record('serialize', performance.now() - serializeStarted);
            record('total', reply.elapsedTime);
            // Join this response's inventory timing to the existing driver and application spans.
            const requestId = readWebLatencyRequestId();
            if (requestId !== undefined) reply.header('x-request-id', requestId);
            return reply.header('Server-Timing', timings.join(', '))
                .type('application/json; charset=utf-8').send(json);
        } catch (error) {
            await sendOperationError(reply, error);
            return reply;
        }
    });

    app.post(uiArtifactPublishPath, {
        preHandler: app.authenticate,
    }, async (request, reply) => {
        try {
            return await operations.publishUiArtifact({
                accountId: requestUserId(request),
                input: request.body,
            });
        } catch (error) {
            await sendOperationError(reply, error);
            return reply;
        }
    });

    app.post(uiArtifactReadPath, {
        preHandler: app.authenticate,
    }, async (request, reply) => {
        try {
            const result = await operations.readUiArtifact({
                accountId: requestUserId(request),
                input: request.body,
            });
            return result;
        } catch (error) {
            await sendOperationError(reply, error);
            return reply;
        }
    });

    app.post(packageAssetPublishPath, {
        preHandler: app.authenticate,
    }, async (request, reply) => {
        try {
            return await operations.publishPackageAsset({
                accountId: requestUserId(request),
                input: request.body,
            });
        } catch (error) {
            await sendOperationError(reply, error);
            return reply;
        }
    });

    app.post(packageAssetReadPath, {
        preHandler: app.authenticate,
    }, async (request, reply) => {
        try {
            const result = await operations.readPackageAsset({
                accountId: requestUserId(request),
                input: request.body,
            });
            return result;
        } catch (error) {
            await sendOperationError(reply, error);
            return reply;
        }
    });

    app.post(packageAssetRemovePath, {
        preHandler: app.authenticate,
    }, async (request, reply) => {
        try {
            return await operations.removePackageAsset({
                accountId: requestUserId(request),
                input: request.body,
            });
        } catch (error) {
            await sendOperationError(reply, error);
            return reply;
        }
    });

    app.post(uiArtifactBrowserFrameIssuePath, {
        preHandler: app.authenticate,
    }, async (request, reply) => {
        try {
            return await operations.issueBrowserArtifactFrame({
                accountId: requestUserId(request),
                input: request.body,
            });
        } catch (error) {
            await sendOperationError(reply, error);
            return reply;
        }
    });

    app.post(uiArtifactRemovePath, {
        preHandler: app.authenticate,
    }, async (request, reply) => {
        try {
            return await operations.removeUiArtifact({
                accountId: requestUserId(request),
                input: request.body,
            });
        } catch (error) {
            await sendOperationError(reply, error);
            return reply;
        }
    });

    app.post(releasePublishPath, {
        preHandler: app.authenticate,
    }, async (request, reply) => {
        try {
            const accountId = requestUserId(request);
            await verifyPluginInstallationPublisherHeader({
                accountId,
                request,
                path: releasePublishPath,
                required: true,
            });
            return await operations.publishRelease({
                accountId,
                input: request.body,
            });
        } catch (error) {
            await sendOperationError(reply, error);
            return reply;
        }
    });

    app.post(materializationsReportPath, {
        preHandler: app.authenticate,
    }, async (request, reply) => {
        try {
            const accountId = requestUserId(request);
            const publisher = await verifyPluginInstallationPublisherHeader({
                accountId,
                request,
                path: materializationsReportPath,
                required: true,
                cooperativeBodyBinding: true,
            });
            if (!publisher) {
                throw new PluginAvailabilityOperationError(
                    "plugin_availability_publisher_proof_required",
                );
            }
            return await operations.reportMaterializations({
                accountId,
                publisherMachineId: publisher.machineId,
                input: request.body,
            });
        } catch (error) {
            await sendOperationError(reply, error);
            return reply;
        }
    });
}
