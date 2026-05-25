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
  return { base: (customUrl || '').replace(/\/$/, ''), isOllama: false };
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
    if (backend === 'ollama') {
      const r = await fetch('http://localhost:11434/api/tags');
      const d = await r.json();
      allModels = (d.models || []).map(m => m.name);
    } else if (backend === 'lmstudio') {
      const r = await fetch('http://localhost:1234/v1/models');
      const d = await r.json();
      allModels = (d.data || []).map(m => m.id);
    }
    renderModelChips();
  } catch (e) {
    strip.innerHTML = `<span class="chip-loading" style="color:#ff7e7e">could not reach ${backend}</span>`;
  }
}

function renderModelChips() {
  const strip = document.getElementById('modelStrip');
  const current = document.getElementById('modelInput').value;
  if (!allModels.length) { strip.innerHTML = '<span class="chip-loading">no models found</span>'; return; }
  strip.innerHTML = allModels.map(m =>
    `<div class="model-chip${m === current ? ' sel' : ''}" onclick="selectModel('${m}')">${m}</div>`
  ).join('');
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

  const url = isOllama ? base + '/api/generate' : base + '/v1/chat/completions';
  const body = isOllama
    ? JSON.stringify({ model, prompt, stream: true, options: { num_predict: maxTokens } })
    : JSON.stringify({ model, messages: [{ role: 'user', content: prompt }], stream: true, max_tokens: maxTokens });

  const t0 = performance.now();
  let tokenCount = 0, ttft = null, ticker;
  setStatus('benchStatus', 'connecting…', 'running');

  try {
    const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body, signal: benchAbort.signal });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    setStatus('benchStatus', 'streaming…', 'running');

    ticker = setInterval(() => {
      const e = (performance.now() - t0) / 1000;
      setMetrics((tokenCount / e).toFixed(1), ttft !== null ? ttft : '…', tokenCount, e.toFixed(2), 'live');
    }, 150);

    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      const lines = buf.split('\n'); buf = lines.pop();
      for (const line of lines) {
        const clean = line.replace(/^data:\s*/, '').trim();
        if (!clean || clean === '[DONE]') continue;
        try {
          const obj = JSON.parse(clean);
          let text = '';
          if (isOllama) { text = obj.response || ''; if (obj.done && obj.eval_count) tokenCount = obj.eval_count; }
          else { text = obj.choices?.[0]?.delta?.content || ''; }
          if (text) {
            if (!isOllama) tokenCount++;
            if (ttft === null) { ttft = Math.round(performance.now() - t0); }
            const out = document.getElementById('benchOutput');
            out.textContent += text; out.scrollTop = out.scrollHeight;
          }
        } catch (_) {}
      }
    }
  } catch (e) {
    clearInterval(ticker);
    if (e.name !== 'AbortError') setStatus('benchStatus', 'error: ' + e.message, 'err');
    else setStatus('benchStatus', 'stopped', '');
    benchRunning = false; document.getElementById('runBtn').disabled = false; document.getElementById('stopBtn').disabled = true;
    return;
  }

  clearInterval(ticker);
  const elapsed = (performance.now() - t0) / 1000;
  const tps = tokenCount / elapsed;
  setMetrics(tps.toFixed(1), ttft !== null ? ttft : '—', tokenCount, elapsed.toFixed(2), 'done');
  setStatus('benchStatus', 'done — ' + tps.toFixed(1) + ' t/s', 'done');
  addRun({ model, backend, tps: tps.toFixed(1), tokens: tokenCount, elapsed: elapsed.toFixed(2), ts: Date.now(), type: 'bench' });
  benchRunning = false; document.getElementById('runBtn').disabled = false; document.getElementById('stopBtn').disabled = true;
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
    let models = [];
    if (backend === 'ollama') {
      const r = await fetch('http://localhost:11434/api/tags');
      const d = await r.json();
      models = (d.models || []).map(m => m.name);
    } else {
      const r = await fetch('http://localhost:1234/v1/models');
      const d = await r.json();
      models = (d.data || []).map(m => m.id);
    }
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
  ragFileName = file.name;
  setStatus('ragStatus', 'parsing ' + file.name + '…', 'running');

  const t0 = performance.now();
  let text = '';

  try {
    if (file.name.endsWith('.pdf')) {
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
  // Use PDF.js from CDN via dynamic import approach — load script tag
  return new Promise((resolve, reject) => {
    if (window.pdfjsLib) { doPdfExtract(file, resolve, reject); return; }
    const s = document.createElement('script');
    s.src = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js';
    s.onload = () => { window.pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js'; doPdfExtract(file, resolve, reject); };
    s.onerror = () => reject(new Error('could not load PDF.js'));
    document.head.appendChild(s);
  });
}

async function doPdfExtract(file, resolve, reject) {
  try {
    const ab = await file.arrayBuffer();
    const pdf = await pdfjsLib.getDocument({ data: ab }).promise;
    let fullText = '';
    for (let i = 1; i <= pdf.numPages; i++) {
      const page = await pdf.getPage(i);
      const content = await page.getTextContent();
      fullText += content.items.map(item => item.str).join(' ') + '\n';
    }
    resolve(fullText);
  } catch (e) { reject(e); }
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

  const url = isOllama ? base + '/api/generate' : base + '/v1/chat/completions';
  const body = isOllama
    ? JSON.stringify({ model, prompt: fullPrompt, stream: true, options: { num_predict: maxTokens } })
    : JSON.stringify({ model, messages: [{ role: 'user', content: fullPrompt }], stream: true, max_tokens: maxTokens });

  const t0 = performance.now();
  let tokenCount = 0, ttft = null, ticker;
  setStatus('ragStatus', 'streaming with ' + ctxChars.toLocaleString() + ' char context…', 'running');

  try {
    const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });
    if (!res.ok) throw new Error('HTTP ' + res.status);

    ticker = setInterval(() => {
      const e = (performance.now() - t0) / 1000;
      const tps = (tokenCount / e).toFixed(1);
      document.getElementById('ragTps').textContent = tps;
      document.getElementById('ragTps').className = 'v live';
      document.getElementById('ragTok').textContent = tokenCount;
      if (ttft !== null) document.getElementById('ragTtft').textContent = ttft;
    }, 150);

    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      const lines = buf.split('\n'); buf = lines.pop();
      for (const line of lines) {
        const clean = line.replace(/^data:\s*/, '').trim();
        if (!clean || clean === '[DONE]') continue;
        try {
          const obj = JSON.parse(clean);
          let text = '';
          if (isOllama) { text = obj.response || ''; if (obj.done && obj.eval_count) tokenCount = obj.eval_count; }
          else { text = obj.choices?.[0]?.delta?.content || ''; }
          if (text) {
            if (!isOllama) tokenCount++;
            if (ttft === null) ttft = Math.round(performance.now() - t0);
            const out = document.getElementById('ragOutput');
            out.textContent += text; out.scrollTop = out.scrollHeight;
          }
        } catch (_) {}
      }
    }
  } catch (e) {
    clearInterval(ticker);
    setStatus('ragStatus', 'error: ' + e.message, 'err');
    document.getElementById('ragRunBtn').disabled = false;
    return;
  }

  clearInterval(ticker);
  const elapsed = (performance.now() - t0) / 1000;
  const tps = (tokenCount / elapsed).toFixed(1);
  document.getElementById('ragTps').textContent = tps;
  document.getElementById('ragTps').className = 'v done';
  document.getElementById('ragTtft').textContent = ttft !== null ? ttft : '—';
  document.getElementById('ragTok').textContent = tokenCount;
  setStatus('ragStatus', `done — ${tps} t/s · ${ctxChars.toLocaleString()} char context · ${elapsed.toFixed(2)}s`, 'done');

  addRun({ model, backend, tps, tokens: tokenCount, elapsed: elapsed.toFixed(2), ts: Date.now(), type: 'rag', file: ragFileName, ctxChars });
  document.getElementById('ragRunBtn').disabled = false;
}

// ── Compare ───────────────────────────────────────────────────
let cmpModels = [];

async function loadModelsCompare() {
  const backend = document.getElementById('cmpBackend').value;
  cmpModels = [];
  try {
    if (backend === 'ollama') { const r = await fetch('http://localhost:11434/api/tags'); const d = await r.json(); cmpModels = (d.models || []).map(m => m.name); }
    else { const r = await fetch('http://localhost:1234/v1/models'); const d = await r.json(); cmpModels = (d.data || []).map(m => m.id); }
  } catch (_) {}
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

  document.getElementById('cmpRunBtn').disabled = true;
  document.getElementById('winnerBar').className = 'winner-bar';
  setStatus('cmpStatus', 'racing…', 'running');
  resetCmpCol('A'); resetCmpCol('B');

  const [resA, resB] = await Promise.all([
    streamModel(base, isOllama, modelA, prompt, maxTokens, 'A'),
    streamModel(base, isOllama, modelB, prompt, maxTokens, 'B')
  ]);

  const winner = resA.tps > resB.tps ? modelA : modelB;
  const diff = Math.abs(resA.tps - resB.tps).toFixed(1);
  const bar = document.getElementById('winnerBar');
  bar.textContent = `🏆 ${winner} wins by ${diff} t/s`;
  bar.className = 'winner-bar show';
  setStatus('cmpStatus', 'done', 'done');
  document.getElementById('cmpRunBtn').disabled = false;
  addRun({ model: modelA + ' vs ' + modelB, backend, tps: Math.max(resA.tps, resB.tps).toFixed(1), tokens: resA.tokens + resB.tokens, elapsed: Math.max(resA.elapsed, resB.elapsed).toFixed(2), ts: Date.now(), type: 'compare' });
}

function resetCmpCol(ab) {
  document.getElementById('cmpTps' + ab).textContent = '—';
  document.getElementById('cmpTps' + ab).className = 'big-tps pending';
  document.getElementById('cmpSub' + ab).textContent = 'waiting';
  document.getElementById('cmpOut' + ab).textContent = '';
}

async function streamModel(base, isOllama, model, prompt, maxTokens, ab) {
  const url = isOllama ? base + '/api/generate' : base + '/v1/chat/completions';
  const body = isOllama
    ? JSON.stringify({ model, prompt, stream: true, options: { num_predict: maxTokens } })
    : JSON.stringify({ model, messages: [{ role: 'user', content: prompt }], stream: true, max_tokens: maxTokens });

  const t0 = performance.now();
  let tokenCount = 0;
  const tpsEl = document.getElementById('cmpTps' + ab);
  const subEl = document.getElementById('cmpSub' + ab);
  const outEl = document.getElementById('cmpOut' + ab);
  tpsEl.className = 'big-tps live';

  const ticker = setInterval(() => {
    const e = (performance.now() - t0) / 1000;
    tpsEl.textContent = (tokenCount / e).toFixed(1);
    subEl.textContent = tokenCount + ' tok · ' + e.toFixed(1) + 's';
  }, 150);

  try {
    const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      const lines = buf.split('\n'); buf = lines.pop();
      for (const line of lines) {
        const clean = line.replace(/^data:\s*/, '').trim();
        if (!clean || clean === '[DONE]') continue;
        try {
          const obj = JSON.parse(clean);
          let text = '';
          if (isOllama) { text = obj.response || ''; if (obj.done && obj.eval_count) tokenCount = obj.eval_count; }
          else { text = obj.choices?.[0]?.delta?.content || ''; }
          if (text) { if (!isOllama) tokenCount++; outEl.textContent += text; outEl.scrollTop = outEl.scrollHeight; }
        } catch (_) {}
      }
    }
  } catch (_) {}

  clearInterval(ticker);
  const elapsed = (performance.now() - t0) / 1000;
  const tps = tokenCount / elapsed;
  tpsEl.textContent = tps.toFixed(1); tpsEl.className = 'big-tps done';
  subEl.textContent = tokenCount + ' tok · ' + elapsed.toFixed(2) + 's';
  return { tps, tokens: tokenCount, elapsed };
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

// ── Init ──────────────────────────────────────────────────────
loadModels();
loadRagModels();
