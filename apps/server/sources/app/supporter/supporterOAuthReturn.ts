import { z } from "zod";

import { isCloudPlanReturnOrigin, parsePlanReturnUrl } from "@/app/plans/planReturnUrl";
import { supporterProofSchema } from "./supporterPerks";

export { DEFAULT_PLAN_RETURN_URL } from "@/app/plans/planReturnUrl";

export const supporterOAuthStartSchema = supporterProofSchema.extend({
    returnUrl: z.string().transform((value, context) => {
        const url = parsePlanReturnUrl(value);
        if (url) return url.href;
        context.addIssue({ code: "custom", message: "Invalid plan return URL" });
        return z.NEVER;
    }).optional(),
});

type GitHubPlanReturn = { url: URL; redirect: boolean };

/** A detached web claim can complete in the browser without returning to its origin. */
export function parseGitHubPlanReturn(value: string, detached: boolean): GitHubPlanReturn | null {
    if (!/^(?:https?|happier(?:-dev|-preview)?):\/\//i.test(value)) return null;
    const url = URL.parse(value);
    if (!url || !url.hostname || url.username || url.password) return null;
    if (url.protocol === "http:" || url.protocol === "https:") {
        if (isCloudPlanReturnOrigin(url)) return { url, redirect: true };
        if (detached) return { url, redirect: false };
        return parsePlanReturnUrl(value) ? { url, redirect: true } : null;
    }
    return url.port ? null : { url, redirect: true };
}
