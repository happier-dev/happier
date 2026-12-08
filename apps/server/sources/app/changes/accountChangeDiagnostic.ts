import {
    ACCOUNT_IDENTITIES_ACCOUNT_CHANGE_ENTITY_ID_V1,
    ChangeKindSchema,
    HOME_GOVERNANCE_ACCOUNT_CHANGE_ENTITY_ID_V1,
    TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1,
    TEAM_CREDENTIAL_MATERIAL_ACCOUNT_CHANGE_ENTITY_ID_V1,
    readHomeGovernanceChangeHintV1,
    type ChangeKind,
    type HomeGovernanceChangeFacetV1,
} from '@happier-dev/protocol/changes';
import { SESSION_ROW_ONLY_HINT_KEYS } from '@happier-dev/protocol/sessions/board/changeHint';

const accountProjections: ReadonlySet<string> = new Set([
    'self', ACCOUNT_IDENTITIES_ACCOUNT_CHANGE_ENTITY_ID_V1, HOME_GOVERNANCE_ACCOUNT_CHANGE_ENTITY_ID_V1,
    TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1, TEAM_CREDENTIAL_MATERIAL_ACCOUNT_CHANGE_ENTITY_ID_V1,
]);
const visibleHintKeys: ReadonlySet<string> = new Set([
    ...SESSION_ROW_ONLY_HINT_KEYS,
    'archivedAt', 'lifecycle', 'linkedProviders', 'connectedServices', 'sessionOrganization', 'sessionRecords', 'settingsVersion',
]);

type DiagnosticRow = {
    kind: ChangeKind | 'unknown';
    accountProjection?: string;
    homeGovernanceFacet?: HomeGovernanceChangeFacetV1;
    count: number;
    hintKeys: Set<string>;
    otherHintKeys: boolean;
};

/** Log bounded, protocol-owned metadata without entity IDs or user-provided hint keys and values. */
export function summarizeAccountChangeRowsForLog(
    rows: Iterable<Readonly<{ kind: string; entityId: string; hint?: unknown }>> = [],
) {
    const groups = new Map<string, DiagnosticRow>();
    for (const row of rows) {
        const parsedKind = ChangeKindSchema.safeParse(row.kind);
        const kind = parsedKind.success ? parsedKind.data : 'unknown';
        const accountProjection = kind === 'account'
            ? (accountProjections.has(row.entityId) ? row.entityId : 'other')
            : undefined;
        const homeGovernanceFacet = accountProjection === HOME_GOVERNANCE_ACCOUNT_CHANGE_ENTITY_ID_V1
            ? readHomeGovernanceChangeHintV1(row.hint)?.facet
            : undefined;
        const key = [kind, accountProjection, homeGovernanceFacet].join(':');
        let group = groups.get(key);
        if (!group) {
            group = {
                kind, ...(accountProjection ? { accountProjection } : {}),
                ...(homeGovernanceFacet ? { homeGovernanceFacet } : {}),
                count: 0, hintKeys: new Set(), otherHintKeys: false,
            };
            groups.set(key, group);
        }
        group.count += 1;
        if (homeGovernanceFacet) continue;
        if (row.hint && typeof row.hint === 'object' && !Array.isArray(row.hint)) {
            for (const hintKey of Object.keys(row.hint)) {
                if (visibleHintKeys.has(hintKey)) group.hintKeys.add(hintKey);
                else group.otherHintKeys = true;
            }
        }
    }
    return [...groups.values()].map(({ hintKeys, ...group }) => ({ ...group, hintKeys: [...hintKeys].sort() }));
}
