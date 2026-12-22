import assert from 'node:assert/strict';

/** Drive the present-user side of a spoken Action using the mounted App. */
export async function replayVoiceApproval({ page, homeOrigin, approvalKind, startTurn, review, readReceipt, receiptBeforeReview = false }) {
    // A created receipt can identify a private Ask without exposing its kind at Home.
    const earlyReceipt = receiptBeforeReview ? readReceipt() : undefined;
    const created = page.waitForResponse(async response => {
        const url = new URL(response.url());
        if (!response.ok() || url.origin !== homeOrigin || url.pathname !== '/v1/artifacts') return false;
        const request = response.request();
        if (request.method() !== 'POST') return false;
        const body = request.postDataJSON();
        if (!earlyReceipt && body?.kind !== approvalKind) return false;
        const result = await response.json();
        if (result?.created !== true || typeof result.id !== 'string' || result.id !== body?.id) return false;
        return !earlyReceipt || (await earlyReceipt).artifactId === result.id;
    });
    const [response, , receiptAtCreation] = await Promise.all([created, startTurn(), earlyReceipt]);
    const { id } = await response.json();
    await review(id);
    const receipt = receiptAtCreation ?? await readReceipt();
    assert.equal(receipt.artifactId, id, 'the spoken Action must acknowledge the Ask reviewed in this turn');
    return receipt;
}
