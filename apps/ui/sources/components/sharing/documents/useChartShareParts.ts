import * as React from 'react';
import { useRouter } from 'expo-router';
import { DATABASE_PLUGIN_ID_V1, databaseReadOnlyOmittedSchemasNotice } from '@happier-dev/database-protocol';
import { ANALYTICS_VIEW_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { PLUGIN_ACTION_CURRENT_INTENT_REJECTED_CODE } from '@happier-dev/protocol/plugins/actions/invocation';
import type { PrincipalRefV1 } from '@happier-dev/protocol/teams/principal';

import { useAppShellPluginUiProjection } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { publishPresentationNotice } from '@/components/sessions/presentation/presentationNotices';
import { usePluginLocalizedTextResolver } from '@/sync/domains/plugins/ui/i18n';
import { buildPluginPageRoutePath } from '@/components/plugins/pages/pluginPageRoute';
import type { ServerAccountScope, ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { resolvePortableServerIdentityForRoutingId } from '@/sync/domains/server/resolvePortableServerIdentityForRoutingId';
import { t } from '@/text';
import { listTeamCredentialResources } from '@/sync/ops/teams/teamCredentialOperations';
import { readShareGroupGuests, useScopedSharingRead } from '../sharePrincipalNames';
import { sharePrincipalKey } from '../sharePrincipalPresentation';
import type { ShareGrantRowModel } from '../shareSheetTypes';
import { readChartShareParts, resolveChartShareNeeds, shareMissingChartParts, type ChartShareFailures, type ChartSharePartName,
    type ChartShareNeeds, type ChartShareReading } from './chartShareParts';
import type { DocumentShareKind } from './documentShareAdapter';
import { presentDocumentShareActionFailure, type DocumentShareIssue, type useDocumentShareController } from './useDocumentShareController';

const PARTS = ['query', 'database'] as const;

/** What the chart's share window says about the chart's query and database, and what it offers to do. */
export type ChartShareOffer = Readonly<{
    /** What the people who see the chart still need, with the one button that gives it where the presser may. */
    line?: Readonly<{
        label: string;
        details: readonly string[];
        issues: readonly DocumentShareIssue[];
        action?: Readonly<{ label: string; sharing: boolean; run(): void }>;
    }>;
    /** What somebody who lost the chart here can still read, with the page that takes it back. */
    stays: readonly Readonly<{ part: ChartSharePartName; label: string; openLabel: string; open(): void }>[];
    /** Set when the parts couldn't be read at all. */
    retryCheck?: () => void;
}>;

type Viewer = Readonly<{ key: string; ref: PrincipalRefV1; name: string }>;

const sentence = (viewers: readonly Viewer[], refs: readonly PrincipalRefV1[]) => {
    const keys = new Set(refs.map(sharePrincipalKey));
    return viewers.filter(viewer => keys.has(viewer.key)).map(viewer => viewer.name).join(', ');
};

async function openPart(part: ChartSharePartName, reading: ChartShareReading, serverId: string, open: (path: string) => void): Promise<void> {
    const navigation = await import('@happier-dev/plugins-database-workbench/navigation');
    const ui: Parameters<typeof navigation.openWorkbenchCatalogue>[0] = {
        openSurface: async (page, _input, options) => {
            const destination = typeof page === 'string' ? { pluginId: DATABASE_PLUGIN_ID_V1, localId: page } : page;
            open(buildPluginPageRoutePath({ kind: 'app', pluginId: destination.pluginId, localId: destination.localId,
                ...(options?.subPath ? { subPath: options.subPath } : {}) }));
        },
    };
    const { database, savedQuery } = reading;
    const home = resolvePortableServerIdentityForRoutingId(serverId);
    if (!database?.computer || !home) { await navigation.openWorkbenchCatalogue(ui); return; }
    const target = { target: { kind: 'connection' as const, ownerAccountId: database.ownerAccountId, connectionId: database.connectionId },
        placement: { accountId: database.ownerAccountId, serverId: home, ...database.computer } };
    if (part === 'query') await navigation.openWorkbenchPage(ui, target, { mode: 'console' }, undefined, savedQuery);
    else await navigation.openWorkbenchPage(ui, target);
}

/**
 * A database chart opens for somebody else only with its query and read access to its database. This says what
 * the chart's people still miss and shares it on one press; `chartShareParts` decides both, and the Home stays
 * the authority on every share.
 */
export function useChartShareParts(input: Readonly<{
    scope: ServerAccountScope;
    artifactId: string;
    kind: DocumentShareKind;
    controller: Pick<ReturnType<typeof useDocumentShareController>, 'model' | 'loading' | 'issue'>;
    onRequestClose?: () => void;
}>): ChartShareOffer | null {
    const { scope, artifactId, controller, onRequestClose } = input;
    const router = useRouter();
    const settled = input.kind === ANALYTICS_VIEW_ARTIFACT_KIND_V1 && !controller.loading && !controller.issue && controller.model.editable;
    const projection = useAppShellPluginUiProjection(value => value.pluginUiProjection, settled);
    const localize = usePluginLocalizedTextResolver({ projection, enabled: settled });
    const rows: readonly ShareGrantRowModel[] = controller.model.grants;
    // Who had the chart while this window was open, so a share taken back here still names what stays.
    const [seen, setSeen] = React.useState<Readonly<{ artifactId: string; viewers: readonly Viewer[] }>>({ artifactId, viewers: [] });
    const known = seen.artifactId === artifactId ? seen.viewers : [];
    // A row's name can arrive after the row, so the latest one counts.
    const changed = settled ? rows.filter(row => known.find(viewer => viewer.key === row.principal.key)?.name !== row.principal.displayName) : [];
    const all = changed.length === 0 ? known : [
        ...known.filter(viewer => !changed.some(row => row.principal.key === viewer.key)),
        ...changed.map(row => ({ key: row.principal.key, ref: row.principal.ref, name: row.principal.displayName })),
    ];
    if (changed.length > 0) setSeen({ artifactId, viewers: all });
    const present = new Set(rows.map(row => row.principal.key));
    const viewers = all.filter(viewer => present.has(viewer.key)).map(viewer => viewer.ref);
    const removed = all.filter(viewer => !present.has(viewer.key)).map(viewer => viewer.ref);

    const groups = all.filter(viewer => viewer.ref.kind === 'group');
    const guests = useScopedSharingRead(groups.length ? JSON.stringify([artifactId, ...groups.map(group => group.key)]) : null,
        scope.serverId, (bound, signal) => readShareGroupGuests(groups.map(group => group.ref), bound, signal));
    const account = React.useRef<ServerAccountScopeLifetime | null>(null);
    const reading = useScopedSharingRead(all.length > 0 ? artifactId : null, scope.serverId, async (_scope, signal, _isCurrent, lifetime) => {
        account.current = lifetime;
        if (lifetime.scope.accountId !== scope.accountId) return { parts: null };
        return { parts: await readChartShareParts(artifactId, { accountLifetime: lifetime, signal }) };
    });
    // A check that runs again keeps what the last one found on screen.
    const [held, setHeld] = React.useState<Readonly<{ artifactId: string; parts: ChartShareReading | null }> | null>(null);
    if (reading.value && held?.parts !== reading.value.parts) setHeld({ artifactId, parts: reading.value.parts });
    const parts = reading.value ? reading.value.parts : held?.artifactId === artifactId ? held.parts : null;
    const candidate = parts ? resolveChartShareNeeds(parts, viewers, removed, guests.value ?? undefined) : null;
    const teamIds = candidate?.database.shareable.length && parts?.database
        ? [...new Set([...parts.database.grants, ...candidate.database.shareable].flatMap(ref => ref.kind === 'account' ? [] : [ref.teamId]))].sort()
        : [];
    const databaseOffer = useScopedSharingRead(teamIds.length ? JSON.stringify([artifactId, ...teamIds]) : null,
        scope.serverId, async (bound, signal) => {
            const outcomes = await Promise.all(teamIds.map(teamId => listTeamCredentialResources({
                scope: bound, address: { serverId: bound.serverId, teamId }, limit: 1, signal,
            })));
            return !outcomes.some(outcome => outcome.kind === 'succeeded' && !outcome.value.viewer.offerOwnCredential);
        });

    const [run, setRun] = React.useState<Readonly<{ artifactId: string; busy: boolean; issues: Readonly<Partial<Record<ChartSharePartName, DocumentShareIssue>>> }>>(
        { artifactId, busy: false, issues: {} });
    const abort = React.useRef<AbortController | null>(null);
    React.useEffect(() => () => { abort.current?.abort(); abort.current = null; }, [artifactId, scope.accountId, scope.serverId]);
    const share = async (shown: ChartShareReading, shownNeeds: ChartShareNeeds, first: ChartSharePartName) => {
        const accountLifetime = account.current;
        if (abort.current || !accountLifetime?.isCurrent()) return;
        const controller = new AbortController();
        abort.current = controller;
        setRun({ artifactId, busy: true, issues: {} });
        const failures: ChartShareFailures = await shareMissingChartParts(artifactId, shown, viewers, shownNeeds, { accountLifetime, signal: controller.signal }, omittedSchemas => {
            const notice = databaseReadOnlyOmittedSchemasNotice(omittedSchemas);
            if (!notice || controller.signal.aborted || !accountLifetime.isCurrent()) return;
            publishPresentationNotice({ key: notice.key, message: localize(DATABASE_PLUGIN_ID_V1, notice), severity: 'warning' });
        })
            // The check before the first share failed, so that share didn't happen.
            .catch((error: unknown) => ({ [first]: error }));
        if (controller.signal.aborted) return;
        abort.current = null;
        const issues: Partial<Record<ChartSharePartName, DocumentShareIssue>> = {};
        for (const part of PARTS) {
            const failure = failures[part];
            if (failure === undefined) continue;
            const issue = presentDocumentShareActionFailure(failure);
            if (part === 'database' && issue.code === 'forbidden'
                && issue.actionFailure?.failureCause?.phase === 'database.share_login_save') {
                issues[part] = { ...issue, message: t('teams.credentials.create.notAllowed'), retryable: false };
                continue;
            }
            // Closing the database's own confirmation is an answer, not a fault.
            if (issue.code !== 'approval_canceled' && issue.code !== PLUGIN_ACTION_CURRENT_INTENT_REJECTED_CODE) issues[part] = issue;
        }
        setRun({ artifactId, busy: false, issues });
        reading.retry();
        guests.retry();
    };

    if (!settled) return null;
    if (!parts || !candidate) return reading.failure ? { stays: [], retryCheck: reading.retry } : null;
    if (teamIds.length && databaseOffer.resolving) return null;
    const needs = databaseOffer.value === false
        ? { ...candidate, database: { ...candidate.database, shareable: [] } }
        : candidate;
    const { query, database } = needs;
    const needsQuery = query.missing.length > 0;
    const needsDatabase = database.missing.length > 0;
    const belongsTo = (part: 'query' | 'database') => {
        const name = parts[part]?.ownerName;
        return part === 'query' ? name ? t('shareSheet.documents.chartParts.queryBelongsTo', { name }) : t('shareSheet.documents.chartParts.queryBelongsToOther')
            : name ? t('shareSheet.documents.chartParts.databaseBelongsTo', { name }) : t('shareSheet.documents.chartParts.databaseBelongsToOther');
    };
    const names = (refs: readonly PrincipalRefV1[]) => sentence(all, refs);
    // An own part follows its noun with its name, so the press shares nothing the person didn't read here.
    const called = (part: ChartSharePartName) => {
        const name = parts[part]?.name;
        return name ? t('shareSheet.documents.chartParts.named', { name }) : '';
    };
    const details: string[] = [];
    if (database.obstacle === 'file' && needsQuery) details.push(t('shareSheet.documents.chartParts.fileAndQuery', { query: called('query') }));
    // Whom it is about is said only where some already have it.
    const partly = (missing: readonly PrincipalRefV1[]) => missing.length > 0 && missing.length < viewers.length;
    if (needsQuery && needsDatabase && names(query.missing) !== names(database.missing)) {
        if (partly(query.missing)) details.push(t('shareSheet.documents.chartParts.queryMissingFor', { names: names(query.missing) }));
        if (partly(database.missing)) details.push(t('shareSheet.documents.chartParts.databaseMissingFor', { names: names(database.missing) }));
    } else if ((needsQuery || database.obstacle !== 'teamsOnly') && partly(needsQuery ? query.missing : database.missing)) {
        details.push(t('shareSheet.documents.chartParts.missingFor', { names: names(needsQuery ? query.missing : database.missing) }));
    }
    if (query.obstacle === 'owner') details.push(belongsTo('query'));
    if (database.obstacle === 'owner') details.push(belongsTo('database'));
    if (database.obstacle === 'teamsOnly') {
        details.push(t('shareSheet.documents.chartParts.teamsOnly', { names: names(database.missing.filter(ref => ref.kind === 'account')) }));
    }
    if (database.obstacle === 'ownPage') details.push(t('shareSheet.documents.chartParts.ownPage'));
    if (databaseOffer.value === false) details.push(t('teams.credentials.create.notAllowed'));
    const affectedGroups = new Set([...query.shareable, ...database.shareable].map(sharePrincipalKey));
    for (const group of groups) {
        if (!affectedGroups.has(group.key)) continue;
        const hasGuests = guests.value?.get(group.key);
        if (hasGuests !== false) details.push(t(hasGuests
            ? 'shareSheet.documents.chartParts.groupGuests' : 'shareSheet.documents.chartParts.groupGuestsUnknown', { name: group.name }));
    }
    const issues = PARTS.flatMap(part => {
        const issue = run.artifactId === artifactId && needs[part].missing.length > 0 ? run.issues[part] : undefined;
        return issue ? [{ ...issue, message: `${t(part === 'query' ? 'shareSheet.documents.chartParts.queryFailed' : 'shareSheet.documents.chartParts.databaseFailed')} ${issue.message}` }] : [];
    });
    const gives = { query: query.shareable.length > 0, database: database.shareable.length > 0 };
    const sharing = (run.artifactId === artifactId && run.busy) || (reading.resolving && held !== null);
    return {
        ...(needsQuery || needsDatabase ? { line: {
            label: database.obstacle === 'file' ? t('shareSheet.documents.chartParts.file', { database: called('database') })
                : needsQuery && needsDatabase ? t('shareSheet.documents.chartParts.needsBoth', { query: called('query'), database: called('database') })
                    : needsQuery ? t('shareSheet.documents.chartParts.needsQuery', { query: called('query') })
                        : t('shareSheet.documents.chartParts.needsDatabase', { database: called('database') }),
            details, issues,
            ...(gives.query || gives.database ? { action: {
                label: t(gives.query && gives.database ? 'shareSheet.documents.chartParts.shareBoth' : gives.query ? 'shareSheet.documents.chartParts.shareQuery' : 'shareSheet.documents.chartParts.shareDatabase'),
                sharing, run: () => { void share(parts, needs, gives.query ? 'query' : 'database'); },
            } } : {}),
        } } : {}),
        stays: PARTS.flatMap(part => needs[part].stays.length === 0 ? [] : [{
            part, label: t(part === 'query' ? 'shareSheet.documents.chartParts.queryStays' : 'shareSheet.documents.chartParts.databaseStays', { names: names(needs[part].stays) }),
            openLabel: t(part === 'query' ? 'shareSheet.documents.chartParts.openQuery' : 'shareSheet.documents.chartParts.openDatabase'),
            open: () => { void openPart(part, parts, scope.serverId, path => { onRequestClose?.(); router.push(path as Parameters<typeof router.push>[0]); }); },
        }]),
    };
}
