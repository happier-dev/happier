import { AccountScopedWritePolicyChangedResponseSchema } from '@happier-dev/protocol/account/encryptionMode';
import { ACCOUNT_SCOPED_BLOB_V2_PREFIX } from '@happier-dev/protocol/crypto/accountScopedCipherEnvelope';
import { z } from "zod/mini";
import type { Fastify } from "../../../types";
import { CONNECTED_SERVICE_ERROR_CODES, ConnectedAccountManagedResourcesReviewRequiredSchema } from '@happier-dev/protocol/connect/connectedServiceErrors';
import { ConnectedServiceCredentialMutationSupersededV1Schema, SealedConnectedServiceCredentialV1Schema } from '@happier-dev/protocol/connect/connected-service-schemas';
import { ConnectedServiceIdSchema, type ConnectedServiceId } from '@happier-dev/protocol/connect/connected-service-bindings';

import { encodeCredentialTokenBytes } from "./credentialTokenCodec";
import { ConnectedServiceProfileIdSchema } from "./profileIdSchema";
import { type ConnectedServiceCredentialMetadataV2 } from "./credentialMetadataV2";
import { NotFoundSchema } from "../../../schemas/notFoundSchema";
import { isServerFeatureEnabledForRequest } from "@/app/features/catalog/serverFeatureGate";
import { mutateConnectedServiceCredential } from "../credentials/mutation";
import {
  connectedServiceCredentialMutationGuardFields,
  validateConnectedServiceCredentialMutationGuard,
} from "../credentials/mutationGuardSchema";
import { ConnectedServiceCredentialDeleteQuerySchema } from "../credentials/credentialDeleteQuerySchema";
import { projectConnectedAccountCredentialDeleteResponse } from "../credentials/credentialDeleteResponse";
import {
  deleteQualifiedConnectedServiceCredentialForStorageMode,
  readQualifiedConnectedServiceCredentialForLegacyProjection,
} from "../qualifiedConnectedAccounts/credentialRepository";
import {
  classifyQualifiedConnectedAccountLegacyAuthenticationMode,
  resolveLegacyQualifiedConnectedAccountService,
} from "../qualifiedConnectedAccounts/identity";
import { readRequestHomeEnv } from "@/app/home/settings/requestHomeEnv";

export function registerConnectedServiceCredentialRoutesV2(
  app: Fastify,
  params: Readonly<{ credentialMaxLen: number }>,
): void {
  const credentialMaxLen = params.credentialMaxLen;

  app.post("/v2/connect/:serviceId/profiles/:profileId/credential", {
    preHandler: app.authenticate,
    schema: {
      params: z.object({
        serviceId: ConnectedServiceIdSchema,
        profileId: ConnectedServiceProfileIdSchema,
      }),
      body: z.object({
        sealed: SealedConnectedServiceCredentialV1Schema,
        metadata: z.optional(z.object({
          kind: z.enum(["oauth", "token"]),
          providerEmail: z.optional(z.nullable(z.string().check(z.minLength(1)))),
          providerAccountId: z.optional(z.nullable(z.string().check(z.minLength(1)))),
          expiresAt: z.optional(z.nullable(z.number().check(z.int(), z.nonnegative()))),
        })),
        reconnect: z.optional(z.object({
          allowProviderIdentityChange: z._default(z.optional(z.boolean()), false),
        })),
        ...connectedServiceCredentialMutationGuardFields,
      }).check(z.superRefine(validateConnectedServiceCredentialMutationGuard)),
      response: {
        200: z.object({ success: z.literal(true), credentialRevision: z.string() }),
        400: z.unknown(),
        413: z.object({ error: z.literal("connect_credential_invalid") }),
        503: z.object({ error: z.literal('broker_operation_unavailable') }),
        409: z.union([
          AccountScopedWritePolicyChangedResponseSchema,
          z.object({ error: z.literal(CONNECTED_SERVICE_ERROR_CODES.reconnectProviderIdentityMismatch) }),
          z.object({
            error: z.literal(CONNECTED_SERVICE_ERROR_CODES.credentialMutationSuperseded),
            reason: z.enum(["revision_mismatch", "refresh_lease_lost"]),
            credentialRevision: z.nullable(z.string()),
          }),
          z.object({ error: z.literal("connect_credential_unsupported_format") }),
        ]),
      },
    },
  }, async (request, reply) => {
    const userId = request.userId;
    const serviceId = request.params.serviceId satisfies ConnectedServiceId;
    const profileId = request.params.profileId;
    const sealed = request.body.sealed;
    const meta = request.body.metadata;

    if ((sealed.format === 'account_scoped_v2') !== sealed.ciphertext.startsWith(ACCOUNT_SCOPED_BLOB_V2_PREFIX)) {
      return reply.code(400).send({ error: 'connect_credential_invalid' });
    }
    if (sealed.ciphertext.length > credentialMaxLen) {
      return reply.code(413).send({ error: "connect_credential_invalid" });
    }

    const metadata: ConnectedServiceCredentialMetadataV2 = {
      v: 2,
      format: sealed.format,
      kind: meta?.kind ?? "oauth",
      providerEmail: meta?.providerEmail ?? null,
      providerAccountId: meta?.providerAccountId ?? null,
    };

    const result = await mutateConnectedServiceCredential({
      accountId: userId,
      serviceId,
      profileId,
      token: encodeCredentialTokenBytes(sealed.ciphertext),
      metadata,
      expiresAt: meta?.expiresAt ? new Date(meta.expiresAt) : null,
      storageMode: "sealed",
      allowProviderIdentityChange: request.body.reconnect?.allowProviderIdentityChange === true,
      ...(request.body.expectedCredentialRevision !== undefined
        ? { expectedCredentialRevision: request.body.expectedCredentialRevision }
        : {}),
      ...(request.body.refreshLeaseOwnerId ? { refreshLeaseOwnerId: request.body.refreshLeaseOwnerId } : {}),
    });
    if (result.status === 'account_scoped_write_policy_changed') {
      return reply.code(409).send({ error: result.status, currentness: result.currentness });
    }
    if (result.status === 'broker_operation_unavailable') {
      return reply.code(503).send({ error: result.status });
    }
    if (result.status === "provider_identity_mismatch") {
      return reply.code(409).send({ error: CONNECTED_SERVICE_ERROR_CODES.reconnectProviderIdentityMismatch });
    }
    if (result.status === "unsupported_format") {
      return reply.code(409).send({ error: "connect_credential_unsupported_format" });
    }
    if (
      result.status === "storage_mode_mismatch"
      || result.status === "revision_required"
    ) {
      return reply.code(400).send({ error: "connect_credential_invalid" });
    }
    if (result.status === "superseded") {
      return reply.code(409).send({
        error: CONNECTED_SERVICE_ERROR_CODES.credentialMutationSuperseded,
        reason: result.reason,
        credentialRevision: result.credentialRevision,
      });
    }

    return reply.send({ success: true, credentialRevision: result.credentialRevision });
  });

  app.get("/v2/connect/:serviceId/profiles/:profileId/credential", {
    preHandler: app.authenticate,
    schema: {
      params: z.object({
        serviceId: ConnectedServiceIdSchema,
        profileId: ConnectedServiceProfileIdSchema,
      }),
      response: {
        200: z.object({
          credentialRevision: z.optional(z.string()),
          sealed: SealedConnectedServiceCredentialV1Schema,
          metadata: z.object({
            kind: z.enum(["oauth", "token"]),
            providerEmail: z.optional(z.nullable(z.string())),
            providerAccountId: z.optional(z.nullable(z.string())),
            expiresAt: z.optional(z.nullable(z.number().check(z.int(), z.nonnegative()))),
          }),
        }),
        404: z.union([NotFoundSchema, z.object({ error: z.literal("connect_credential_not_found") })]),
        409: z.object({ error: z.literal("connect_credential_unsupported_format") }),
      },
    },
  }, async (request, reply) => {
    const userId = request.userId;
    const serviceId = request.params.serviceId satisfies ConnectedServiceId;
    const profileId = request.params.profileId;
    const service =
      resolveLegacyQualifiedConnectedAccountService(serviceId);

    const result =
      await readQualifiedConnectedServiceCredentialForLegacyProjection({
        accountId: userId,
        ref: {
          service,
          accountId: profileId,
        },
      });
    if (result.status !== "resolved") {
      if (result.status === "not_found") {
        return reply.code(404).send({
          error: "connect_credential_not_found",
        });
      }
      return reply.code(409).send({
        error: "connect_credential_unsupported_format",
      });
    }
    const snapshot = result.credential;
    if (
      snapshot.content.t !== "encrypted"
      || snapshot.authenticationModeId === null
    ) {
      return reply.code(409).send({ error: "connect_credential_unsupported_format" });
    }
    // Passive old-reader retrieval preserves the historical kind even when
    // the mode is no longer supported for current profile selection.
    const legacyMode =
      classifyQualifiedConnectedAccountLegacyAuthenticationMode({
        service,
        authenticationModeId: snapshot.authenticationModeId,
      });
    if (!legacyMode) {
      return reply.code(409).send({
        error: "connect_credential_unsupported_format",
      });
    }
    const response = {
      sealed: {
        format: snapshot.content.c.startsWith(ACCOUNT_SCOPED_BLOB_V2_PREFIX)
          ? 'account_scoped_v2' as const : 'account_scoped_v1' as const,
        ciphertext: snapshot.content.c,
      },
      metadata: {
        kind: legacyMode.credentialKind,
        providerEmail:
          snapshot.metadata.providerIdentity?.email ?? null,
        providerAccountId:
          snapshot.metadata.providerIdentity?.accountId ?? null,
        expiresAt: snapshot.expiresAt,
      },
    };
    return snapshot.revisionSemantics === "revisioned"
      && snapshot.credentialRevision !== null
      ? reply.send({ ...response, credentialRevision: snapshot.credentialRevision })
      : reply.send(response);
  });

  app.delete("/v2/connect/:serviceId/profiles/:profileId/credential", {
    preHandler: app.authenticate,
    schema: {
      params: z.object({
        serviceId: ConnectedServiceIdSchema,
        profileId: ConnectedServiceProfileIdSchema,
      }),
      querystring: ConnectedServiceCredentialDeleteQuerySchema,
      response: {
        200: z.object({ success: z.literal(true) }),
        400: z.object({ error: z.literal("connect_credential_invalid") }),
        404: z.union([NotFoundSchema, z.object({ error: z.literal("connect_credential_not_found") })]),
        409: z.union([
          z.object({ error: z.literal("connect_credential_referenced_by_group") }),
          ConnectedServiceCredentialMutationSupersededV1Schema,
          ConnectedAccountManagedResourcesReviewRequiredSchema,
        ]),
      },
    },
  }, async (request, reply) => {
    const requestHomeEnv = await readRequestHomeEnv(request);
    const userId = request.userId;
    const serviceId = request.params.serviceId satisfies ConnectedServiceId;
    const profileId = request.params.profileId;

    const result =
      await deleteQualifiedConnectedServiceCredentialForStorageMode({
        accountId: userId,
        ref: {
          service:
            resolveLegacyQualifiedConnectedAccountService(serviceId),
          accountId: profileId,
        },
        expectedStorageMode: "sealed",
        ...(request.query.expectedCredentialRevision
          ? { expectedCredentialRevision: request.query.expectedCredentialRevision }
          : {}),
        cleanupGroupReferences: request.query.cleanupGroupReferences === true
          || !isServerFeatureEnabledForRequest("connectedServices.accountGroups", requestHomeEnv),
      });
    if (
      result.status === "storage_mode_mismatch"
      || result.status === "revision_required"
    ) {
      return reply.code(400).send({ error: "connect_credential_invalid" });
    }
    if (result.status === "not_found") return reply.code(404).send({ error: "connect_credential_not_found" });
    if (result.status === "referenced") {
      return reply.code(409).send({ error: "connect_credential_referenced_by_group" });
    }
    if (result.status === "superseded") {
      return reply.code(409).send({
        error: CONNECTED_SERVICE_ERROR_CODES.credentialMutationSuperseded,
        reason: "revision_mismatch",
        credentialRevision: result.credentialRevision,
      });
    }

    const response = projectConnectedAccountCredentialDeleteResponse(result);
    return response.statusCode === 200 ? reply.code(200).send(response.body) : reply.code(409).send(response.body);
  });
}
