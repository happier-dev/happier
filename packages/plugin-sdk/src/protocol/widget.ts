import { projectZodProtocolSchema } from '@happier-dev/protocol/plugins/actions/internalProtocolZodAdapter';
import { WidgetInstanceActionOutputSchemasV1 } from '@happier-dev/protocol/widgets/actionsV1';
import type { PluginActionResultById } from '../actions/actionTypeMap.generated.js';
import type { ProtocolComposableSchema } from './protocolFacade.js';

export const ProtocolWidgetItemAddOutputV1Schema: ProtocolComposableSchema<PluginActionResultById['widgets.item.add']> =
    projectZodProtocolSchema(WidgetInstanceActionOutputSchemasV1['widgets.item.add']);
