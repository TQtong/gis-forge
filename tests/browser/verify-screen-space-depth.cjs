const assert = require('node:assert/strict'), fs = require('node:fs/promises'), path = require('node:path');
const { connect } = require('./cdp-connection.cjs');
const endpoint = process.env.CDP_ENDPOINT || 'http://127.0.0.1:9223', base = process.env.TEST_BASE_URL || 'http://127.0.0.1:3010';
/** Run the actual production SSAO/EDL on an owned browser target and persist evidence. */
async function main() {
  const directory = path.resolve(__dirname, '../../artifacts/screen-space-depth.local'); await fs.mkdir(directory, { recursive: true });
  const target = await (await fetch(endpoint + '/json/new?about:blank', { method: 'PUT' })).json();
  const cdp = await connect(target.webSocketDebuggerUrl);
  const evaluate = async expression => {
    const result = await cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails)); return result.result.value;
  };
  try {
    await cdp.send('Runtime.enable'); await cdp.send('Page.enable');
    await cdp.send('Page.navigate', { url: base + '/tests/browser/screen-space-depth.html' });
    const start = Date.now();
    while (!await evaluate('window.screenSpaceReady')) {
      assert(Date.now() - start < 30000, 'Screen-space fixture did not initialize'); assert.deepEqual(cdp.errors, []);
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    const result = await evaluate('window.probeScreenSpace()');
    assert.deepEqual(result.errors, []); assert.deepEqual(cdp.errors, []); assert.equal(result.finalBytes, 0);
    result.browser = (await (await fetch(endpoint + '/json/version')).json()).Browser;
    await fs.writeFile(path.join(directory, 'results.json'), JSON.stringify(result, null, 2));
    console.log('PASS: ' + result.cases.length + ' screen-space GPU cases; resource bytes after teardown: ' + result.finalBytes);
  } catch (error) {
    await fs.writeFile(path.join(directory, 'failure.json'), JSON.stringify({ error: error.message, consoleErrors: cdp.errors }, null, 2)); throw error;
  } finally { cdp.close(); await fetch(endpoint + '/json/close/' + target.id); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
