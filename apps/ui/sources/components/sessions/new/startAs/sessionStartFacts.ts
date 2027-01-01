import type { SessionStartProvenanceV1 } from '@happier-dev/protocol/sessions/creation/sessionStartProvenanceV1';

import type { AgentInputChosenForStart } from '@/components/sessions/agentInput/definitions/agentInputChipInk';
import { t } from '@/text';

import type { SessionStartAccount } from './sessionStartAccount';
import type { StartAsFact } from './startAsPickerTypes';

/** A choice made for this start, not a default or a source with a name. */
function isChosenForThisStart(source: SessionStartProvenanceV1['target'] | undefined): boolean {
    return source === 'composer' || source === 'request' || source === 'explicit';
}

/** What stands in ink in the composer of a start, by the same rule as the details of Start as. */
export function readChosenForThisStart(
    startAsChosen: boolean,
    provenance: SessionStartProvenanceV1 | null,
): AgentInputChosenForStart {
    return {
        startAs: startAsChosen,
        agent: isChosenForThisStart(provenance?.target),
        permission: isChosenForThisStart(provenance?.permission),
        machine: isChosenForThisStart(provenance?.placement),
    };
}

/** Where a start value comes from, in words. Null when nobody decided it or nothing recorded it. */
function describeSessionStartSource(source: SessionStartProvenanceV1['target'] | undefined, presetName: string | null): string | null {
    if (isChosenForThisStart(source)) return t('newSession.startAs.source.yours');
    switch (source) {
        case 'member':
            return t('newSession.startAs.source.yourUsual');
        case 'account':
            return t('newSession.startAs.source.yourDefault');
        case 'preset':
            return presetName ? t('newSession.startAs.source.named', { name: presetName }) : t('newSession.startAs.source.preset');
        case 'project':
        case 'personal-project':
            return t('newSession.startAs.source.project');
        case 'team':
            return t('newSession.startAs.source.team');
        case 'group':
            return t('newSession.startAs.source.group');
        case 'machine':
            return t('newSession.startAs.source.machine');
        case 'home':
            return t('newSession.startAs.source.home');
        case 'policy':
            return t('newSession.startAs.source.policy');
        case 'role':
            return t('newSession.startAs.source.role');
        case 'row':
        case 'crew-row':
            return t('newSession.startAs.source.crew');
        case 'parent':
            return t('newSession.startAs.source.parent');
        case 'step':
        case 'workflow':
            return t('newSession.startAs.source.workflow');
        case 'automation':
            return t('newSession.startAs.source.automation');
        case 'bot':
            return t('newSession.startAs.source.bot');
        default:
            return null;
    }
}

/**
 * The lines of a start, the same before it (Start as details) and after it (Session info): each value it applies and
 * where that came from. A start without recorded sources keeps its values and says nothing more.
 */
export function buildSessionStartFacts(
    values: Readonly<Partial<Record<'agent' | 'model' | 'permission' | 'machine', string | null>> & {
        folder?: Pick<StartAsFact, 'value' | 'full'> & Readonly<{
            /** What the start found in that folder, on a line of its own under the source. */
            found?: string | null;
        }> | null;
        /** How much the Agent asks; the Agent's own permission mode is then a line of its own. */
        involvement?: Readonly<{ value: string; source?: SessionStartProvenanceV1['target'] }> | null;
        /** What a person's saved answers let go ahead under Ask me. */
        goesAhead?: string | null;
    }>,
    provenance: SessionStartProvenanceV1 | null | undefined,
    presetName: string | null,
    account?: SessionStartAccount | null,
    serverId?: string | null,
): StartAsFact[] {
    const fact = (id: string, label: string, value: string | null | undefined, source: SessionStartProvenanceV1['target'] | undefined): StartAsFact[] =>
        value ? [{ id, label, value, source: describeSessionStartSource(source, presetName) ?? undefined,
            ...(isChosenForThisStart(source) ? { chosenHere: true } : {}) }] : [];
    return [
        ...fact('agent', t('newSession.startAs.agent'), values.agent, provenance?.target),
        ...fact('model', t('newSession.startAs.model'), values.model, provenance?.model),
        ...(account ? fact('account', t(account.paidBy ? 'session.collaboration.discussion.controls.startPaidBy' : 'connectedServices.authChip.popoverTitle'),
            account.value, account.withModel ? provenance?.model : account.source)
            .map((line) => ({ ...line, ...(account.usageRef ? { usageOf: { account: account.usageRef, serverId, modelId: account.modelId ?? null } } : {}) })) : []),
        ...(values.involvement
            ? [...fact('permission', t('newSession.startAs.permission'), values.involvement.value, values.involvement.source),
                ...fact('permissionMode', t('agentInput.permissionMode.title'), values.permission, provenance?.permission)]
            : fact('permission', t('newSession.startAs.permission'), values.permission, provenance?.permission)),
        ...(values.goesAhead ? [{ id: 'goesAhead', label: t('leveledSettings.involvement.goesAhead'), value: values.goesAhead,
            source: t('leveledSettings.involvement.actionSettings') }] : []),
        ...fact('machine', t('newSession.startAs.machine'), values.machine, provenance?.placement),
        ...fact('folder', t('newSession.wizardSection.folder'), values.folder?.value, provenance?.directory)
            .map((line) => ({ ...line, full: values.folder?.full,
                source: [line.source, values.folder?.found].filter(Boolean).join('\n') || undefined })),
    ];
}
