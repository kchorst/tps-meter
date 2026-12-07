const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync('popup.js', 'utf8');
const html = fs.readFileSync('popup.html', 'utf8');

function setup(fetch) {
  const elements = new Map();
  function element(id) {
    if (!elements.has(id)) {
      elements.set(id, {
        id, value: '', textContent: '', innerHTML: '', className: '', style: {}, disabled: false,
        children: [], listeners: {},
        classList: { add() {}, remove() {}, contains() { return false; } },
        addEventListener(type, handler) { this.listeners[type] = handler; },
        appendChild(child) { this.children.push(child); },
        click() { return this.listeners.click?.({ currentTarget: this }); }
      });
    }
    return elements.get(id);
  }
  const history = new Map();
  const context = vm.createContext({
    document: {
      getElementById: element,
      querySelectorAll: () => [],
      createElement: () => element('created-' + Math.random())
    },
    fetch,
    localStorage: { getItem: key => history.get(key), setItem: (key, value) => history.set(key, value) },
    chrome: { storage: { local: { get: async () => ({}), set: async () => {} } } },
    performance, TextDecoder, AbortController, setInterval, clearInterval, console
  });
  vm.runInContext(source, context);
  return { context, element, history, run: expression => vm.runInContext(expression, context) };
}

function response(text, chunkSize = 11) {
  const bytes = new TextEncoder().encode(text);
  let offset = 0;
  return {
    ok: true,
    body: { getReader: () => ({
      async read() {
        if (offset >= bytes.length) return { done: true };
        const value = bytes.slice(offset, offset + chunkSize);
        offset += chunkSize;
        return { done: false, value };
      }
    }) }
  };
}

const sse = (...events) => events.map(e => `data: ${typeof e === 'string' ? e : JSON.stringify(e)}\n\n`).join('');
const openaiText = text => ({ choices: [{ delta: { content: text } }] });
const usage = count => ({ choices: [], usage: { completion_tokens: count } });
const initResponse = () => ({ ok: true, json: async () => ({ models: [] }) });

test('UI binds handlers without inline attributes, including dynamic model chips', () => {
  assert.doesNotMatch(html, /\son(?:click|change|input)\s*=/i);
  const app = setup(async () => initResponse());
  for (const id of ['runBtn', 'stopBtn', 'benchModelsBtn', 'ragRunBtn', 'clearRagBtn', 'cmpRunBtn', 'cmpModelsBtn', 'clearHistoryBtn', 'fetchInfoBtn', 'infoModelsBtn', 'saveCloudKeys']) {
    assert.equal(typeof app.element(id).listeners.click, 'function', id);
  }
  app.run("allModels = [\"model 'quoted'\"]; renderModelChips()");
  const chip = app.element('modelStrip').children[0];
  assert.equal(chip.textContent, "model 'quoted'");
  chip.click();
  assert.equal(app.element('modelInput').value, "model 'quoted'");
});

test('toolbar icons and bundled PDF.js files exist locally', () => {
  const manifest = JSON.parse(fs.readFileSync('manifest.json', 'utf8'));
  for (const size of ['16', '48', '128']) {
    assert.equal(manifest.action.default_icon[size], manifest.icons[size]);
    assert.ok(fs.existsSync(manifest.icons[size]));
  }
  assert.ok(fs.existsSync('vendor/pdf.min.mjs'));
  assert.ok(fs.existsSync('vendor/pdf.worker.min.mjs'));
  assert.doesNotMatch(source, /cdnjs\.cloudflare\.com/);
});

test('OpenAI-compatible streaming uses reported usage instead of chunk count', async () => {
  let request;
  const app = setup(async (url, options) => {
    if (!options) return initResponse();
    request = JSON.parse(options.body);
    return response(sse(openaiText('hé'), openaiText('llo'), usage(9), '[DONE]'), 2);
  });
  let text = '';
  app.context.collect = chunk => { text += chunk; };
  const result = await app.run("generate('http://localhost:1234', false, 'm', 'p', 20, collect)");
  assert.deepEqual(request.stream_options, { include_usage: true });
  assert.equal(text, 'héllo');
  assert.equal(result.tokens, 9);
  assert.ok(result.tps > 0);
  assert.ok(result.ttft >= 0);
});

test('Ollama accepts final zero count and processes an unterminated final line', async () => {
  const app = setup(async (url, options) => options ? response('{"response":"hi","done":false}\n{"done":true,"eval_count":0}') : initResponse());
  const result = await app.run("generate('http://localhost:11434', true, 'm', 'p', 20, () => {})");
  assert.equal(result.tokens, 0);
  assert.equal(result.tps, 0);
});

test('missing usage is unavailable, not inferred from output chunks', async () => {
  const app = setup(async (url, options) => options ? response(sse(openaiText('hello'), '[DONE]')) : initResponse());
  app.element('backendSel').value = 'lmstudio';
  app.element('modelInput').value = 'm';
  await app.run('runBench()');
  assert.equal(app.element('totTok').textContent, '—');
  assert.equal(app.element('tpsVal').textContent, '—');
  assert.match(app.element('benchStatus').textContent, /usage unavailable/);
  assert.equal(app.history.size, 0);
});

test('malformed, incomplete and error streams fail instead of producing metrics', async () => {
  for (const [stream, message] of [
    ['data: {bad}\n\n', /invalid stream data/],
    [sse(openaiText('partial')), /before completion/],
    [sse({ error: { message: 'model failed' } }), /model failed/]
  ]) {
    const app = setup(async (url, options) => options ? response(stream) : initResponse());
    await assert.rejects(app.run("generate('http://localhost:1234', false, 'm', 'p', 20, () => {})"), message);
  }
});

test('Compare reports a failed side without a winner or history entry', async () => {
  const app = setup(async (url, options) => {
    if (!options) return initResponse();
    const model = JSON.parse(options.body).model;
    return model === 'bad' ? { ok: false, status: 503 } : response(sse(openaiText('hello'), usage(4), '[DONE]'));
  });
  app.element('cmpBackend').value = 'lmstudio';
  app.element('cmpModelA').value = 'good';
  app.element('cmpModelB').value = 'bad';
  await app.run('runCompare()');
  assert.match(app.element('cmpStatus').textContent, /B: HTTP 503/);
  assert.match(app.element('cmpSubB').textContent, /HTTP 503/);
  assert.equal(app.element('winnerBar').className, 'winner-bar');
  assert.equal(app.element('cmpRunBtn').disabled, false);
  assert.equal(app.history.size, 0);
});

test('Compare reports model-discovery errors', async () => {
  const app = setup(async () => ({ ok: false, status: 503 }));
  app.element('cmpBackend').value = 'llamacpp';
  await app.run('loadModelsCompare()');
  assert.match(app.element('cmpStatus').textContent, /model loading error: HTTP 503/);
});

test('Compare declines to choose a winner when either usage count is missing', async () => {
  const app = setup(async (url, options) => {
    if (!options) return initResponse();
    const model = JSON.parse(options.body).model;
    return response(model === 'a' ? sse(openaiText('hello'), usage(4), '[DONE]') : sse(openaiText('world'), '[DONE]'));
  });
  app.element('cmpBackend').value = 'lmstudio';
  app.element('cmpModelA').value = 'a';
  app.element('cmpModelB').value = 'b';
  await app.run('runCompare()');
  assert.match(app.element('cmpStatus').textContent, /usage unavailable/);
  assert.equal(app.element('winnerBar').className, 'winner-bar');
  assert.equal(app.history.size, 0);
});

test('llama.cpp preset discovers models and runs Bench, RAG and Compare through llama-server', async () => {
  const requests = [];
  const app = setup(async (url, options) => {
    requests.push({ url, options });
    if (!options) return { ok: true, json: async () => ({ data: [{ id: 'llama-model' }] }) };
    return response(sse(openaiText('answer'), usage(7), '[DONE]'));
  });
  assert.equal((html.match(/value="llamacpp"/g) || []).length, 3);
  app.element('backendSel').value = 'llamacpp';
  app.element('ragBackend').value = 'llamacpp';
  app.element('cmpBackend').value = 'llamacpp';
  await app.run('Promise.all([loadModels(), loadRagModels(), loadModelsCompare()])');
  assert.equal(requests.filter(r => r.url === 'http://localhost:8080/v1/models').length, 3);
  assert.equal(app.element('modelStrip').children[0].textContent, 'llama-model');

  app.element('modelInput').value = 'llama-model';
  app.element('ragModel').value = 'llama-model';
  app.element('cmpModelA').value = 'llama-model';
  app.element('cmpModelB').value = 'llama-model';
  app.element('ctxSlider').value = '500';
  app.run("ragText = 'document'; ragFileName = 'document.txt'");
  await app.run('runBench()');
  await app.run('runRag()');
  await app.run('runCompare()');
  assert.equal(requests.filter(r => r.url === 'http://localhost:8080/v1/chat/completions').length, 4);
  assert.equal(app.element('totTok').textContent, 7);
  assert.equal(app.element('ragTok').textContent, 7);
  assert.equal(app.element('winnerBar').className, 'winner-bar show');
  assert.equal(JSON.parse(app.history.get('tps_history')).length, 3);
});
