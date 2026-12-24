import * as React from 'react';
import { parseBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';

import { resolveAgentCatalogTitle } from '@/agents/backendCatalog/agentCatalogProjection';
import { resolveBundledAgentIdFromContributionIdentity } from '@/agents/catalog/resolveBundledAgentIdFromContributionIdentity';
import { buildSessionFolderSelectionListOption } from '@/components/sessions/organization/sessionFolderSelectionOptions';
import { useSessionListRowsByServerId } from '@/sync/domains/state/storage';
import { projectSessionFolderPickerRows, projectSessionOrganizationSections } from '@/sync/domains/session/organization/sections';
import { readSessionSectionChoiceLabels } from '@/sync/domains/session/organization/useSessionSectionChoiceLabels';
import { useSessionListAgentTargetDemand } from '@/sync/domains/session/listing/useSessionListAgentTargetDemand';
import { t } from '@/text';

import { qualifySessionListFilterOptionLabel } from './sessionListFilterTagOptions';
import type { SessionListFilterAgentOption, SessionListFilterHomeOption, SessionListFilterSectionOption } from './sessionListFilterEditorModel';
import type { SessionOrganizationProjection } from '@/sync/domains/session/organization/types';
import type { SessionListRenderableSession } from '@/sync/domains/session/listing/sessionListRenderable';

// Select the primitive fact set at the existing row owner. Unrelated row changes
// then retain the selected array through its shallow selector, without rebuilding labels/options.
function selectAgentTargets(rowsByHome: Readonly<Record<string, Readonly<Record<string, SessionListRenderableSession>>>>): readonly string[] {
    const keys = new Set<string>();
    for (const rows of Object.values(rowsByHome)) for (const row of Object.values(rows)) {
        if (row.agentTargetKey) keys.add(row.agentTargetKey);
    }
    return [...keys].sort();
}

/** Selected tokens keep their word after the value picker releases its detailed row subscription. */
export function readSessionListFilterAgentLabel(key: string): string {
    try {
        const target = parseBackendTargetKeyV2(key);
        if (target.kind === 'backend') return resolveAgentCatalogTitle(target.backendId);
        return target.definitionId ?? resolveAgentCatalogTitle(
            resolveBundledAgentIdFromContributionIdentity(target.identity) ?? buildQualifiedPluginContributionKey(target.identity));
    } catch { return key; } // An unavailable retained selection remains visible, never reinterpreted.
}

export function buildSessionListFilterSectionOptions(homes: readonly SessionListFilterHomeOption[],
    organization: Readonly<Record<string, SessionOrganizationProjection>>, folderTree = false): SessionListFilterSectionOption[] {
    return homes.flatMap<SessionListFilterSectionOption>(home => {
        const projection = organization[home.serverId];
        if (!projection) return [];
        const sections = projectSessionOrganizationSections(home.serverId, projection);
        if (folderTree) return projectSessionFolderPickerRows(sections, home.serverId, {}, { includeAllProjects: true }).map(row => buildSessionFolderSelectionListOption({
            ...row.section.address,
            label: qualifySessionListFilterOptionLabel({ label: row.title,
                serverId: home.serverId, homeOptions: homes }),
        }, row.depth));
        const labels = readSessionSectionChoiceLabels(sections, home.serverId, t('common.unavailable'));
        return sections.map(section => ({ ...section.address,
            label: qualifySessionListFilterOptionLabel({ label: labels.get(section.address.sectionId) ?? t('common.unavailable'),
                serverId: home.serverId, homeOptions: homes }),
            disabled: section.display.status !== 'available',
        }));
    });
}

const EMPTY_ORGANIZATION_PROJECTIONS = Object.freeze({});

/** Agent choices demand current private target facts only while their value picker is open. */
export function useSessionListFilterLocalOptions(homes: readonly SessionListFilterHomeOption[], openedFieldId: string | null,
    prepareSectionOptions: boolean, folderTree = false,
    organization: Readonly<Record<string, SessionOrganizationProjection>> = EMPTY_ORGANIZATION_PROJECTIONS): Readonly<{
    agents: readonly SessionListFilterAgentOption[];
    /** No Agent choice has been read yet: the menu offers the property, and opening it reads them. */
    agentsLoading: boolean;
    sections: readonly SessionListFilterSectionOption[];
}> {
    const rowServerIds = React.useMemo(() => openedFieldId === 'agents' ? homes.map(home => home.serverId) : [], [homes, openedFieldId]);
    useSessionListAgentTargetDemand(rowServerIds, openedFieldId === 'agents');
    const agentKeys = useSessionListRowsByServerId(rowServerIds, selectAgentTargets);
    const sectionOrganization = openedFieldId === 'sections' || prepareSectionOptions ? organization : null;
    return React.useMemo(() => {
        const agents = agentKeys.map(key => ({ agentTargetKey: key, label: readSessionListFilterAgentLabel(key) }));
        const sections = sectionOrganization ? buildSessionListFilterSectionOptions(homes, sectionOrganization, folderTree) : [];
        return { agents: agents.sort((left, right) => left.label.localeCompare(right.label)),
            agentsLoading: homes.length > 0 && agentKeys.length === 0, sections };
    }, [agentKeys, homes, sectionOrganization, folderTree]);
}
