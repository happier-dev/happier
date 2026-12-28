import * as React from 'react';
import { ScrollView } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { parseActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { normalizeActionExecutorThrownError } from '@happier-dev/protocol/actions/executor/resultProjection';
import type { BotTemplateSetupSelectionsV1 } from '@happier-dev/protocol/bots/templates/botTemplateActionsV1';
import type { SetupNeedsV1 } from '@happier-dev/protocol/sessions/creation/setupNeedsV1';

import { BotTemplateConnectionsSetup, EMPTY_BOT_TEMPLATE_SETUP, getBotTemplateSetupReadiness } from '@/components/sessions/bots/templates/BotTemplateSetup';
import { BotTemplateSoftwareSetup } from '@/components/sessions/bots/templates/BotTemplateSoftwareSetup';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { AttentionBanner } from '@/components/ui/lists/AttentionBanner';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { Modal, type CustomModalInjectedProps } from '@/modal';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import { useModalCardChrome } from '@/modal/components/card/useModalCardChrome';
import type { CustomModalChromeCardConfig } from '@/modal/types';
import { useMachinePresenceSummary } from '@/sync/domains/machines/reachability/useMachinePresenceSummary';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { presentActionExecutionFailure } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';

import { useCrewRecipientSetup } from './useCrewRecipientSetup';

type SheetProps = Readonly<{
    crewId: string;
    scope: ServerAccountScope;
    machineId: string | null;
    /** The one need being set up, in its own kind. */
    needs: SetupNeedsV1;
    onInstalling: (operationId: string) => void;
}>;

export function showCrewNeedSetupSheet(props: SheetProps) {
    Modal.show({ component: CrewNeedSetupSheet, props, chrome: sheetChrome(props.needs) });
}

function sheetChrome(needs: SetupNeedsV1, footer?: React.ReactNode): CustomModalChromeCardConfig {
    return { kind: 'card', title: (needs.software[0] ?? needs.mcpServers[0])?.name ?? '', phonePresentation: 'sheet',
        ...(footer ? { footer } : {}) };
}

/** One missing tool of a saved Crew, with the same rows a Bot template uses to set it up. */
export function CrewNeedSetupSheet({ crewId, scope, machineId, needs, onInstalling, onClose, setChrome }: SheetProps & CustomModalInjectedProps) {
    const [mcp] = needs.mcpServers;
    const [software] = needs.software;
    const { reachability } = useMachinePresenceSummary(scope.serverId, machineId);
    const machineOnline = reachability === 'unknown' ? null : reachability === 'reachable';
    const setup = useCrewRecipientSetup({ crewId, needs, scope, machineId, machineOnline });
    const [value, setValue] = React.useState<BotTemplateSetupSelectionsV1>(() => ({ ...EMPTY_BOT_TEMPLATE_SETUP,
        software: software ? [{ key: software.key, selection: { action: 'install', inputs: {} } }] : [],
        mcpServers: mcp ? [{ key: mcp.key, selection: { action: 'bind', inputs: {} } }] : [] }));
    const [softwareValid, setSoftwareValid] = React.useState(true);
    const [pending, setPending] = React.useState(false);
    const [failure, setFailure] = React.useState<string | null>(null);
    // A server this sheet added but could not note on the Crew: trying again keeps it instead of adding a second one.
    const addedServerId = React.useRef<string | null>(null);
    const changeSoftware = React.useCallback((next: BotTemplateSetupSelectionsV1['software']) =>
        setValue(current => ({ ...current, software: next })), []);

    const apply = useEventCallback(async () => {
        setPending(true);
        setFailure(null);
        try {
            const selection = value.mcpServers[0]?.selection;
            const settled = mcp
                ? await setup.setMcpNeed(mcp.key, addedServerId.current ? { kind: 'existing', serverId: addedServerId.current }
                    : { kind: 'import', definition: mcp.definition, inputs: selection?.action === 'bind' ? selection.inputs : {} })
                : await setup.applySoftware(value.software);
            if (!settled.saved) {
                if (settled.effect && 'serverId' in settled.effect) addedServerId.current = settled.effect.serverId;
                throw settled.bindingError;
            }
            if (software && settled.effect && 'operationId' in settled.effect) onInstalling(settled.effect.operationId);
            onClose();
        } catch (error) {
            setFailure(presentActionExecutionFailure(
                parseActionExecuteFailure(error) ?? { ok: false, ...normalizeActionExecutorThrownError(error) }).reason);
            setPending(false);
        }
    });
    const ready = setup.execution.ready && softwareValid && getBotTemplateSetupReadiness(needs, value).ready;
    const skips = value.software[0]?.selection.action === 'skip';
    const footer = React.useMemo(() => <ModalCardFooterActions cancel={{ onPress: onClose, testID: 'crew.need.cancel' }}>
        <RoundButton testID="crew.need.apply" title={t(skips ? 'common.save' : 'machineAgents.setUp')} disabled={!ready || pending}
            loading={pending} onPress={() => { void apply(); }} />
    </ModalCardFooterActions>, [apply, onClose, pending, ready, skips]);
    useModalCardChrome(setChrome, React.useMemo(() => sheetChrome(needs, footer), [footer, needs]));

    return <ScrollView contentContainerStyle={styles.sheet} keyboardShouldPersistTaps="handled" testID="crew.need">
        {software ? <BotTemplateSoftwareSetup needs={needs.software} value={value.software} onChange={changeSoftware}
            execution={setup.execution} machineId={machineId} machineOnline={machineOnline} serverId={scope.serverId}
            onValidityChange={setSoftwareValid} /> : null}
        <BotTemplateConnectionsSetup needs={needs} value={value} onChange={setValue} scope={scope} />
        {failure ? <AttentionBanner testID="crew.need.failure" title={failure} tone="danger" placement="inline" announce="alert" /> : null}
    </ScrollView>;
}

const styles = StyleSheet.create(theme => ({
    sheet: { gap: theme.space.s8, paddingBottom: theme.space.s12 },
}));
