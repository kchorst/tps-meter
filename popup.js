// ── Storage ───────────────────────────────────────────────────
const STORAGE_KEY = 'tps_history';
function loadHistory() { try { return JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]'); } catch { return []; } }
function saveHistory(h) { localStorage.setItem(STORAGE_KEY, JSON.stringify(h.slice(0, 50))); }
function addRun(run) { const h = loadHistory(); h.unshift(run); saveHistory(h); if (document.getElementById('tab-history').classList.contains('active')) renderHistory(); }

// ── Tabs ──────────────────────────────────────────────────────
document.querySelectorAll('.tab').forEach(t => {
  t.addEventListener('click', () => {
    document.querySelectorAll('.tab').forEach(x => x.classList.remove('active'));
    document.querySelectorAll('.panel').forEach(x => x.classList.remove('active'));
    t.classList.add('active');
    document.getElementById('tab-' + t.dataset.tab).classList.add('active');
    if (t.dataset.tab === 'history') renderHistory();
    if (t.dataset.tab === 'compare') loadModelsCompare();
    if (t.dataset.tab === 'info') loadInfoModels();
    if (t.dataset.tab === 'rag') loadRagModels();
  });
});

// ── Endpoint helpers ──────────────────────────────────────────
function getEndpoint(backend, customUrl) {
  if (backend === 'ollama') return { base: 'http://localhost:11434', isOllama: true };
  if (backend === 'lmstudio') return { base: 'http://localhost:1234', isOllama: false };
  if (backend === 'llamacpp') return { base: 'http://localhost:8080', isOllama: false };
  return { base: (customUrl || '').replace(/\/$/, ''), isOllama: false };
}

async function fetchModels(backend) {
  const { base, isOllama } = getEndpoint(backend, '');
  const r = await fetch(base + (isOllama ? '/api/tags' : '/v1/models'));
  if (!r.ok) throw new Error('HTTP ' + r.status);
  const d = await r.json();
  return isOllama ? (d.models || []).map(m => m.name) : (d.data || []).map(m => m.id);
}

function setStatus(id, msg, cls = '') {
  const el = document.getElementById(id);
  el.textContent = msg; el.className = 'status ' + cls;
}

// ── Model listing (bench tab) ─────────────────────────────────
let allModels = [];

async function loadModels() {
  const backend = document.getElementById('backendSel').value;
  const strip = document.getElementById('modelStrip');
  strip.innerHTML = '<span class="chip-loading">fetching…</span>';
  allModels = [];
  try {
    if (backend !== 'custom') allModels = await fetchModels(backend);
    renderModelChips();
  } catch (e) {
    strip.innerHTML = `<span class="chip-loading" style="color:#ff7e7e">could not reach ${backend}</span>`;
  }
}

function renderModelChips() {
  const strip = document.getElementById('modelStrip');
  const current = document.getElementById('modelInput').value;
  if (!allModels.length) { strip.innerHTML = '<span class="chip-loading">no models found</span>'; return; }
  strip.textContent = '';
  allModels.forEach(m => {
    const chip = document.createElement('div');
    chip.className = 'model-chip' + (m === current ? ' sel' : '');
    chip.textContent = m;
    chip.addEventListener('click', () => selectModel(m));
    strip.appendChild(chip);
  });
}

function selectModel(name) {
  document.getElementById('modelInput').value = name;
  renderModelChips();
}

function onBackendChange() {
  const v = document.getElementById('backendSel').value;
  document.getElementById('customUrlRow').style.display = v === 'custom' ? 'flex' : 'none';
  if (v !== 'custom') loadModels();
}

// ── Streaming ─────────────────────────────────────────────────
async function generate(base, isOllama, model, prompt, maxTokens, onText, signal) {
  const url = isOllama ? base + '/api/generate' : base + '/v1/chat/completions';
  const body = isOllama
    ? { model, prompt, stream: true, options: { num_predict: maxTokens } }
    : { model, messages: [{ role: 'user', content: prompt }], stream: true, stream_options: { include_usage: true }, max_tokens: maxTokens };
  const t0 = performance.now();
  const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal });
  if (!res.ok) throw new Error('HTTP ' + res.status);
  if (!res.body) throw new Error('response has no stream');

  let tokens = null, ttft = null, completed = false, buffer = '', eventData = [];
  const processData = data => {
    if (data === '[DONE]') { completed = true; return; }
    let obj;
    try { obj = JSON.parse(data); }
    catch (e) { throw new Error('invalid stream data: ' + e.message); }
    if (obj.error) throw new Error(typeof obj.error === 'string' ? obj.error : (obj.error.message || 'backend stream error'));
    const count = isOllama ? (obj.done ? obj.eval_count : null) : obj.usage?.completion_tokens;
    if (Number.isInteger(count) && count >= 0) tokens = count;
    if (isOllama && obj.done) completed = true;
    const text = isOllama ? obj.response : obj.choices?.[0]?.delta?.content;
    if (typeof text === 'string' && text) {
      if (ttft === null) ttft = Math.round(performance.now() - t0);
      onText(text, ttft);
    }
  };
  const processLine = line => {
    line = line.replace(/\r$/, '');
    if (isOllama) {
      if (line.trim()) processData(line);
    } else if (!line) {
      if (eventData.length) processData(eventData.join('\n'));
      eventData = [];
    } else if (line.startsWith('data:')) {
      eventData.push(line.slice(5).replace(/^ /, ''));
    }
  };
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  while (true) {
    const { done, value } = await reader.read();
    buffer += decoder.decode(value, { stream: !done });
    const lines = buffer.split('\n');
    buffer = lines.pop();
    lines.forEach(processLine);
    if (done) break;
  }
  if (buffer) processLine(buffer);
  if (!isOllama && eventData.length) processData(eventData.join('\n'));
  if (!completed) throw new Error('stream ended before completion');
  const elapsed = (performance.now() - t0) / 1000;
  return { tokens, ttft, elapsed, tps: tokens === null ? null : tokens / elapsed };
}

// ── Benchmark ─────────────────────────────────────────────────
let benchAbort = null, benchRunning = false;

async function runBench() {
  if (benchRunning) return;
  benchRunning = true;
  benchAbort = new AbortController();
  const backend = document.getElementById('backendSel').value;
  const customUrl = document.getElementById('customUrl').value.trim();
  const model = document.getElementById('modelInput').value.trim();
  const prompt = document.getElementById('promptInput').value.trim();
  const maxTokens = parseInt(document.getElementById('maxTokens').value) || 200;
  const { base, isOllama } = getEndpoint(backend, customUrl);

  document.getElementById('runBtn').disabled = true;
  document.getElementById('stopBtn').disabled = false;
  document.getElementById('benchOutput').textContent = '';
  document.getElementById('benchOutput').className = 'output active';
  setMetrics('—', '—', '—', '—', '');

  const t0 = performance.now();
  let ttft = null, ticker;
  setStatus('benchStatus', 'connecting…', 'running');

  try {
    ticker = setInterval(() => {
      const e = (performance.now() - t0) / 1000;
      setMetrics('—', ttft !== null ? ttft : '…', '—', e.toFixed(2), '');
    }, 150);
    const result = await generate(base, isOllama, model, prompt, maxTokens, (text, firstText) => {
      ttft = firstText;
      setStatus('benchStatus', 'streaming…', 'running');
      const out = document.getElementById('benchOutput');
      out.textContent += text; out.scrollTop = out.scrollHeight;
    }, benchAbort.signal);
    clearInterval(ticker);
    const tps = result.tps === null ? null : result.tps.toFixed(1);
    setMetrics(tps ?? '—', result.ttft ?? '—', result.tokens ?? '—', result.elapsed.toFixed(2), tps === null ? '' : 'done');
    if (tps === null) setStatus('benchStatus', 'done — token usage unavailable', 'err');
    else {
      setStatus('benchStatus', 'done — ' + tps + ' t/s', 'done');
      addRun({ model, backend, tps, tokens: result.tokens, elapsed: result.elapsed.toFixed(2), ts: Date.now(), type: 'bench' });
    }
  } catch (e) {
    if (e.name !== 'AbortError') setStatus('benchStatus', 'error: ' + e.message, 'err');
    else setStatus('benchStatus', 'stopped', '');
  } finally {
    clearInterval(ticker);
    benchRunning = false; document.getElementById('runBtn').disabled = false; document.getElementById('stopBtn').disabled = true;
  }
}

function stopBench() { if (benchAbort) benchAbort.abort(); }

function setMetrics(tps, ttft, tokens, elapsed, cls) {
  const v = document.getElementById('tpsVal');
  v.textContent = tps; v.className = 'v ' + cls;
  document.getElementById('ttftVal').textContent = ttft;
  document.getElementById('totTok').textContent = tokens;
  document.getElementById('elapsedVal').textContent = elapsed;
}

// ── RAG / File Bench ──────────────────────────────────────────
let ragText = null, ragFileName = '';

async function loadRagModels() {
  const backend = document.getElementById('ragBackend').value;
  const sel = document.getElementById('ragModel');
  sel.innerHTML = '<option value="">loading…</option>';
  try {
    const models = await fetchModels(backend);
    sel.innerHTML = models.length
      ? models.map((m, i) => `<option value="${m}"${i === 0 ? ' selected' : ''}>${m}</option>`).join('')
      : '<option value="">no models found</option>';
  } catch (_) {
    sel.innerHTML = '<option value="">could not connect</option>';
  }
}

function updateCtxLabel() {
  const v = document.getElementById('ctxSlider').value;
  document.getElementById('ctxLabel').textContent = Number(v).toLocaleString() + ' ch';
}

async function handleFileSelect(input) {
  const file = input.files[0];
  if (!file) return;
  clearRagFile();
  setStatus('ragStatus', 'parsing ' + file.name + '…', 'running');

  const t0 = performance.now();
  let text = '';

  try {
    if (file.name.toLowerCase().endsWith('.pdf')) {
      text = await extractPdfText(file);
    } else {
      text = await file.text();
    }
  } catch (e) {
    setStatus('ragStatus', 'parse error: ' + e.message, 'err');
    return;
  }

  const parseMs = Math.round(performance.now() - t0);
  ragText = text;
  ragFileName = file.name;

  // Compute stats
  const words = text.trim().split(/\s+/).filter(Boolean).length;
  const chars = text.length;
  const sentences = (text.match(/[.!?]+\s/g) || []).length + 1;

  document.getElementById('statWords').textContent = words.toLocaleString();
  document.getElementById('statChars').textContent = chars.toLocaleString();
  document.getElementById('statSentences').textContent = sentences.toLocaleString();
  document.getElementById('statParseMs').textContent = parseMs;
  document.getElementById('pdfStats').style.display = 'grid';

  // Set slider max sensibly
  const maxCtx = Math.min(chars, 12000);
  const slider = document.getElementById('ctxSlider');
  slider.max = maxCtx;
  slider.value = Math.min(2000, maxCtx);
  updateCtxLabel();

  document.getElementById('ctxSliderRow').style.display = 'flex';
  document.getElementById('ragPromptRow').style.display = 'flex';
  document.getElementById('ragMaxRow').style.display = 'flex';
  document.getElementById('ragMetrics').style.display = 'grid';
  document.getElementById('ragBtnRow').style.display = 'flex';

  const dz = document.getElementById('dropZone');
  dz.classList.add('loaded');
  document.getElementById('dropLabel').textContent = `✓ ${file.name} — ${words.toLocaleString()} words loaded`;

  setStatus('ragStatus', `ready — ${chars.toLocaleString()} chars extracted in ${parseMs}ms`, 'done');
}

async function extractPdfText(file) {
  const pdfjsLib = await import('./vendor/pdf.min.mjs');
  pdfjsLib.GlobalWorkerOptions.workerSrc = new URL('vendor/pdf.worker.min.mjs', document.baseURI).href;
  const pdf = await pdfjsLib.getDocument({ data: await file.arrayBuffer(), isEvalSupported: false }).promise;
  try {
    let fullText = '';
    for (let i = 1; i <= pdf.numPages; i++) {
      const page = await pdf.getPage(i);
      const content = await page.getTextContent();
      fullText += content.items.map(item => item.str).join(' ') + '\n';
    }
    return fullText;
  } finally {
    await pdf.destroy();
  }
}

function clearRagFile() {
  ragText = null; ragFileName = '';
  document.getElementById('fileInput').value = '';
  document.getElementById('pdfStats').style.display = 'none';
  document.getElementById('ctxSliderRow').style.display = 'none';
  document.getElementById('ragPromptRow').style.display = 'none';
  document.getElementById('ragMaxRow').style.display = 'none';
  document.getElementById('ragMetrics').style.display = 'none';
  document.getElementById('ragBtnRow').style.display = 'none';
  document.getElementById('ragOutputSection').style.display = 'none';
  const dz = document.getElementById('dropZone');
  dz.classList.remove('loaded');
  document.getElementById('dropLabel').textContent = 'drop a PDF or TXT here, or click to browse';
  setStatus('ragStatus', '', '');
}

// Drag-and-drop
const dz = document.getElementById('dropZone');
dz.addEventListener('dragover', e => { e.preventDefault(); dz.classList.add('dragover'); });
dz.addEventListener('dragleave', () => dz.classList.remove('dragover'));
dz.addEventListener('drop', e => {
  e.preventDefault(); dz.classList.remove('dragover');
  const file = e.dataTransfer.files[0];
  if (file) { const fi = document.getElementById('fileInput'); const dt = new DataTransfer(); dt.items.add(file); fi.files = dt.files; handleFileSelect(fi); }
});

async function runRag() {
  if (!ragText) { setStatus('ragStatus', 'no file loaded', 'err'); return; }
  const backend = document.getElementById('ragBackend').value;
  const model = document.getElementById('ragModel').value;
  const question = document.getElementById('ragPrompt').value.trim();
  const maxTokens = parseInt(document.getElementById('ragMaxTokens').value) || 300;
  const ctxChars = parseInt(document.getElementById('ctxSlider').value);
  const { base, isOllama } = getEndpoint(backend, '');

  // Build context-injected prompt
  const contextSnippet = ragText.slice(0, ctxChars);
  const fullPrompt = `You are analyzing a document. Here is an excerpt:\n\n---\n${contextSnippet}\n---\n\n${question}`;

  document.getElementById('ragRunBtn').disabled = true;
  document.getElementById('ragOutput').textContent = '';
  document.getElementById('ragOutputSection').style.display = 'block';
  document.getElementById('ragTps').textContent = '—'; document.getElementById('ragTps').className = 'v';
  document.getElementById('ragTtft').textContent = '—';
  document.getElementById('ragTok').textContent = '—';
  document.getElementById('ragCtxTok').textContent = ctxChars.toLocaleString();

  let ttft = null, ticker;
  setStatus('ragStatus', 'streaming with ' + ctxChars.toLocaleString() + ' char context…', 'running');

  try {
    ticker = setInterval(() => {
      if (ttft !== null) document.getElementById('ragTtft').textContent = ttft;
    }, 150);
    const result = await generate(base, isOllama, model, fullPrompt, maxTokens, (text, firstText) => {
      ttft = firstText;
      const out = document.getElementById('ragOutput');
      out.textContent += text; out.scrollTop = out.scrollHeight;
    });
    clearInterval(ticker);
    const tps = result.tps === null ? null : result.tps.toFixed(1);
    document.getElementById('ragTps').textContent = tps ?? '—';
    document.getElementById('ragTps').className = tps === null ? 'v' : 'v done';
    document.getElementById('ragTtft').textContent = result.ttft ?? '—';
    document.getElementById('ragTok').textContent = result.tokens ?? '—';
    if (tps === null) setStatus('ragStatus', 'done — token usage unavailable', 'err');
    else {
      setStatus('ragStatus', `done — ${tps} t/s · ${ctxChars.toLocaleString()} char context · ${result.elapsed.toFixed(2)}s`, 'done');
      addRun({ model, backend, tps, tokens: result.tokens, elapsed: result.elapsed.toFixed(2), ts: Date.now(), type: 'rag', file: ragFileName, ctxChars });
    }
  } catch (e) {
    setStatus('ragStatus', 'error: ' + e.message, 'err');
  } finally {
    clearInterval(ticker);
    document.getElementById('ragRunBtn').disabled = false;
  }
}

// ── Compare ───────────────────────────────────────────────────
let cmpModels = [];

async function loadModelsCompare() {
  const backend = document.getElementById('cmpBackend').value;
  cmpModels = [];
  try {
    cmpModels = await fetchModels(backend);
    setStatus('cmpStatus', '', '');
  } catch (e) {
    setStatus('cmpStatus', 'model loading error: ' + e.message, 'err');
  }
  ['cmpModelA', 'cmpModelB'].forEach((id, i) => {
    const sel = document.getElementById(id);
    sel.innerHTML = cmpModels.length
      ? cmpModels.map((m, idx) => `<option value="${m}"${idx === i ? ' selected' : ''}>${m}</option>`).join('')
      : '<option value="">no models found</option>';
  });
}

async function runCompare() {
  const backend = document.getElementById('cmpBackend').value;
  const prompt = document.getElementById('cmpPrompt').value.trim();
  const maxTokens = parseInt(document.getElementById('cmpMaxTok').value) || 150;
  const modelA = document.getElementById('cmpModelA').value;
  const modelB = document.getElementById('cmpModelB').value;
  const { base, isOllama } = getEndpoint(backend, '');

  document.getElementById('winnerBar').className = 'winner-bar';
  if (!modelA || !modelB) { setStatus('cmpStatus', 'select both models first', 'err'); return; }
  document.getElementById('cmpRunBtn').disabled = true;
  setStatus('cmpStatus', 'racing…', 'running');
  resetCmpCol('A'); resetCmpCol('B');

  try {
    const results = await Promise.allSettled([
      streamModel(base, isOllama, modelA, prompt, maxTokens, 'A'),
      streamModel(base, isOllama, modelB, prompt, maxTokens, 'B')
    ]);
    const errors = results.flatMap((result, i) => result.status === 'rejected' ? [`${i === 0 ? 'A' : 'B'}: ${result.reason.message}`] : []);
    if (errors.length) { setStatus('cmpStatus', 'error — ' + errors.join('; '), 'err'); return; }
    const [resA, resB] = results.map(result => result.value);
    if (resA.tps === null || resB.tps === null) {
      setStatus('cmpStatus', 'cannot compare — token usage unavailable', 'err');
      return;
    }
    const diff = Math.abs(resA.tps - resB.tps);
    const bar = document.getElementById('winnerBar');
    bar.textContent = diff.toFixed(1) === '0.0' ? 'tie' : `🏆 ${resA.tps > resB.tps ? modelA : modelB} wins by ${diff.toFixed(1)} t/s`;
    bar.className = 'winner-bar show';
    setStatus('cmpStatus', 'done', 'done');
    addRun({ model: modelA + ' vs ' + modelB, backend, tps: Math.max(resA.tps, resB.tps).toFixed(1), tokens: resA.tokens + resB.tokens, elapsed: Math.max(resA.elapsed, resB.elapsed).toFixed(2), ts: Date.now(), type: 'compare' });
  } finally {
    document.getElementById('cmpRunBtn').disabled = false;
  }
}

function resetCmpCol(ab) {
  document.getElementById('cmpTps' + ab).textContent = '—';
  document.getElementById('cmpTps' + ab).className = 'big-tps pending';
  document.getElementById('cmpSub' + ab).textContent = 'waiting';
  document.getElementById('cmpOut' + ab).textContent = '';
}

async function streamModel(base, isOllama, model, prompt, maxTokens, ab) {
  const t0 = performance.now();
  const tpsEl = document.getElementById('cmpTps' + ab);
  const subEl = document.getElementById('cmpSub' + ab);
  const outEl = document.getElementById('cmpOut' + ab);

  const ticker = setInterval(() => {
    const e = (performance.now() - t0) / 1000;
    subEl.textContent = 'streaming · ' + e.toFixed(1) + 's';
  }, 150);

  try {
    const result = await generate(base, isOllama, model, prompt, maxTokens, text => {
      outEl.textContent += text; outEl.scrollTop = outEl.scrollHeight;
    });
    tpsEl.textContent = result.tps === null ? '—' : result.tps.toFixed(1);
    tpsEl.className = result.tps === null ? 'big-tps pending' : 'big-tps done';
    subEl.textContent = result.tokens === null ? 'token usage unavailable' : result.tokens + ' tok · ' + result.elapsed.toFixed(2) + 's';
    return result;
  } catch (e) {
    tpsEl.textContent = '—';
    tpsEl.className = 'big-tps pending';
    subEl.textContent = 'error: ' + e.message;
    throw e;
  } finally {
    clearInterval(ticker);
  }
}

// ── History ───────────────────────────────────────────────────
function renderHistory() {
  const h = loadHistory();
  const list = document.getElementById('histList');
  if (!h.length) { list.innerHTML = '<div class="empty">no runs yet</div>'; return; }
  list.innerHTML = h.map(r => {
    const typeLabel = r.type === 'rag' ? `<span class="hist-badge rag">rag</span>` : r.type === 'compare' ? `<span class="hist-badge">cmp</span>` : `<span class="hist-badge ${r.backend === 'ollama' ? 'ollama' : ''}">${r.backend}</span>`;
    const detail = r.type === 'rag' ? `${r.tokens} tok · ${r.ctxChars ? r.ctxChars.toLocaleString() + ' ch ctx' : ''} · ${r.elapsed}s` : `${r.tokens} tok · ${r.elapsed}s`;
    return `<div class="hist-item">
      <span class="hist-model">${r.model}${typeLabel}</span>
      <span class="hist-tps">${r.tps} t/s</span>
      <span class="hist-detail">${detail}</span>
    </div>`;
  }).join('');
}

function clearHistory() { saveHistory([]); renderHistory(); }

// ── Model Info (Ollama) ───────────────────────────────────────
async function loadInfoModels() {
  const sel = document.getElementById('infoModelSel');
  setStatus('infoStatus', 'fetching models…', 'running');
  try {
    const r = await fetch('http://localhost:11434/api/tags');
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const d = await r.json();
    const models = (d.models || []).map(m => m.name);
    sel.innerHTML = models.length
      ? '<option value="">— select —</option>' + models.map(m => `<option value="${m}">${m}</option>`).join('')
      : '<option value="">no models found</option>';
    setStatus('infoStatus', models.length + ' models found', 'done');
  } catch (e) { setStatus('infoStatus', 'error: ' + e.message, 'err'); }
}

async function loadModelInfo() {
  const model = document.getElementById('infoModelSel').value;
  if (!model) { setStatus('infoStatus', 'select a model first', 'err'); return; }
  setStatus('infoStatus', 'fetching…', 'running');
  document.getElementById('infoCards').style.display = 'none';
  document.getElementById('infoParamsSection').style.display = 'none';
  document.getElementById('infoEmpty').style.display = 'none';
  try {
    const r = await fetch('http://localhost:11434/api/show', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: model }) });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const d = await r.json();
    const mf = d.modelfile || '';
    const params = d.parameters || '';
    const details = d.details || {};
    const getParam = (key) => { const m = new RegExp(key + '\\s+([^\\n]+)', 'i').exec(params); return m ? m[1].trim() : null; };
    const temp = getParam('temperature') || '0.8 (default)';
    const ctxRaw = getParam('num_ctx');
    const ctx = ctxRaw || (d.model_info?.['llama.context_length']) || '—';
    const quant = details.quantization_level || extractQuant(model) || '—';
    document.getElementById('infoQuant').textContent = quant;
    document.getElementById('infoCtx').textContent = ctx === '—' ? '—' : Number(ctx).toLocaleString();
    document.getElementById('infoTemp').textContent = temp;
    document.getElementById('infoCards').style.display = 'grid';
    const paramLines = params ? params.split('\n').filter(l => l.trim()).map(l => '  ' + l.trim()).join('\n') : '  (none — using defaults)';
    document.getElementById('infoParams').textContent = paramLines;
    const sysMatch = /^SYSTEM\s+"?([\s\S]*?)"?\s*$/m.exec(mf);
    const sys = sysMatch ? sysMatch[1].trim() : (d.system || '');
    document.getElementById('infoSystem').textContent = sys || '(none)';
    const fromMatch = /^FROM\s+(.+)$/m.exec(mf);
    const from = fromMatch ? fromMatch[1].trim() : (details.parent_model || model);
    document.getElementById('infoFrom').textContent = from;
    document.getElementById('infoParamsSection').style.display = 'block';
    setStatus('infoStatus', 'loaded — ' + (details.family || '') + ' ' + (details.parameter_size || ''), 'done');
  } catch (e) {
    setStatus('infoStatus', 'error: ' + e.message, 'err');
    document.getElementById('infoEmpty').style.display = 'block';
  }
}

function extractQuant(modelName) {
  const m = /[qQ](\d+)[_]?([kKbB][mMsS]?)?/.exec(modelName);
  return m ? ('Q' + m[1] + (m[2] ? '_' + m[2].toUpperCase() : '')) : null;
}

async function loadCloudKeys() {
  try {
    const keys = await chrome.storage.local.get(['openaiKey', 'anthropicKey']);
    document.getElementById('openaiKey').value = keys.openaiKey || '';
    document.getElementById('anthropicKey').value = keys.anthropicKey || '';
  } catch (e) {
    setStatus('cloudStatus', 'error loading keys: ' + e.message, 'err');
  }
}

async function saveCloudKeys() {
  try {
    await chrome.storage.local.set({
      openaiKey: document.getElementById('openaiKey').value,
      anthropicKey: document.getElementById('anthropicKey').value
    });
    setStatus('cloudStatus', 'keys saved locally', 'done');
  } catch (e) {
    setStatus('cloudStatus', 'error saving keys: ' + e.message, 'err');
  }
}

// ── Init ──────────────────────────────────────────────────────
[
  ['backendSel', 'change', onBackendChange],
  ['runBtn', 'click', runBench],
  ['stopBtn', 'click', stopBench],
  ['benchModelsBtn', 'click', loadModels],
  ['ragBackend', 'change', loadRagModels],
  ['dropZone', 'click', () => document.getElementById('fileInput').click()],
  ['fileInput', 'change', event => handleFileSelect(event.currentTarget)],
  ['ctxSlider', 'input', updateCtxLabel],
  ['ragRunBtn', 'click', runRag],
  ['clearRagBtn', 'click', clearRagFile],
  ['cmpBackend', 'change', loadModelsCompare],
  ['cmpRunBtn', 'click', runCompare],
  ['cmpModelsBtn', 'click', loadModelsCompare],
  ['clearHistoryBtn', 'click', clearHistory],
  ['saveCloudKeys', 'click', saveCloudKeys],
  ['fetchInfoBtn', 'click', loadModelInfo],
  ['infoModelsBtn', 'click', loadInfoModels]
].forEach(([id, event, handler]) => document.getElementById(id).addEventListener(event, handler));

loadModels();
loadRagModels();
loadCloudKeys();
