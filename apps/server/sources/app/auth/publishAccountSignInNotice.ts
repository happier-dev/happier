import {
    AccountNoticeArtifactBodyV1Schema,
    AccountNoticePushDataV1Schema,
} from "@happier-dev/protocol/activity/usageNoticeArtifactV1";
import { PUSH_NOTIFICATION_CATEGORY_IDS } from "@happier-dev/protocol/push/pushNotificationActions";

import { sendAccountExpoPushMessages } from "@/app/activity/accountPushTransport";
import { writeAccountNotice } from "@/app/activity/writeAccountNotice";
import { getOrCreateServerIdentityId } from "@/app/serverIdentity/serverIdentity";
import { db } from "@/storage/db";
import { log } from "@/utils/logging/log";

const source = { kind: "host", topic: "account_sign_in" } as const;
const title = "New sign-in to your Happier account";
const logModule = "account-sign-in-notice";

/** Commit sign-in first. An Artifact refusal or delivery failure cannot interfere with authentication. */
export async function publishAccountSignInNotice(accountId: string, signInId: string): Promise<void> {
    let artifactId: string | null = null;
    try {
        const body = AccountNoticeArtifactBodyV1Schema.parse({ v: 1, source, type: "update", resolved: false, signInId });
        artifactId = await writeAccountNotice({ accountId, title, body, logModule });
    } catch {
        log({ module: logModule, level: "warn", reason: "notice_write_failed" }, "Sign-in Inbox notice skipped");
    }
    const phones = await db.accountPushToken.findMany({
        where: { accountId },
        select: { token: true, clientServerUrl: true },
    });
    if (phones.length === 0) return;
    const serverId = artifactId ? await getOrCreateServerIdentityId() : null;
    await sendAccountExpoPushMessages(phones.map(phone => ({
        accountId,
        token: phone.token,
        message: {
            to: phone.token,
            title,
            ...(artifactId && serverId ? {
                categoryId: PUSH_NOTIFICATION_CATEGORY_IDS.accountSignInNoticeV1,
                data: AccountNoticePushDataV1Schema.parse({
                    v: 1, topic: "account_notice", accountId, artifactId, source, serverId,
                    ...(phone.clientServerUrl ? { serverUrl: phone.clientServerUrl } : {}),
                }),
            } : {}),
        },
    })), logModule);
}
