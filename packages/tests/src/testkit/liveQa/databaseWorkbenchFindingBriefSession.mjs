import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SESSION_SPAWN_NEW_ACTION_ID_V1, SESSION_TRANSCRIPT_GET_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { buildConfiguredAcpAgentSelectionV1 } from '@happier-dev/protocol/agents/executionTargetV1';
import { readHappierStructuredInputV1FromMeta } from '@happier-dev/protocol/runtime/input/structuredInputV1';
import { renderSessionInputContextPromptV1 } from '@happier-dev/protocol/sessions/messages/sessionInputPromptContextV1';
import { SESSION_INPUT_FORGE_EVIDENCE_ATTACHMENT_IDENTITY_V1 } from '@happier-dev/protocol/sessions/messages/sessionInputForgeEvidenceAttachmentV1';
import { readSessionInputForgeEvidenceAttachmentV1 } from '@happier-dev/protocol/sessions/messages/sessionInputForgeEvidenceV1';

import { encodeWorkbenchPageSubPath } from '../../../../plugins/database-workbench/src/ui/surface/subPath.ts';
import { repoRootDir } from '../paths.ts';
import { resolveAcpSdkTestRuntime } from '../providers/acpSdkTestRuntime.ts';
import { waitFor } from '../timing.ts';
import { configureDatabaseWorkbenchReceiptAgent } from './databaseWorkbenchReceiptAgent.mjs';
import { restoreDatabaseWorkbenchBrowserAccount } from './databaseWorkbench.restoreBrowserAccount.mjs';

export const CAPTURE_BUILD_MCP_PROMPT = 'DBW exact Capture Build via MCP: ';

const backendId = 'dbw-contributed-capture-receipt';

async function configureReceiptAgent(resources, mcpActionId) {
    const repo = repoRootDir();
    const { sdkEntry } = resolveAcpSdkTestRuntime(repo);
    const nodeArgs = mcpActionId ? [
        '--conditions=happier-source', '--import', join(repo, 'packages/cli-common/registerSourceRuntime.mjs'),
    ] : [];
    await configureDatabaseWorkbenchReceiptAgent(resources, { id: backendId, title: 'DBW Capture receipt fixture', args: [
            ...nodeArgs, fileURLToPath(new URL('./databaseWorkbenchFindingReceipt.fixture.mjs', import.meta.url)), sdkEntry,
            ...(mcpActionId ? [join(repo, 'apps/cli/src/mcp/runtime/sessionMcpLocalClient.ts'), mcpActionId, CAPTURE_BUILD_MCP_PROMPT] : []),
    ] });
}

function evidenceFor(meta) {
    const identity = SESSION_INPUT_FORGE_EVIDENCE_ATTACHMENT_IDENTITY_V1;
    const attachments = readHappierStructuredInputV1FromMeta(meta)?.composerAttachments ?? [];
    return attachments.filter(attachment => attachment.attachment.pluginId === identity.pluginId
        && attachment.attachment.localId === identity.localId).map(attachment => readSessionInputForgeEvidenceAttachmentV1(attachment.value));
}

function normalizeEvidence(evidence) {
    return evidence && JSON.parse(JSON.stringify({
        ...evidence, items: evidence.items.map(item => ({ ...item, text: JSON.parse(item.text) })),
    }));
}

/** Start a real Session on the disposable Machine, answered by the receipt Agent instead of a signed-in vendor. */
export async function openReceiptSession(resources, { root, invoke, title, mcpActionId }) {
    const { homeId, signed } = resources;
    await configureReceiptAgent(resources, mcpActionId);
    const session = await invoke(SESSION_SPAWN_NEW_ACTION_ID_V1, {
        executionTarget: { serverId: homeId, machineId: signed.machineId },
        directory: { kind: 'path', path: root }, agentTarget: buildConfiguredAcpAgentSelectionV1(backendId).agentTarget,
        connectedServices: { v: 2, bindingsByServiceId: {} }, terminal: { mode: 'plain' },
        ...(title ? { title } : {}),
        ...(mcpActionId ? { capabilitySelection: { mcp: { v: 1, happierToolsEnabled: true, managedServersEnabled: false } } } : {}),
    }, { change: true });
    assert.equal(session.type, 'success');
    const { sessionId } = session;
    return {
        sessionId,
        async stop() {
            try {
                await resources.cli('receipt-session-stop', ['session', 'stop', sessionId, '--server-id', signed.serverId]);
            } catch {
                console.error('Cleanup incomplete for the disposable receipt Session');
                process.exitCode = 1;
            }
        },
    };
}

export async function replayFindingBriefSession(resources, {
    root, databaseTarget, expected, edit, selectFinding, invoke, report, mcp,
}) {
    const expectedEvidence = normalizeEvidence(expected.evidence);
    const expectedDraft = expected.text + edit;
    const attachmentLabel = expectedEvidence.items[0].source.label;
    const { sessionId, stop } = await openReceiptSession(resources, { root, invoke, mcpActionId: mcp?.actionId });
    const rows = async () => {
        const result = await invoke(SESSION_TRANSCRIPT_GET_ACTION_ID_V1, { sessionId, roles: ['user'], limit: 20,
            includeStructuredPayload: true, includeRaw: true, includeMeta: true, maxCharsPerMessage: null, maxRawPayloadChars: null });
        assert(Array.isArray(result.items), 'The signed semantic transcript must be available');
        return result.items;
    };
    try {
        const before = await rows();
        const beforeIds = new Set(before.map(row => row.id));
        const sentRows = async () => (await rows()).filter(row => !beforeIds.has(row.id));
        await resources.browserStep(async (page, open) => {
            await restoreDatabaseWorkbenchBrowserAccount({ fixture: resources, page, open });
            const workbench = '/plugins/happier.database/database-workbench/'
                + encodeWorkbenchPageSubPath(databaseTarget, { mode: 'insights' });
            assert((await open(workbench))?.ok());
            await page.getByTestId('database.insights.header').waitFor();
            await selectFinding(page);
            const send = page.getByRole('button', { name: 'Send brief', exact: true }).filter({ visible: true });
            await send.click();
            await page.getByTestId(`transcript-send-to-session-option-${sessionId}`).click();

            const composer = page.getByTestId('session-composer-input').filter({ visible: true });
            const checkAttachment = async () => {
                const rail = page.getByTestId('agent-input-attachment-rail-viewport').filter({ visible: true });
                const direct = rail.getByText(attachmentLabel, { exact: true });
                const summaryChip = page.getByTestId('agent-input-attachments-summary').filter({ visible: true });
                await direct.or(summaryChip).first().waitFor();
                if (await direct.isVisible()) return;
                await summaryChip.click();
                await page.getByTestId('agent-input-attachments-summary-popover').getByText(attachmentLabel, { exact: true }).waitFor();
                await summaryChip.click();
            };
            await composer.waitFor();
            await checkAttachment();
            assert.equal(await composer.innerText(), expected.text);
            await composer.focus();
            await composer.evaluate(element => {
                const range = element.ownerDocument.createRange();
                range.selectNodeContents(element);
                range.collapse(false);
                const selection = element.ownerDocument.getSelection();
                if (!selection) throw new Error('The active composer has no selection');
                selection.removeAllRanges();
                selection.addRange(range);
            });
            await page.keyboard.insertText(edit);
            await checkAttachment();
            assert.equal(await composer.innerText(), expectedDraft);
            assert.deepEqual(await rows(), before, 'Editing the draft published a message');
            await page.getByTestId('session-composer-send').filter({ visible: true }).click();
            await composer.and(page.locator('[data-empty="true"]')).waitFor();
            let accepted;
            await waitFor(async () => (accepted = await sentRows()).length > 0,
                { context: 'the selected Session receives the edited Finding' });
            assert.equal(accepted.length, 1);
            assert.equal(accepted[0].text, expectedDraft);
            const evidence = evidenceFor(accepted[0].raw?.meta);
            assert.deepEqual(evidence.map(normalizeEvidence), [expectedEvidence]);
            const providerDigest = createHash('sha256').update(renderSessionInputContextPromptV1({
                forgeEvidence: evidence[0], transformedUserText: '',
            })).digest('hex');
            const receipt = page.getByText(`DBW Capture brief received. Structured evidence digest: ${providerDigest}.`,
                { exact: true }).filter({ visible: true }).last();
            await receipt.waitFor();

            const sessionPath = `/session/${encodeURIComponent(sessionId)}`;
            assert((await open(sessionPath))?.ok());
            await page.waitForLoadState('domcontentloaded');
            assert.equal(new URL(page.url()).pathname, sessionPath);
            await composer.waitFor();
            await receipt.waitFor();
            const reopened = await sentRows();
            assert.deepEqual(reopened.map(row => row.id), accepted.map(row => row.id));
            assert.equal(reopened[0].text, expectedDraft);
            assert.deepEqual(evidenceFor(reopened[0].raw?.meta), evidence);
            report('finding-brief-session', { oneEditedBrief: true, sourceEvidence: true, providerEvidence: true, hardReopen: true });
        }, { restoreAccount: true });
        await mcp?.verify(sessionId);
    } finally {
        await stop();
    }
}
