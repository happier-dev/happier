import { describe, expect, it } from 'vitest';
import { API_TOKEN_FULL_GRANT_V1 } from '../auth/apiTokenGrantSchemaV1.js';
import { buildUiActionDispatchRequestV1, UiActionDispatchRequestV1Schema } from './clientDispatchV1.js';
import { computeActionInputApprovalDigestV1 } from './decisionAuthority.js';
import { createHostReviewedChildPortV1 } from './executor/deploymentRoleChild.js';

const input = { draftArtifactId: '7e23f798-230a-42f3-931f-e38b20736333', expectedRevision: { headerVersion: 1, bodyVersion: 1 },
  version: '1.0.0', changelog: '', share: { recipients: [], signedInLink: true as const } };
const child = { action: 'artifact.public_link.create' as const, role: 'signed_in_link',
  input: { artifactId: 'released', audience: 'signed_in', preserveExisting: true } };
const facts = { parentActionId: 'template.release' as const,
  parentInputDigest: computeActionInputApprovalDigestV1('template.release', input),
  plan: { children: [child] }, policies: [{ action: child.action, role: child.role, surface: 'agent' as const }],
  reviewAdmitted: true as const };

describe('admitted client reviewed-child continuation', () => {
  it('does not promote caller context into sending-host admission', () => {
    const request = buildUiActionDispatchRequestV1({ actionId: 'template.release', input,
      context: { surface: 'agent', authority: 'account_automation', admittedHostReviewedChildren: facts } });
    expect(request.context.admittedHostReviewedChildren).toBeUndefined();
  });

  it('carries the closed parent admission through JSON and keeps the issuer bound to the selected child', async () => {
    const request = buildUiActionDispatchRequestV1({ actionId: 'template.release', input,
      context: { surface: 'agent', authority: 'account_automation' }, admittedHostReviewedChildren: facts });
    const received = UiActionDispatchRequestV1Schema.parse(JSON.parse(JSON.stringify(request)));
    expect(received.context.admittedHostReviewedChildren).toEqual(facts);
    const admitted = received.context.admittedHostReviewedChildren;
    if (!admitted) throw new Error('Missing admitted child facts');
    // The real issuer stays in process. This callback is the final host effect boundary.
    const effects: unknown[] = [];
    const port = createHostReviewedChildPortV1({ actionId: received.actionId, input: received.input,
      context: received.context, plan: admitted.plan, policies: admitted.policies,
      ...(admitted.reviewAdmitted ? { reviewAdmitted: true } : {}),
      execute: async effect => { effects.push(effect); return { ok: true, result: {} }; } });
    expect(await port.invoke({ ...child, input: { ...child.input, artifactId: 'substituted' } }))
      .toMatchObject({ ok: false, errorCode: 'credential_scope_denied' });
    expect(await port.invoke({ ...child, action: 'artifact.public_link.revoke' }))
      .toMatchObject({ ok: false, errorCode: 'credential_scope_denied' });
    expect(effects).toEqual([]);
    expect(await port.invoke(child)).toMatchObject({ ok: true });
    expect(effects).toEqual([child.input]);
  });

  it.each(['parent', 'operand', 'policy'] as const)('refuses a substituted %s before receiver execution', substitution => {
    const context = { surface: 'agent', authority: 'account_automation', admittedHostReviewedChildren: {
      ...facts,
      ...(substitution === 'parent' ? { parentActionId: 'template.preview' } : {}),
      ...(substitution === 'policy' ? { policies: [{ ...facts.policies[0], action: 'artifact.public_link.revoke' }] } : {}),
    } };
    expect(UiActionDispatchRequestV1Schema.safeParse({ v: 1, actionId: 'template.release',
      input: substitution === 'operand' ? { ...input, version: '2.0.0' } : input, context }).success).toBe(false);
  });
});

describe('file editor approval dispatch context', () => {
  it('preserves the daemon Ask only for file editor mutations', () => {
    const editor = buildUiActionDispatchRequestV1({
      actionId: 'file.editor.save', input: { tabId: 'file:src/a.ts' },
      context: { surface: 'agent', authority: 'account_automation', approvalRequired: true },
    });
    expect(editor.context.approvalRequired).toBe(true);
    expect(UiActionDispatchRequestV1Schema.safeParse({
      ...editor, actionId: 'clipboard.write', input: { text: 'ordinary' }, context: { ...editor.context },
    }).success).toBe(false);
    const ordinary = buildUiActionDispatchRequestV1({
      actionId: 'clipboard.write', input: { text: 'ordinary' },
      context: { surface: 'agent', authority: 'account_automation', approvalRequired: true },
    });
    expect(ordinary.context).not.toHaveProperty('approvalRequired');
  });
});

describe('client Action token credentials', () => {
  it.each([
    { kind: 'root token', credentialId: 'root', parentTokenId: null },
    { kind: 'Embed child', credentialId: 'child', parentTokenId: 'embed-parent' },
  ])('delivers the $kind credential to the App', ({ credentialId, parentTokenId }) => {
    const credential = { accountId: 'account', principalId: 'account', credentialId, parentTokenId, grant: API_TOKEN_FULL_GRANT_V1 };
    const request = buildUiActionDispatchRequestV1({
      actionId: 'clipboard.write',
      input: { text: 'copy selection' },
      context: { surface: 'api', authority: 'account_automation', externalActionCredential: credential },
    });
    const received = UiActionDispatchRequestV1Schema.parse(JSON.parse(JSON.stringify(request)));
    expect(received.context.externalActionCredential).toEqual(credential);
  });
});
