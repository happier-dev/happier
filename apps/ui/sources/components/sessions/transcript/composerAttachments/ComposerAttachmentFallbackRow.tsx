import * as React from 'react';
import { Pressable, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { resolvePluginUiIconName } from '@/components/plugins/surfaces/iconToken/resolvePluginUiIconToken';
import { StatusPill, type StatusPillVariant } from '@/components/ui/status/StatusPill';
import { Text } from '@/components/ui/text/Text';
import { ReplyQuote } from '@/components/ui/text/ReplyQuote';
import { useOptionalSessionTranscriptSource } from '../source/SessionTranscriptSourceContext';
import { buildScopedSessionRouteHref } from '@/hooks/session/sessionRouteServerScope';

import type { TranscriptComposerAttachment } from './messageComposerAttachments';

export type ComposerAttachmentFallbackRowProps = Readonly<{
    messageId: string;
    attachments: readonly TranscriptComposerAttachment[];
}>;

function resolveStatusPillVariant(tone: TranscriptComposerAttachment['tone']): StatusPillVariant {
    if (tone === 'success') return 'success';
    if (tone === 'warning') return 'warning';
    if (tone === 'danger') return 'danger';
    if (tone === 'info') return 'info';
    return 'neutral';
}

function accessibleAttachmentLabel(attachment: TranscriptComposerAttachment): string {
    return [attachment.typeLabel || null, attachment.label, attachment.description]
        .filter((part): part is string => part !== null)
        .join(' — ');
}

/**
 * The transcript row owns the immutable label and can include a display from
 * the Session's admitted renderer catalog.
 */
export const ComposerAttachmentFallbackRow = React.memo((props: ComposerAttachmentFallbackRowProps) => {
    const styles = stylesheet;
    const { theme } = useUnistyles();
    const transcript = useOptionalSessionTranscriptSource();

    if (!props.attachments.some(attachment => !attachment.inline || attachment.display?.content != null)) return null;

    return (
        <View style={styles.row}>
            {props.attachments.map((attachment) => {
                if (attachment.inline && attachment.display?.content == null) return null;
                const testID = `transcript-composer-attachment:${props.messageId}:${attachment.instanceId}`;
                const source = attachment.source;
                if (source) {
                    // An attachment about a transcript message reads as the one source quote (lab T2-A):
                    // its kind, the quoted words and its note; pressing it opens the source message.
                    const navigate = transcript?.navigate;
                    return (
                        <View key={attachment.instanceId} testID={testID} style={styles.sourceAttachment}>
                            <ReplyQuote
                                testID={`transcript-composer-attachment-source:${props.messageId}:${attachment.instanceId}`}
                                kind="message"
                                source={{
                                    state: 'available',
                                    label: attachment.typeLabel,
                                    text: attachment.label,
                                    ...(attachment.description ? { detail: attachment.description } : {}),
                                    ...(navigate ? { onPress: () => navigate(buildScopedSessionRouteHref({
                                        serverId: source.session.serverId, sessionId: source.session.sessionId, messageId: source.messageId,
                                    })) } : {}),
                                }}
                            />
                        </View>
                    );
                }
                const Container = attachment.display?.onPress ? Pressable : View;
                return (
                    <Container
                        key={attachment.instanceId}
                        testID={testID}
                        accessibilityRole={attachment.display?.onPress ? 'button' : 'text'}
                        accessibilityLabel={accessibleAttachmentLabel(attachment)}
                        style={styles.attachment}
                        {...(attachment.display?.onPress ? { onPress: attachment.display.onPress } : {})}
                    >
                        {attachment.inline ? null : <StatusPill
                            variant={resolveStatusPillVariant(attachment.tone)}
                            label={attachment.label}
                            labelVariant="phrase"
                            labelNumberOfLines={1}
                            leading={(
                                <Icon
                                    name={resolvePluginUiIconName(attachment.icon)}
                                    size={ICON_SIZE.xs}
                                    color={theme.colors.state[resolveStatusPillVariant(attachment.tone)].foreground}
                                />
                            )}
                            accessibilityLabel={accessibleAttachmentLabel(attachment)}
                        />}
                        {!attachment.inline && attachment.description ? (
                            <Text style={styles.description}>{attachment.description}</Text>
                        ) : null}
                        {attachment.display?.content}
                    </Container>
                );
            })}
        </View>
    );
});

const stylesheet = StyleSheet.create((theme) => ({
    row: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        gap: theme.space.s8,
        marginTop: theme.space.s8,
        maxWidth: '100%',
        minWidth: 0,
    },
    attachment: {
        flexShrink: 1,
        maxWidth: '100%',
        minWidth: 0,
    },
    sourceAttachment: {
        width: '100%',
        minWidth: 0,
    },
    description: {
        color: theme.colors.text.secondary,
        flexShrink: 1,
        marginTop: theme.space.s2,
        minWidth: 0,
    },
}));
