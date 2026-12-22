import assert from 'node:assert/strict';

/** Drive the present-user side of a spoken Action using the mounted App. */
export async function replayVoiceApproval({ page, homeOrigin, approvalKind, startTurn, review, readReceipt }) {
    const created = page.waitForResponse(async response => {
        const url = new URL(response.url());
        if (!response.ok() || url.origin !== homeOrigin || url.pathname !== '/v1/artifacts') return false;
        const request = response.request();
        if (request.method() !== 'POST') return false;
        const body = request.postDataJSON();
        if (body?.kind !== approvalKind) return false;
        const result = await response.json();
        return result?.created === true && typeof result.id === 'string' && result.id === body.id;
    });
    const [response] = await Promise.all([created, startTurn()]);
    const { id } = await response.json();
    // The initiating Voice Action waits for this decision before returning its receipt.
    await review(id);
    const receipt = await readReceipt();
    assert.equal(receipt.artifactId, id, 'the spoken Action must acknowledge the Ask reviewed in this turn');
    return receipt;
}
