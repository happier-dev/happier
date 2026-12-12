import { normalizeActionsSettingsV1 } from "@happier-dev/protocol/actions/actionSettings";
import { resolveActionApprovalRouting } from "@happier-dev/protocol/actions/actionApprovalPolicy";
import { getActionSpec, type ActionSpec } from "@happier-dev/protocol/actions/actionSpecs";
import { resolveCredentialActionAdmissionV1 } from "@happier-dev/protocol/actions/decisionAuthority";
import { resolveActionSurfaceAvailability } from "@happier-dev/protocol/actions/actionSurfaceAvailability";
import type { ExternalActionServerPrincipalV1 } from "@happier-dev/protocol/actions/externalActionApi";

import { resolveEffectiveAccountEncryptionModeFromAccountRow } from "@/app/encryption/accountEncryptionMode";
import { openPlainAccountSettingsDbValue } from "@/app/encryption/accountSettingsStorage";
import { db } from "@/storage/db";

/** Supplies authenticated Home context to the shared Action policy for a caller without an approval host. */
export async function admitHeadlessAction(input: Readonly<{
    actionId: Parameters<typeof getActionSpec>[0];
    actionInput: unknown;
    principal: ExternalActionServerPrincipalV1;
    surface: keyof ActionSpec["surfaces"];
    approvalOwner?: "receiver";
}>) {
    const { actionId, actionInput, principal, surface, approvalOwner } = input;
    const spec = getActionSpec(actionId);
    const externalActionCredential = "grant" in principal ? principal : undefined;
    const credential = resolveCredentialActionAdmissionV1({
        spec,
        actionInput,
        surface,
        authority: principal.authority,
        grant: externalActionCredential?.grant ?? null,
        hasExternalCredential: externalActionCredential !== undefined,
    });
    if (!credential.ok) return credential;

    const account = await db.account.findUnique({
        where: { id: principal.accountId },
        select: { encryptionMode: true, settings: true },
    });
    const encryption = account && resolveEffectiveAccountEncryptionModeFromAccountRow(account);
    if (!account || encryption?.status !== "ready") {
        return { ok: false, errorCode: "account_encryption_mode_unavailable" } as const;
    }
    const content = encryption.mode === "plain"
        ? openPlainAccountSettingsDbValue({ accountId: principal.accountId, dbValue: account.settings })
        : null;
    const settings = content?.t === "plain"
        ? normalizeActionsSettingsV1(content.v.actionsSettingsV1)
        : undefined;
    const context = { surface, authority: principal.authority, externalActionCredential, actionsSettings: settings };
    if (surface === "mcp" && !approvalOwner
        && !resolveActionSurfaceAvailability({ actionId, surface, settings }).available) {
        return { ok: false, errorCode: "action_disabled" } as const;
    }
    const approval = resolveActionApprovalRouting({ actionId, spec, input: actionInput, context, settings, approvalOwner });
    if (approval.required) {
        return {
            ok: false,
            errorCode: "approval_required",
            context,
            encryptionMode: encryption.mode,
            approval,
        } as const;
    }

    return { ok: true, context, encryptionMode: encryption.mode } as const;
}
