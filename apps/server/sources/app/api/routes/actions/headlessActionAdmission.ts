import { isActionEnabledByActionsSettings, normalizeActionsSettingsV1 } from "@happier-dev/protocol/actions/actionSettings";
import { readPersonsYesV1, resolveActionApprovalRouting } from "@happier-dev/protocol/actions/actionApprovalPolicy";
import { getActionSpec, type ActionSpec } from "@happier-dev/protocol/actions/actionSpecs";
import { resolveCredentialActionAdmissionV1 } from "@happier-dev/protocol/actions/decisionAuthority";
import { resolveActionSurfaceAvailability } from "@happier-dev/protocol/actions/actionSurfaceAvailability";
import type { ExternalActionServerPrincipalV1 } from "@happier-dev/protocol/actions/externalActionApi";
import { evaluateApiTokenGrantV1 } from "@happier-dev/protocol/auth/apiTokenGrant";
import type { QualifiedPluginActionId } from "@happier-dev/protocol/plugins/actions/qualifiedActionId";

import { resolveEffectiveAccountEncryptionModeFromAccountRow } from "@/app/encryption/accountEncryptionMode";
import { openPlainAccountSettingsDbValue } from "@/app/encryption/accountSettingsStorage";
import { db } from "@/storage/db";
import { storageSql } from "@/storage/storageSql";

export type HeadlessActionAccountState = Readonly<{
    encryptionMode: string;
    settings: string | null;
    encryptedSettings: 'stored' | null;
}>;

/**
 * Projects Settings content only for Plain Accounts. Approval routing needs
 * only the presence of Encrypted Account Settings, never the ciphertext.
 */
export async function readHeadlessActionAccountState(
    accountId: string,
): Promise<HeadlessActionAccountState | null> {
    const { sql: runtime, identifier: id } = storageSql();
    const rows = await db.$queryRaw<HeadlessActionAccountState[]>(
        runtime.sql`SELECT ${id("encryptionMode")},
            CASE WHEN ${id("encryptionMode")} = 'plain' THEN ${id("settings")} ELSE NULL END AS ${id("settings")},
            CASE WHEN ${id("encryptionMode")} = 'e2ee' AND ${id("settings")} IS NOT NULL THEN 'stored' ELSE NULL END AS ${id("encryptedSettings")}
            FROM ${id("Account")} WHERE ${id("id")} = ${accountId}`,
    );
    return rows[0] ?? null;
}

function readHeadlessActionSettings(accountId: string, account: HeadlessActionAccountState) {
    const content = openPlainAccountSettingsDbValue({ accountId, dbValue: account.settings });
    return content?.t === "plain" ? {
        accountSettings: content.v,
        actionsSettings: normalizeActionsSettingsV1(content.v.actionsSettingsV1),
    } : { accountSettings: account.settings === null ? {} : null, actionsSettings: undefined };
}

export async function readHeadlessActionToolSettings(accountId: string) {
    const account = await readHeadlessActionAccountState(accountId);
    // The projected row does not contain Settings content for encrypted Accounts.
    return account?.settings ? readHeadlessActionSettings(accountId, account).actionsSettings : undefined;
}

/** Supplies authenticated Home context to the shared Action policy for a caller without an approval host. */
export async function admitHeadlessAction(input: Readonly<{
    actionId: Parameters<typeof getActionSpec>[0];
    actionInput: unknown;
    principal: ExternalActionServerPrincipalV1;
    surface: keyof ActionSpec["surfaces"];
    approvalOwner?: "receiver";
    /** A key calls these Actions directly on the Home, with no receiving computer to check its grant. */
    homeApiKeyAction?: Readonly<{ externalActionId: string; qualifiedActionId?: QualifiedPluginActionId }>;
    /** Optional already-read Account state from `readHeadlessActionAccountState` for this request. */
    accountState?: HeadlessActionAccountState | null;
}>) {
    const { actionId, actionInput, principal, surface, approvalOwner } = input;
    const spec = getActionSpec(actionId);
    const externalActionCredential = "grant" in principal ? principal : undefined;
    const { homeApiKeyAction } = input;
    const profileActionId = homeApiKeyAction?.qualifiedActionId;
    const contributedDefinition = profileActionId ? { id: profileActionId } : undefined;
    if (homeApiKeyAction && externalActionCredential) {
        const grant = evaluateApiTokenGrantV1({
            grant: externalActionCredential.grant, actionId: homeApiKeyAction.externalActionId, surface,
            contributedQualifiedId: profileActionId, contributedDefinition,
        });
        if (!grant.ok) return { ok: false, errorCode: "credential_scope_denied", grantRefusal: grant } as const;
    }
    const credential = resolveCredentialActionAdmissionV1({
        spec,
        actionInput,
        surface,
        authority: principal.authority,
        grant: externalActionCredential?.grant ?? null,
        hasExternalCredential: externalActionCredential !== undefined,
    });
    if (!credential.ok) return credential;

    const account = input.accountState !== undefined
        ? input.accountState
        : await readHeadlessActionAccountState(principal.accountId);
    const encryption = account && resolveEffectiveAccountEncryptionModeFromAccountRow(account);
    if (!account || encryption?.status !== "ready") {
        return { ok: false, errorCode: "account_encryption_mode_unavailable" } as const;
    }
    const opened = encryption.mode === "plain" ? readHeadlessActionSettings(principal.accountId, account) : null;
    const settings = opened?.actionsSettings;
    const context = { surface, authority: principal.authority, externalActionCredential, actionsSettings: settings };
    if (surface === "mcp" && !approvalOwner
        && !resolveActionSurfaceAvailability({ actionId, surface, settings }).available) {
        return { ok: false, errorCode: "action_disabled" } as const;
    }
    if (homeApiKeyAction && settings
        && !isActionEnabledByActionsSettings(profileActionId ?? actionId, settings, { surface, actionDefinition: contributedDefinition })) {
        return { ok: false, errorCode: "action_disabled" } as const;
    }
    const approval = resolveActionApprovalRouting({ actionId, spec, input: actionInput, context, settings, approvalOwner, profileActionId,
        accountSettingsUnreadable: account.encryptedSettings === 'stored' });
    if (approval.required) {
        return {
            ok: false,
            errorCode: "approval_required",
            context,
            encryptionMode: encryption.mode,
            approval,
            accountState: account,
        } as const;
    }

    return { ok: true, context, encryptionMode: encryption.mode, accountState: account,
        /** Null when Home can't read this Account's Settings. */
        accountSettings: opened?.accountSettings ?? null,
        namedToken: readPersonsYesV1(context, profileActionId ?? actionId, actionInput) === "named_token" } as const;
}
