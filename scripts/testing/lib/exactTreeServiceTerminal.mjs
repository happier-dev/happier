import { request } from 'node:http';
import { pathToFileURL } from 'node:url';

export function reportHeldChildJob(socketPath, id, result) {
  return new Promise(resolve => {
    const headers = { 'x-happier-child-job-id': id };
    if (result) {
      headers['x-happier-child-job-status'] = result;
      headers['x-happier-child-job-log'] = `journalctl --user-unit=${id}`;
    }
    const client = request({ socketPath, path: result ? '/terminal' : '/register', method: 'POST', headers },
      response => {
        response.resume();
        resolve(response.statusCode === 204);
      });
    client.on('error', () => resolve(false));
    client.end();
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const {
    SERVICE_RESULT: result = '',
    EXIT_CODE: code = '',
    EXIT_STATUS: status = '',
    HAPPIER_RUN_CHILD_JOB_SOCKET: socketPath,
    HAPPIER_RUN_CHILD_JOB_ID: id,
  } = process.env;
  console.log(`[exact-tree] terminal result=${result} code=${code} status=${status}`);
  const cancelled = code === 'killed' && (status === 'TERM' || status === 'INT')
    || code === 'exited' && status === '130';
  if (!await reportHeldChildJob(socketPath, id, cancelled ? 'cancelled' : result === 'success' ? 'succeeded' : 'failed')) {
    console.error(`[exact-tree] terminal notice unavailable for ${id}`);
  }
}
