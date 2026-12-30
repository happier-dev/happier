import { z } from "zod/mini";

import { AutomationConversationActionHttpPathsV1, AutomationConversationActionHttpRequestSchemasV1 } from '@happier-dev/protocol/automations/event';
import { AutomationConversationAdmitResultV1Schema } from '@happier-dev/protocol/automations/result-delivery';
import { AutomationConversationTargetsListResultV1Schema, AutomationConversationTargetVerifyResultV1Schema } from '@happier-dev/protocol/automations/automationActionSpecsV1';

import {
    admitAutomationConversationV1,
    admitEncryptedAutomationConversationV1,
    AutomationConversationAdmissionCallerError,
} from "@/app/automations/automationConversationAdmissionService";
import {
    AutomationConversationTargetVerificationCallerError,
    listAutomationConversationTargetsV1,
    verifyAutomationConversationTargetV1,
} from "@/app/automations/automationConversationTargetVerificationService";
import {
    PluginInstallationPublisherProofError,
    verifyPluginInstallationPublisherHeader,
} from "@/app/plugins/installations/publisherProof";
import { AutomationRunAdmissionFeatureDisabledError } from "@/app/automations/automationRunAdmissionService";
import type { Fastify } from "../../types";

const TARGET_VERIFY_PATH = AutomationConversationActionHttpPathsV1[
    "automation.conversation.target.verify"
];
const TARGET_LIST_PATH = AutomationConversationActionHttpPathsV1[
    "automation.conversation.targets.list"
];
const ADMIT_PATH = AutomationConversationActionHttpPathsV1[
    "automation.conversation.admit"
];

type RouteDependencies = Readonly<{
    admit: typeof admitAutomationConversationV1;
    admitEncrypted: typeof admitEncryptedAutomationConversationV1;
    listTargets: typeof listAutomationConversationTargetsV1;
    verifyTarget: typeof verifyAutomationConversationTargetV1;
    verifyPublisher: typeof verifyPluginInstallationPublisherHeader;
}>;

const DEFAULT_DEPENDENCIES: RouteDependencies = {
    admit: admitAutomationConversationV1,
    admitEncrypted: admitEncryptedAutomationConversationV1,
    listTargets: listAutomationConversationTargetsV1,
    verifyTarget: verifyAutomationConversationTargetV1,
    verifyPublisher: verifyPluginInstallationPublisherHeader,
};

export function registerAutomationConversationRoutes(
    app: Fastify,
    dependencies: Partial<RouteDependencies> = DEFAULT_DEPENDENCIES,
    admissionApp: Fastify = app,
): void {
    const resolvedDependencies: RouteDependencies = {
        ...DEFAULT_DEPENDENCIES,
        ...dependencies,
    };

    app.post(TARGET_LIST_PATH, {
        preHandler: app.authenticate,
        schema: {
            body: AutomationConversationActionHttpRequestSchemasV1[
                "automation.conversation.targets.list"
            ],
            response: {
                200: AutomationConversationTargetsListResultV1Schema,
                401: z.null(),
            },
        },
    }, async (request, reply) => {
        reply.header("Cache-Control", "no-store");
        try {
            const publisher = await resolvedDependencies.verifyPublisher({
                accountId: request.userId,
                request,
                path: TARGET_LIST_PATH,
                required: true,
            });
            if (!publisher) return reply.code(401).send(null);
            if (request.body.caller.materialization.machineId !== publisher.machineId) {
                return reply.code(401).send(null);
            }

            return await reply.send(await resolvedDependencies.listTargets({
                accountId: request.userId,
                caller: {
                    pluginId: request.body.caller.pluginId,
                    machineId: request.body.caller.materialization.machineId,
                    machineInstallationId: publisher.installationId,
                    materializationId:
                        request.body.caller.materialization.materializationId,
                    sourceCustody: request.body.caller.sourceCustody,
                },
                input: request.body.input,
            }));
        } catch (error) {
            if (
                error instanceof PluginInstallationPublisherProofError
                || error instanceof AutomationConversationTargetVerificationCallerError
            ) {
                return reply.code(401).send(null);
            }
            throw error;
        }
    });

    app.post(TARGET_VERIFY_PATH, {
        preHandler: app.authenticate,
        schema: {
            body: AutomationConversationActionHttpRequestSchemasV1[
                "automation.conversation.target.verify"
            ],
            response: {
                200: AutomationConversationTargetVerifyResultV1Schema,
                401: z.null(),
            },
        },
    }, async (request, reply) => {
        reply.header("Cache-Control", "no-store");
        try {
            const publisher = await resolvedDependencies.verifyPublisher({
                accountId: request.userId,
                request,
                path: TARGET_VERIFY_PATH,
                required: true,
            });
            if (!publisher) return reply.code(401).send(null);
            if (request.body.caller.materialization.machineId !== publisher.machineId) {
                return reply.code(401).send(null);
            }

            return await reply.send(await resolvedDependencies.verifyTarget({
                accountId: request.userId,
                caller: {
                    pluginId: request.body.caller.pluginId,
                    machineId: request.body.caller.materialization.machineId,
                    machineInstallationId: publisher.installationId,
                    materializationId:
                        request.body.caller.materialization.materializationId,
                    sourceCustody: request.body.caller.sourceCustody,
                },
                input: request.body.input,
            }));
        } catch (error) {
            if (
                error instanceof PluginInstallationPublisherProofError
                || error instanceof AutomationConversationTargetVerificationCallerError
            ) {
                return reply.code(401).send(null);
            }
            throw error;
        }
    });

    admissionApp.post(ADMIT_PATH, {
        preHandler: app.authenticate,
        schema: {
            body: AutomationConversationActionHttpRequestSchemasV1[
                "automation.conversation.admit"
            ],
            response: {
                200: AutomationConversationAdmitResultV1Schema,
                401: z.null(),
                409: z.object({ error: z.literal("feature_disabled") }),
            },
        },
    }, async (request, reply) => {
        reply.header("Cache-Control", "no-store");
        try {
            const publisher = await resolvedDependencies.verifyPublisher({
                accountId: request.userId,
                request,
                path: ADMIT_PATH,
                required: true,
            });
            if (!publisher) return reply.code(401).send(null);
            if (request.body.caller.materialization.machineId !== publisher.machineId) {
                return reply.code(401).send(null);
            }

            const admissionCaller = {
                pluginId: request.body.caller.pluginId,
                contributionLocalId: request.body.caller.contributionLocalId,
                machineId: request.body.caller.materialization.machineId,
                machineInstallationId: publisher.installationId,
                materializationId:
                    request.body.caller.materialization.materializationId,
                sourceCustody: request.body.caller.sourceCustody,
            };
            const { webhookInvocationReference, durableWebhook } = request.body;
            const webhookEvidence = {
                ...(webhookInvocationReference === undefined ? {} : { webhookInvocationReference }),
                ...(durableWebhook === undefined ? {} : { durableWebhook }),
            };
            // The wire arm names the Account mode the admitting host produced
            // for. An encrypted body carries no plugin input at all, so there
            // is nothing to route into the plain reader.
            return await reply.send("hostEvidence" in request.body
                ? await resolvedDependencies.admitEncrypted({
                    accountId: request.userId,
                    caller: admissionCaller,
                    hostEvidence: request.body.hostEvidence,
                    io: app.machineDaemonPresence,
                    ...webhookEvidence,
                })
                : await resolvedDependencies.admit({
                    accountId: request.userId,
                    caller: admissionCaller,
                    input: request.body.input,
                    replyHandoff: request.body.replyHandoff,
                    io: app.machineDaemonPresence,
                    ...webhookEvidence,
                }));
        } catch (error) {
            if (error instanceof AutomationRunAdmissionFeatureDisabledError) {
                return reply.code(409).send({ error: error.code });
            }
            if (
                error instanceof PluginInstallationPublisherProofError
                || error instanceof AutomationConversationAdmissionCallerError
            ) {
                return reply.code(401).send(null);
            }
            throw error;
        }
    });
}
