import { importPinnedInbox } from './importInbox';

type Message = {
  externalRoot: string;
  sourceId: string;
  destinationRoot: string;
  afterCursor?: string;
};

type ParentPort = {
  on: (name: string, callback: (event: { data: Message }) => void) => void;
  postMessage: (value: unknown) => void;
};

const parent = (process as unknown as { parentPort?: ParentPort }).parentPort;

async function handle(message: Message): Promise<void> {
  try {
    const result = await importPinnedInbox(
      message.externalRoot,
      message.sourceId,
      message.destinationRoot,
      message.afterCursor,
    );
    reply({ ok: true, result });
  } catch {
    reply({ ok: false });
  }
}

function reply(value: unknown): void {
  if (parent) parent.postMessage(value);
  else process.send?.(value);
}

if (parent) parent.on('message', (event) => void handle(event.data));
else process.once('message', (message) => void handle(message as Message));
