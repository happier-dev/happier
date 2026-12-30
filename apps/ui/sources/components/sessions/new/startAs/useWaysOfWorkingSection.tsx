import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierPressable } from '@happier-dev/plugin-ui/presentation';

import { listWaysOfWorking, type WayOfWorking } from '@/components/sessions/new/starters/composerStarters';
import { publishPresentationNotice } from '@/components/sessions/presentation/presentationNotices';
import { CrewSetupNeeds } from '@/components/settings/crews/CrewSetupNeeds';
import { preparePortableCrewDraft } from '@/components/settings/crews/preparePortableCrewDraft';
import { useBundledCrewStarters } from '@/components/settings/crews/useCrewBrowse';
import { useOpenCrewDraft } from '@/components/settings/crews/useOpenCrewDraft';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { SidePaneInspectorSections } from '@/components/ui/lists/SidePaneInspectorSections';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { t, usePreferredLanguage } from '@/text';

import type { StartAsSection, WayOfWorkingRow } from './startAsPickerTypes';

/** The same work with several agents: the built-in Crew, opened as an unsaved draft. The request waits in the message. */
function WayCrew(props: Readonly<{ starterId: string; scope: ServerAccountScope; onOpen: () => void }>) {
    const styles = stylesheet;
    const starter = useBundledCrewStarters().find((entry) => entry.id.endsWith(`/${props.starterId}`));
    const openDraft = useOpenCrewDraft();
    const [opening, setOpening] = React.useState(false);
    const open = useEventCallback(async () => {
        if (!starter || opening) return;
        setOpening(true);
        try {
            const draft = await preparePortableCrewDraft(starter.copy, props.scope);
            props.onOpen();
            openDraft(draft, props.scope);
        } catch {
            publishPresentationNotice({ key: 'way-of-working-crew', message: t('homeComposer.ways.crewFailed'), severity: 'error' });
        } finally {
            setOpening(false);
        }
    });
    if (!starter) return null;
    return (
        <View style={styles.crew}>
            <Text style={styles.strong}>{starter.title}</Text>
            {starter.description ? <Text style={styles.body}>{starter.description}</Text> : null}
            <HappierPressable testID="start-as-way.crew" accessibilityRole="link" disabled={opening} onPress={() => { void open(); }} style={styles.link}>
                <Text style={styles.linkText}>{t('homeComposer.ways.openCrew')}</Text>
            </HappierPressable>
        </View>
    );
}

/**
 * Ways of working in Start as: ready first requests that show the request, what comes back and what they work with.
 * Using one only fills in the message, so the section exists only where there is one.
 */
export function useWaysOfWorkingSection(input: Readonly<{
    scope: ServerAccountScope | null;
    withCrews: boolean;
    onUseRequest?: (request: string) => void;
    onRequestClose: () => void;
}>): (StartAsSection & Readonly<{ use: (id: string) => void }>) | null {
    const { theme } = useUnistyles();
    const styles = stylesheet;
    const language = usePreferredLanguage();
    const ways = React.useMemo(listWaysOfWorking, [language]);
    const offered = input.onUseRequest !== undefined;
    const use = useEventCallback((id: string) => {
        const way = ways.find((entry) => entry.id === id);
        if (way) input.onUseRequest?.(way.request);
    });
    const { scope, withCrews } = input;
    const openCrew = useEventCallback((id: string) => {
        use(id);
        input.onRequestClose();
    });
    return React.useMemo(() => {
        if (!offered) return null;
        const toRow = (way: WayOfWorking): WayOfWorkingRow => ({
            kind: 'way',
            id: way.id,
            title: way.title,
            summary: way.summary,
            searchText: way.request,
            useLabel: t('homeComposer.ways.use'),
            mark: <Icon name={way.icon} size={ICON_SIZE.sm} color={theme.colors.text.secondary} />,
            details: {
                sections: [
                    { id: 'request', title: t('homeComposer.ways.request'),
                        content: <View style={styles.request}><Text testID="start-as-way.request" style={styles.requestText}>{way.request}</Text></View> },
                    { id: 'result', title: t('homeComposer.ways.result'), content: <Text style={styles.body}>{way.result}</Text> },
                    ...(way.needs ? [{ id: 'needs', title: t('homeComposer.ways.needs'), content: <SidePaneInspectorSections insets="contained">
                        <CrewSetupNeeds needs={way.needs} scope={scope} connect testID="start-as-way.needs" />
                    </SidePaneInspectorSections> }] : []),
                    ...(way.crewStarterId && withCrews && scope ? [{ id: 'crew', title: t('homeComposer.ways.crew'),
                        content: <WayCrew starterId={way.crewStarterId} scope={scope} onOpen={() => openCrew(way.id)} /> }] : []),
                ],
            },
        });
        return { id: 'ways', title: t('homeComposer.ways.title'), description: t('homeComposer.ways.description'),
            source: { status: 'ready' as const, rows: ways.map(toRow) }, use };
    }, [offered, openCrew, scope, styles, theme.colors.text.secondary, use, ways, withCrews]);
}

const stylesheet = StyleSheet.create((theme) => ({
    request: {
        backgroundColor: theme.colors.surface.inset,
        borderRadius: theme.borderRadius.md,
        paddingHorizontal: theme.space.s12,
        paddingVertical: theme.space.s10,
        marginTop: theme.space.s2,
    },
    requestText: {
        ...Typography.variant('body'),
        color: theme.colors.text.primary,
    },
    body: {
        ...Typography.variant('body'),
        color: theme.colors.text.secondary,
    },
    strong: {
        ...Typography.variant('body', 'medium'),
        color: theme.colors.text.primary,
    },
    crew: { gap: theme.space.s2 },
    link: { alignSelf: 'flex-start', paddingVertical: theme.space.s4 },
    linkText: {
        ...Typography.variant('body', 'medium'),
        color: theme.colors.text.primary,
        textDecorationLine: 'underline',
    },
}));
