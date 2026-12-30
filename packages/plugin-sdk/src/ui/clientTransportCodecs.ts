import { decodePluginUiResourceContent, decodePluginUiResourceWatchAdmission } from '@happier-dev/cli-common/plugins/ui';
import { PluginUiExecuteActionRequestV1Schema } from '@happier-dev/protocol/plugins/ui/hostApiRequests';
import { isPluginUiHostApiNegotiatedVersionV1 } from '@happier-dev/protocol/plugins/ui/hostApiVersion';
import { PluginUiHostApiWireEnvelopeV1Schema, PluginUiHostApiWireIdentityV1Schema } from '@happier-dev/protocol/plugins/ui/hostApiWire';
import { PluginUiSelectedActionInputCarrierV1Schema } from '@happier-dev/protocol/plugins/ui/selectedActionInput';
import { PluginUiResourceSubscriptionEventV1Schema, PluginUiResourceSubscriptionTargetV1Schema } from '@happier-dev/protocol/plugins/ui/subscriptions';
import { PluginUiHostApiRenderContextSnapshotV1Schema } from '@happier-dev/protocol/plugins/ui/surfaceContext';

import { PluginUiHostApiClientError } from './clientError.js';
import type { HostApiConnectionDecoders } from './clientTransportConnection.js';
import { decodeBase64, type HostedHtmlHostApiDecoders } from './clientTransportHostedHtml.js';

export const strictHostApiClientDecoders: HostApiConnectionDecoders & HostedHtmlHostApiDecoders = {
    readEnvelope(value) {
        const parsed = PluginUiHostApiWireEnvelopeV1Schema.safeParse(value);
        return parsed.success ? parsed.data : null;
    },
    readIdentity(value) {
        const parsed = PluginUiHostApiWireIdentityV1Schema.safeParse(value);
        return parsed.success ? parsed.data : null;
    },
    acceptsApiVersion: isPluginUiHostApiNegotiatedVersionV1,
    executeAction(value) {
        const parsed = PluginUiExecuteActionRequestV1Schema.safeParse(value);
        if (!parsed.success) throw new PluginUiHostApiClientError('invalid_payload', 'executeAction request is invalid.');
        return parsed.data;
    },
    selectedActionInput(value) {
        const parsed = PluginUiSelectedActionInputCarrierV1Schema.safeParse(value);
        return parsed.success ? parsed.data : undefined;
    },
    context(value) {
        const parsed = PluginUiHostApiRenderContextSnapshotV1Schema.safeParse(value);
        if (!parsed.success) throw new PluginUiHostApiClientError('invalid_payload', 'Host returned an invalid render context snapshot.');
        return parsed.data;
    },
    resourceReference(value) {
        const parsed = PluginUiResourceSubscriptionTargetV1Schema.safeParse(value);
        if (!parsed.success) throw new PluginUiHostApiClientError('invalid_payload', 'Resource reference is invalid.');
        return parsed.data;
    },
    resourceContent(value) {
        const decoded = decodePluginUiResourceContent(value, decodeBase64);
        if (!decoded.ok) throw new PluginUiHostApiClientError('invalid_payload', decoded.diagnostic);
        return decoded.value;
    },
    resourceEvent(value) {
        const parsed = PluginUiResourceSubscriptionEventV1Schema.safeParse(value);
        return parsed.success ? parsed.data : null;
    },
    watchAdmission(value, subscriptionId, selected) {
        return decodePluginUiResourceWatchAdmission(value, subscriptionId, decodeBase64, selected);
    },
};
