import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { renderScreen } from '@/dev/testkit/render/renderScreen';
import * as approvalFieldValuesMod from '@/components/approvals/approvalFieldValues';
import { useActionApprovalReview } from '@/components/approvals/actionApprovalReview';

import { ACTION_ID_FAMILIES_V1, type ActionId } from '@happier-dev/protocol/actions/actionIds';

import { isInventoryPrivacyAction } from './actionSettingsPolicy';

describe('isInventoryPrivacyAction', () => {
  it('classifies every protocol inventory-family action as an inventory privacy action', () => {
    for (const actionId of ACTION_ID_FAMILIES_V1.inventory) {
      expect(isInventoryPrivacyAction(actionId as ActionId)).toBe(true);
    }
  });

  it('classifies the agent backend/model and review-engine inventory tools (FIND-018 leak)', () => {
    expect(isInventoryPrivacyAction('agents.backends.list')).toBe(true);
    expect(isInventoryPrivacyAction('agents.models.list')).toBe(true);
    expect(isInventoryPrivacyAction('review.engines.list')).toBe(true);
  });

  it('keeps the original path/machine/server inventory tools classified', () => {
    expect(isInventoryPrivacyAction('paths.list_recent')).toBe(true);
    expect(isInventoryPrivacyAction('machines.list')).toBe(true);
    expect(isInventoryPrivacyAction('servers.list')).toBe(true);
  });

  it('does not classify non-inventory actions as inventory privacy actions', () => {
    expect(isInventoryPrivacyAction('session.message.send')).toBe(false);
    expect(isInventoryPrivacyAction('session.open')).toBe(false);
  });
});

describe('W42-D UI Approvals & Actions cost contracts', () => {
  it('useActionApprovalReview memoizes review derivation across unrelated rerenders for the same request', async () => {
    const admissionSpy = vi.spyOn(approvalFieldValuesMod, 'resolveApprovalRequestApproveAdmission');
    const request: any = {
      v: 2,
      status: 'open',
      createdAtMs: 1700000000000,
      updatedAtMs: 1700000000000,
      createdBy: { surface: 'agent', sessionId: 'sess_1' },
      requestedSurface: 'agent',
      actionId: 'session.title.set',
      actionArgs: { sessionId: 'sess_1', title: 'Hello' },
      summary: 'Rename session',
      executionOriginV1: {
        v: 1,
        requestId: 'req_1',
        serverId: 'srv_1',
        accountId: 'acc_1',
        surface: 'agent',
        authority: 'account_automation',
        actionId: 'session.title.set',
        caller: { kind: 'host' },
      },
    };
    const observed: unknown[] = [];
    function Harness(props: { tick: number; req: any }) {
      const review = useActionApprovalReview(props.req);
      observed.push(review);
      return React.createElement('View', null, String(props.tick));
    }
    try {
      const screen = await renderScreen(React.createElement(Harness, { tick: 0, req: request }));
      for (let tick = 1; tick <= 8; tick += 1) {
        await screen.update(React.createElement(Harness, { tick, req: request }));
      }
      expect(admissionSpy).toHaveBeenCalledTimes(1);
      expect(observed.length).toBeGreaterThanOrEqual(9);
      for (const entry of observed) expect(entry).toBe(observed[0]);
    } finally {
      admissionSpy.mockRestore();
    }
  });

  it('importing actionSettingsPolicy and calling isInventoryPrivacyAction does not eagerly materialize voice ActionSpecs', async () => {
    vi.resetModules();
    const actionSpecsMod = await import('@happier-dev/protocol/actions/actionSpecs');
    const voiceListSpy = vi.spyOn(actionSpecsMod, 'listVoiceToolActionSpecs');
    try {
      const policy = await import('./actionSettingsPolicy');
      expect(policy.isInventoryPrivacyAction('machines.list')).toBe(true);
      expect(voiceListSpy).toHaveBeenCalledTimes(0);

      expect(policy.isInventoryPrivacyVoiceToolName('listMachines')).toBe(true);
      expect(policy.isInventoryPrivacyVoiceToolName('listMachines')).toBe(true);
      expect(voiceListSpy).toHaveBeenCalledTimes(1);
    } finally {
      voiceListSpy.mockRestore();
    }
  }, 60_000);
});
