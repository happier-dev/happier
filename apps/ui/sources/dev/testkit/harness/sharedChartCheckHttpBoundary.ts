import type { AutomationTriggerReferenceV1 } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { SharedChartCheckConsentMutationV1Schema, SharedChartCheckConsentSuccessV1Schema, sharedChartCheckConsentPathV1,
    type SharedChartCheckConsentMutationV1, type SharedChartCheckConsentRefusalV1Schema, type SharedChartCheckRecipientV1 } from '@happier-dev/protocol/automations/sharedChartCheckConsentV1';
import type { z } from 'zod';

type Refusal = z.infer<typeof SharedChartCheckConsentRefusalV1Schema>['error'];

/** The Home's list of who a check on a shared chart tells, beneath the App's real readers. The Home itself decides who may answer. */
export function createSharedChartCheckHttpBoundary(input: Readonly<{ checkRef: AutomationTriggerReferenceV1; callerAccountId: string; owns: boolean; recipients?: readonly SharedChartCheckRecipientV1[] }>) {
    const { callerAccountId, owns } = input;
    let recipients = [...input.recipients ?? []];
    let refusal: Refusal | null = null;
    const mutations: SharedChartCheckConsentMutationV1[] = [];
    const path = sharedChartCheckConsentPathV1(input.checkRef);
    const respond = () => {
        if (refusal) return { status: refusal === 'notice_not_delivered' ? 409 : 404, body: { ok: false, error: refusal } };
        const mine = recipients.find(entry => entry.accountId === callerAccountId);
        return { status: 200, body: SharedChartCheckConsentSuccessV1Schema.parse({ ok: true, consent: owns ? { kind: 'owner', recipients }
            : { kind: 'viewer', myConsent: mine ? { state: mine.state, requestId: mine.requestId } : null } }) };
    };
    return {
        mutations,
        refuse(next: Refusal | null) { refusal = next; },
        /** What somebody else did meanwhile. */
        set(next: readonly SharedChartCheckRecipientV1[]) { recipients = [...next]; },
        answers: {
            [`GET ${path}`]: { select: async () => respond() },
            [`POST ${path}`]: { select: async (body: unknown) => {
                const mutation = SharedChartCheckConsentMutationV1Schema.parse(body);
                mutations.push(mutation);
                if (!refusal) recipients = mutation.kind === 'ask' ? [...recipients, { accountId: callerAccountId, state: 'asked', requestId: 'question-1' }]
                    : recipients.flatMap(entry => {
                        const meant = mutation.kind === 'answer' ? entry.requestId === mutation.requestId : entry.accountId === (mutation.kind === 'remove' ? mutation.accountId : callerAccountId);
                        return !meant ? [entry] : mutation.kind === 'answer' && mutation.decision === 'accept' ? [{ ...entry, state: 'accepted' as const }] : [];
                    });
                return respond();
            } },
        },
    };
}
