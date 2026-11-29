import { z } from "zod";

import { parsePlanReturnUrl } from "@/app/plans/planReturnUrl";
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
