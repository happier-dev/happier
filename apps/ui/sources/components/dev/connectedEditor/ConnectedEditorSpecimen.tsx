import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { FilePageHeader, showFilePageConnectedEditorReview } from '@/components/workspaces/files/file/FilePageHeader';
import { ConnectedEditorNewsLine } from '@/components/workspaces/files/file/connectedEditor/ConnectedEditorNewsLine';
import { ConnectedEditorStageView } from '@/components/workspaces/files/file/connectedEditor/ConnectedEditorStageView';
import { ConnectedEditorTwoVersions } from '@/components/workspaces/files/file/connectedEditor/ConnectedEditorTwoVersions';
import type { ConnectedEditorNews, ConnectedEditorStage } from '@/components/workspaces/files/file/connectedEditor/connectedEditorView';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';

const EDITOR = { title: 'Little Kiln Office', destination: 'https://office.littlekiln.example' } as const;
const FILE = 'Riverbank prices 2026.xlsx';

const OPEN = { kind: 'open', launch: { editorUrl: 'https://office.littlekiln.example/edit', form: { access_token: 'specimen', access_token_ttl: '0', ui_defaults: 'TextSidebar=false' } } } as const satisfies ConnectedEditorStage;
const STAGES: Readonly<Record<string, ConnectedEditorStage>> = {
    opening: { kind: 'opening' },
    open: OPEN,
    away: OPEN,
    awayDownload: OPEN,
    closing: { kind: 'closing' },
};
const NEWS: Readonly<Record<string, ConnectedEditorNews>> = {
    elsewhere: { kind: 'elsewhere' },
    saved: { kind: 'saved' },
    unconfirmed: { kind: 'unconfirmed' },
    unreachable: { kind: 'notOpened', why: 'unreachable' },
    cannotLoad: { kind: 'notOpened', why: 'cannotLoad' },
    format: { kind: 'notOpened', why: 'format' },
    connection: { kind: 'notOpened', why: 'connection' },
    noKey: { kind: 'notOpened', why: 'noKey' },
    noAnswer: { kind: 'notOpened', why: 'noAnswer' },
    signedOut: { kind: 'notOpened', why: 'signedOut' },
    twice: { kind: 'notOpened', why: 'twice' },
    notEditor: { kind: 'notOpened', why: 'notEditor' },
    otherAddress: { kind: 'notOpened', why: 'otherAddress' },
    stoppedNone: { kind: 'stopped', lastSave: 'none' },
    stoppedSaved: { kind: 'stopped', lastSave: 'saved' },
    refusedAgain: { kind: 'choiceFailed', reason: 'choiceIncomplete', refusal: 'EROFS' },
    copyRefused: { kind: 'choiceFailed', reason: 'copyNotWritten', refusal: 'EROFS' },
};
export const CONNECTED_EDITOR_SPECIMEN_STATES = [...Object.keys(STAGES), ...Object.keys(NEWS), 'review', 'unchanged', 'changed', 'refused', 'stoppedRefused'] as const;

const noop = () => {};
const settle = async () => {};

/** Dev-only `/dev/connected-editor?state=…`: a document while the person's own editor has it, and how it comes back. */
export function ConnectedEditorSpecimen(props: Readonly<{ state: string }>) {
    const [openedAt] = React.useState(() => Date.now());
    React.useEffect(() => {
        if (props.state !== 'review') return;
        // The workbook stands in for the opened file; the picture is drawn from its bytes.
        void fetch('/dev-connected-editor.xlsx').then(response => response.arrayBuffer()).then(bytes => showFilePageConnectedEditorReview({
            id: 'studio', editor: EDITOR.title, server: EDITOR.destination, onOpen: noop,
            file: { name: FILE, format: 'xlsx', bytes: new Uint8Array(bytes) },
        }));
    }, [props.state]);
    const stage = STAGES[props.state];
    if (stage) {
        return <ConnectedEditorStageView fileName={FILE} editor={EDITOR} stage={stage} awayComputer={props.state.startsWith('away') ? 'Studio Mac' : undefined}
            canDownload={props.state === 'awayDownload'} onClose={noop} onLeave={noop} onFrameEvent={noop} />;
    }
    const news = NEWS[props.state];
    const two = ['changed', 'refused', 'stoppedRefused', 'refusedAgain', 'copyRefused'].includes(props.state);
    return (
        <View style={styles.page}>
            <FilePageHeader
                fileName={FILE} filePath={`shop/suppliers/${FILE}`} summaryFacts={['24 KB']} modes={[]}
                savedInEditorAt={props.state === 'saved' ? openedAt : null}
                notice={news ? <ConnectedEditorNewsLine news={news} onTryAgain={noop} onDownload={noop} /> : null}
                displayMode="file" onDisplayMode={noop} find={null} edit={null} menuActions={[]} diffMode="pending" onDiffMode={noop}
                hasPendingDelta={false} hasIncludedDelta={false} scmWriteEnabled={false} includeExcludeEnabled={false}
                virtualSelectionEnabled={false} isSelectedForCommit={false} lineSelectionEnabled={false} selectedLineCount={0}
                isApplyingStage={false} inFlightScmOperation={null} onStageFile={noop} onUnstageFile={noop}
                onApplySelectedLines={noop} onClearSelection={noop} fileEditorEnabled
            />
            {two ? (
                <ConnectedEditorTwoVersions changed={props.state === 'changed'} stopped={props.state === 'stoppedRefused'}
                    yours={<Prices raku="€18" />} newest={<Prices raku="€16" porcelain="€21" />} onApplyAgain={props.state === 'changed' ? undefined : settle} onSaveCopy={settle} onUseNewest={settle} />
            ) : <Prices raku={props.state === 'saved' ? '€18' : '€16'} />}
        </View>
    );
}

/** Stands in for the ordinary viewer's page. */
function Prices(props: Readonly<{ raku: string; porcelain?: string }>) {
    const rows = [['Clay', 'One bag', 'Bags'], ['White stoneware', '€14', '5'], ['Speckled stoneware', '€17', '3'],
        ['Porcelain', props.porcelain ?? '€19', '2'], ['Raku', props.raku, '1'], ['Red earthenware', '€11', '3'], ['Clear glaze, 1 litre', '€20', '1']] as const;
    return (
        <View style={styles.sheet}>
            {rows.map(([name, price, bags], index) => (
                <View key={name} style={styles.row}>
                    <Text style={[styles.cell, index === 0 && styles.strong]}>{name}</Text>
                    <Text style={[styles.number, index === 0 && styles.strong]}>{price}</Text>
                    <Text style={[styles.number, index === 0 && styles.strong]}>{bags}</Text>
                </View>
            ))}
        </View>
    );
}

const styles = StyleSheet.create((theme) => ({
    page: { flex: 1, minHeight: 0, backgroundColor: theme.colors.surface.base },
    sheet: { flex: 1, minHeight: 0, overflow: 'hidden' },
    row: { flexDirection: 'row', minHeight: 32, alignItems: 'center', paddingHorizontal: theme.space.s16, borderBottomWidth: 1, borderBottomColor: theme.colors.border.subtle },
    cell: { ...Typography.variant('body'), color: theme.colors.text.primary, flex: 1 },
    number: { ...Typography.variant('body'), color: theme.colors.text.primary, width: 72, textAlign: 'right', fontVariant: ['tabular-nums'] },
    strong: { ...Typography.default('semiBold') },
}));
