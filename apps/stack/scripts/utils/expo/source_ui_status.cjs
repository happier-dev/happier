const SOURCE_UI_STATUS_PATH = '/_happier/source-ui-status';
const SOURCE_UI_UNAVAILABLE_HEADER = 'x-happier-source-ui-unavailable';

async function writeSourceUiStatus(response, ready) {
  response.setHeader('Cache-Control', 'no-store');
  try {
    await ready();
    response.end('packager-status:running');
  } catch (error) {
    response.statusCode = 503;
    response.setHeader(SOURCE_UI_UNAVAILABLE_HEADER, error?.code ?? 'source_ui_unavailable');
    response.end();
  }
}

module.exports = { SOURCE_UI_STATUS_PATH, SOURCE_UI_UNAVAILABLE_HEADER, writeSourceUiStatus };
