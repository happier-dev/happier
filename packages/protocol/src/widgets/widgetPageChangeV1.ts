import { isRecord, readRecord, readRecordListProperty } from '../inputs/inputRecords.js';
import { uiSurfaceNetworkAccessWidensV1, type UiSurfaceNetworkRequestV1 } from '../plugins/contributions/ui/hostedHtmlCapabilitiesV1.js';

/** What a request does to widgets a page can live in, whichever Action carries it. `path` is where its input holds it. */
export type WidgetPageChangeV1 =
  | Readonly<{ kind: 'place'; path: string; instances: readonly unknown[] }>
  | Readonly<{ kind: 'network'; path: string; instanceId: unknown; network: unknown }>;

const place = (path: string, value: unknown): WidgetPageChangeV1 => {
  const children = readRecord(value).children;
  return { kind: 'place', path, instances: Array.isArray(children) ? children.map(child => readRecord(child).instance) : [value] };
};

/** Every Action that places a widget or sets its network reads its request here, so one rule covers them all. */
export function readWidgetPageChangeV1(actionId: string, input: unknown): WidgetPageChangeV1 | null {
  const args = readRecord(input);
  const intent = readRecord(args.intent);
  switch (actionId) {
    case 'widgets.item.add': return place('instance', args.instance);
    case 'widgets.group.add': return place('group', args.group);
    case 'home.hub.layout.update':
      return intent.kind === 'widget_add' || intent.kind === 'add' ? place('intent.instance', intent.instance)
        : intent.kind === 'group_add' ? place('intent.group', intent.group)
        : intent.kind === 'network' ? { kind: 'network', path: 'intent.network', instanceId: intent.instanceId, network: intent.network }
        : null;
    case 'boards.apply':
      return intent.kind === 'widget_add' ? place('intent.instance', intent.instance)
        : intent.kind === 'widget_network' ? { kind: 'network', path: 'intent.network', instanceId: readRecord(intent.ref).instanceId, network: intent.network }
        : null;
    default: return null;
  }
}

const holdsPage = (definition: unknown): boolean => readRecord(readRecord(definition).body).kind === 'html';
const bringsPage = (instance: unknown): boolean => {
  const definition = readRecord(readRecord(instance).definition);
  return definition.kind === 'inline' && holdsPage(definition.definition);
};
/** A saved widget can be a page: its content isn't in the request. */
const canBePage = (instance: unknown): boolean =>
  readRecord(readRecord(instance).definition).kind === 'artifact' || bringsPage(instance);

/** Whether a request saves a new HTML page to the Gallery, alone or in a group. */
export function savesWidgetPageV1(actionId: string, input: unknown): boolean {
  const args = readRecord(input);
  return actionId === 'widgets.definition.create' ? holdsPage(args.definition)
    : actionId === 'widgets.fragment.create'
      && readRecordListProperty(readRecord(args.fragment).group, 'children').some(child => bringsPage(child.instance));
}

/** Whether a request places an HTML page or gives one network. An Agent asks before either; the Action policy decides who else does. */
export function widgetPageChangeNeedsReviewV1(actionId: string, input: unknown): boolean {
  const change = readWidgetPageChangeV1(actionId, input);
  if (!change) return false;
  if (change.kind === 'place') return change.instances.some(canBePage);
  return isRecord(change.network)
    && uiSurfaceNetworkAccessWidensV1(change.network as UiSurfaceNetworkRequestV1, { network: 'none' });
}
