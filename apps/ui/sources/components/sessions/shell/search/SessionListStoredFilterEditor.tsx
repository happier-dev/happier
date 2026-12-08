import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { Text } from '@/components/ui/text/Text';
import { t, usePreferredLanguage } from '@/text';
import type { SessionListFilterV1 } from '@happier-dev/protocol/sessions/listFilter/sessionListFilterV1';

import { buildSessionListFilterEditorLabels } from './SessionListFilterControl';
import { SessionListFilterEditor } from './SessionListFilterEditor';
import {
  removeUnavailableSessionListFilterSelections,
  type SessionListViewFilters,
} from './sessionListViewFilters';
import {
  fromStoredSessionListFilter,
  toStoredSessionListFilter,
} from './storedSessionListFilter';
import { useSessionListFilterEditorOptions } from './useSessionListFilterEditorOptions';

/**
 * The Sessions list's own filter bound to a stored selector on one Home, for a step that edits a filter the list
 * doesn't own (the composer's Matching, a Follow rule). It shows Sessions only; the step's foot says whom the filter
 * reaches now, and its action keeps the filter, never the rows it shows.
 */
export function SessionListStoredFilterEditor(
  props: Readonly<{
    serverId: string;
    filter: SessionListFilterV1;
    onFilterChange: (next: SessionListFilterV1) => void;
    /** Where Reset goes: the step's own starting filter. */
    onReset: () => void;
    /** One line: whom it reaches now, or why that isn't known. */
    summary: string;
    doneLabel: string;
    canDone: boolean;
    onDone: () => void;
  }>,
) {
  const { onFilterChange, serverId } = props;
  const mounted = React.useMemo(() => [serverId], [serverId]);
  const fixedHomes = React.useMemo(() => new Set(mounted), [mounted]);
  const filters = React.useMemo(
    () => fromStoredSessionListFilter(props.filter, mounted),
    [mounted, props.filter],
  );
  const options = useSessionListFilterEditorOptions(
    mounted,
    filters.homeServerIds,
  );
  const latest = React.useRef(filters);
  latest.current = filters;
  const save = React.useCallback(
    (next: SessionListViewFilters) =>
      onFilterChange(toStoredSessionListFilter(next)),
    [onFilterChange],
  );
  const language = usePreferredLanguage();
  const labels = React.useMemo(() => buildSessionListFilterEditorLabels(), [language]);

  return (
    <View testID="session-list-stored-filter" style={styles.root}>
    <SessionListFilterEditor
      testIDPrefix="session-list-stored"
      {...options}
      filters={filters}
      includeInactive={false}
      inactiveVisibilityAvailable={false}
      fixedShow="sessions"
      evaluator="daemonRule"
      fixedHomeServerIds={fixedHomes}
      labels={labels}
      updateFilters={save}
      removeAuthoritativelyDeletedSelections={(deleted) => {
        const next = removeUnavailableSessionListFilterSelections(
          latest.current,
          deleted,
        );
        if (next !== latest.current) save(next);
      }}
      setIncludeInactive={noop}
      setSource={(source) => save({ ...latest.current, source })}
      resetFilters={props.onReset}
    />
    <View style={styles.foot}>
      <Text variant="meta" style={styles.summary} testID="session-list-stored-filter-summary">{props.summary}</Text>
      <TextLinkButton label={t('common.reset')} onPress={props.onReset} tone="quiet" size="meta"
        testID="session-list-stored-filter-reset" />
      <RoundButton size="small" title={props.doneLabel} onPress={props.onDone} disabled={!props.canDone}
        testID="session-list-stored-filter-done" />
    </View>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  root: { gap: theme.space.s8, padding: theme.space.s8 },
  foot: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8 },
  summary: { flex: 1, color: theme.colors.text.secondary },
}));

function noop() {}
