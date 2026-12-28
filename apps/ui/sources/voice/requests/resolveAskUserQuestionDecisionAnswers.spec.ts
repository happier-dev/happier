import { describe, expect, it } from 'vitest';

import type { PendingPermissionRequest } from '@/utils/sessions/sessionUtils';

import { resolveAskUserQuestionDecisionAnswers } from './resolveAskUserQuestionDecisionAnswers';

function makeRequest(
  tool: string,
  labels = ['Yes, deploy', 'No, cancel'],
): PendingPermissionRequest {
  return {
    id: 'req_1',
    tool,
    kind: 'user_action',
    createdAt: 0,
    arguments: {
      questions: [
        {
          question: 'Proceed with deploy?',
          options: labels.map((label) => ({ label })),
        },
      ],
    },
  };
}

describe('resolveAskUserQuestionDecisionAnswers tool-name matching', () => {
  it('matches the canonical PascalCase AskUserQuestion tool name', () => {
    const answers = resolveAskUserQuestionDecisionAnswers(makeRequest('AskUserQuestion'), 'allow');
    expect(answers).toEqual([{ question: 'Proceed with deploy?', values: ['Yes, deploy'] }]);
  });

  it('matches case-insensitively', () => {
    const answers = resolveAskUserQuestionDecisionAnswers(makeRequest('askuserquestion'), 'deny');
    expect(answers).toEqual([{ question: 'Proceed with deploy?', values: ['No, cancel'] }]);
  });

  it('leaves decisions for unrelated tools to the caller', () => {
    expect(resolveAskUserQuestionDecisionAnswers(makeRequest('write'), 'allow')).toBeUndefined();
  });

  it('uses the canonical question summary for choice aliases', () => {
    const request: PendingPermissionRequest = {
      ...makeRequest('AskUserQuestion'),
      arguments: {
      questions: [{
        id: 'continue',
        question: 'Continue?',
        choices: [
          { id: 'yes', label: 'Yes, proceed' },
          { id: 'no', label: 'No, stop' },
        ],
      }],
      },
    };

    expect(resolveAskUserQuestionDecisionAnswers(request, 'deny')).toEqual([
      { question: 'Continue?', values: ['No, stop'] },
    ]);
  });

  it.each([
    [['Do not create a summary', 'Yes, create a summary'], 'allow', 'Yes, create a summary'],
    [['Yes, create a summary', 'Do not create a summary'], 'allow', 'Yes, create a summary'],
    [['No, skip the summary', 'Yes, create a summary', 'Decide later'], 'deny', 'No, skip the summary'],
    [['Yes, create a summary', 'Decide later', 'No, skip the summary'], 'deny', 'No, skip the summary'],
    [['Non, attendre', 'Oui, créer le résumé', 'Demander plus tard'], 'allow', 'Oui, créer le résumé'],
    [['Oui, créer le résumé', 'Non, attendre'], 'deny', 'Non, attendre'],
    [['Nein. Später', 'Ja: Zusammenfassung erstellen'], 'allow', 'Ja: Zusammenfassung erstellen'],
    [['Ja', 'Nein, abbrechen'], 'deny', 'Nein, abbrechen'],
    [['いいえ。作成しない', 'はい、要約を作成する'], 'allow', 'はい、要約を作成する'],
    [['はい', 'いいえ：作成しない'], 'deny', 'いいえ：作成しない'],
    [['No', 'Sí, crear el resum'], 'allow', 'Sí, crear el resum'],
    [['Si, crea il riepilogo', 'No'], 'allow', 'Si, crea il riepilogo'],
    [['No', 'Sì, crea il riepilogo'], 'allow', 'Sì, crea il riepilogo'],
    [['Não', 'Sim, criar o resumo'], 'allow', 'Sim, criar o resumo'],
    [['Sim', 'Nao, esperar'], 'deny', 'Nao, esperar'],
    [['Sim', 'Não, esperar'], 'deny', 'Não, esperar'],
    [['Nie', 'Tak, utwórz podsumowanie'], 'allow', 'Tak, utwórz podsumowanie'],
    [['Да', 'Нет, подождать'], 'deny', 'Нет, подождать'],
    [['否', '是．创建摘要'], 'allow', '是．创建摘要'],
    [['好', '不，等一下'], 'deny', '不，等一下'],
    [['Deny', 'Approve'], 'allow', 'Approve'],
    [['Approve', 'Deny'], 'deny', 'Deny'],
    [['Reject', 'Allow'], 'allow', 'Allow'],
    [['Accept', 'Reject'], 'deny', 'Reject'],
    [['Decline', 'OK'], 'allow', 'OK'],
    [['Continue', 'Decline'], 'deny', 'Decline'],
    [['Cancel', 'Continue'], 'allow', 'Continue'],
    [['Proceed', 'Cancel'], 'deny', 'Cancel'],
    [['Cancel', 'Proceed'], 'allow', 'Proceed'],
    [['Approve, then publish', 'Review the draft'], 'allow', null],
    [['Deny. Wait for a review', 'Review the draft'], 'deny', null],
    [['Approve', 'Yes, proceed'], 'allow', null],
    [['Yes (Recommended)', 'No'], 'allow', 'Yes (Recommended)'],
    [['Yes - deploy now', 'No'], 'allow', 'Yes - deploy now'],
    [['Approve (Recommended)', 'Deny'], 'allow', 'Approve (Recommended)'],
    [['Ja (empfohlen)', 'Nein'], 'allow', 'Ja (empfohlen)'],
    [['是的', '不是'], 'allow', '是的'],
    [['允许', '拒绝'], 'allow', '允许'],
    [['允许', '拒绝'], 'deny', '拒绝'],
    [['Cancel', 'Yes', 'No'], 'deny', 'No'],
    [['Cancel [recommended]', 'Yes'], 'deny', 'Cancel [recommended]'],
    [['Allow once', 'No'], 'allow', 'Allow once'],
    [['Yes, always allow', 'Allow once', 'No'], 'allow', null],
    [['Create a summary', 'Continue without a summary'], 'allow', null],
    [['Continue without a summary', 'Create a summary'], 'deny', null],
    [['No changes needed', 'Review the draft'], 'deny', null],
    [['Non-blocking', 'Blocking'], 'deny', null],
    [['No-op change', 'Full rewrite'], 'deny', null],
    [['Yes, create a short summary', 'No, skip', 'Yes, create a full summary'], 'allow', null],
    [['No, skip for now', 'Yes, create a summary', 'No, skip permanently'], 'deny', null],
  ] as const)('uses only a unique explicit choice from %j for %s', (labels, decision, expected) => {
    expect(resolveAskUserQuestionDecisionAnswers(makeRequest('AskUserQuestion', [...labels]), decision))
      .toEqual(expected === null ? null : [{ question: 'Proceed with deploy?', values: [expected] }]);
  });
});
