'use strict';

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));
const el = (tag, props = {}, ...kids) => {
  const n = document.createElement(tag);
  Object.assign(n, props);
  for (const k of kids) n.append(k && k.nodeType ? k : document.createTextNode(k ?? ''));
  return n;
};
const fileUrl = (p) => 'file:///' + String(p).replace(/\\/g, '/');
const unwrap = (r) => {
  if (!r || !r.ok) throw new Error((r && r.error) || '未知錯誤');
  return r.data;
};

const state = {
  settings: {},
  models: { loras: [] },
  characters: [],
  workflows: [],
  selectedChar: null,
  selectedWf: null,
  jobs: [],
  expandedJobId: null,
};

// ---------------- navigation ----------------
$$('.nav-btn').forEach((btn) =>
  btn.addEventListener('click', () => {
    $$('.nav-btn').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    $$('.page').forEach((p) => p.classList.remove('active'));
    $(`#page-${btn.dataset.page}`).classList.add('active');
    if (btn.dataset.page === 'characters') refreshCharacters();
    if (btn.dataset.page === 'workflows') refreshWorkflows();
    if (btn.dataset.page === 'story') refreshStoryPage();
  })
);

// ---------------- settings ----------------
async function loadSettings() {
  state.settings = unwrap(await window.api.getSettings());
  $('#comfyPath').value = state.settings.comfyPath || '';
  $('#comfyUrl').value = state.settings.comfyUrl || '';
  $('#ollamaUrl').value = state.settings.ollamaUrl || '';
  await populateModels(state.settings.ollamaModel);
  $('#outputDir').value = state.settings.outputDir || '';
  $('#defaultNegative').value = state.settings.defaultNegative || '';
  $('#globalExtra').value = state.settings.globalExtraInstructions || '';
  $('#unloadToggle').checked = state.settings.unloadLlmBeforeGenerate !== false;
}

$('#pickComfyPath').addEventListener('click', async () => {
  const p = unwrap(await window.api.pickDir('選擇 ComfyUI 路徑'));
  if (p) $('#comfyPath').value = p;
});
$('#pickOutputDir').addEventListener('click', async () => {
  const p = unwrap(await window.api.pickDir('選擇輸出資料夾'));
  if (p) $('#outputDir').value = p;
});

$('#saveSettings').addEventListener('click', async () => {
  state.settings = unwrap(
    await window.api.saveSettings({
      comfyPath: $('#comfyPath').value.trim(),
      comfyUrl: $('#comfyUrl').value.trim(),
      ollamaUrl: $('#ollamaUrl').value.trim(),
      ollamaModel: $('#ollamaModel').value.trim(),
      outputDir: $('#outputDir').value.trim(),
      defaultNegative: $('#defaultNegative').value,
      globalExtraInstructions: $('#globalExtra').value,
      unloadLlmBeforeGenerate: $('#unloadToggle').checked,
    })
  );
  flash('#settingsSaved', '已儲存', true);
  scanModels();
  updateStatus();
});

$('#testComfy').addEventListener('click', async () => {
  const r = await window.api.testComfy();
  if (r.ok) flash('#comfyTestResult', '連線成功', true);
  else flash('#comfyTestResult', r.error, false);
  updateStatus();
});

// Populate the model dropdown from installed Ollama models; auto-select an
// available one (preferred if present, otherwise the first) and persist it.
async function populateModels(preferred) {
  const sel = $('#ollamaModel');
  const r = await window.api.testOllama();
  sel.innerHTML = '';
  if (!r.ok) {
    sel.append(el('option', { value: preferred || '' }, preferred || '(Ollama 未連線)'));
    sel.value = preferred || '';
    $('#ollamaModels').textContent = 'Ollama 未連線：' + r.error;
    return;
  }
  const models = r.data;
  if (!models.length) {
    sel.append(el('option', { value: '' }, '(尚未下載模型，請用下方下載)'));
    $('#ollamaModels').textContent = '尚未下載任何模型。';
    return;
  }
  models.forEach((m) => sel.append(el('option', { value: m }, m)));
  const chosen = preferred && models.includes(preferred) ? preferred : models[0];
  sel.value = chosen;
  $('#ollamaModels').textContent = '可用模型: ' + models.join(', ');
  if (chosen !== state.settings.ollamaModel) {
    state.settings = unwrap(await window.api.saveSettings({ ollamaModel: chosen }));
  }
}

$('#testOllama').addEventListener('click', async () => {
  await populateModels($('#ollamaModel').value || state.settings.ollamaModel);
  updateStatus();
});

// Persist the model choice immediately when the dropdown changes (no need to hit "儲存設定").
$('#ollamaModel').addEventListener('change', async () => {
  state.settings = unwrap(await window.api.saveSettings({ ollamaModel: $('#ollamaModel').value }));
  flash('#settingsSaved', '已記住模型：' + $('#ollamaModel').value, true);
});

// ---- model download (Ollama pull) ----
const gb = (n) => (n / 1e9).toFixed(2) + 'GB';
$('#btnPull').addEventListener('click', async () => {
  const name = $('#pullName').value.trim() || $('#ollamaModel').value.trim();
  if (!name) return flash('#pullStatus', '請輸入模型 tag', false);
  $('#pullProgressWrap').style.display = 'block';
  $('#pullBar').style.width = '0%';
  $('#btnCancelPull').style.display = 'inline-block';
  $('#btnPull').disabled = true;
  $('#pullStatus').textContent = '開始下載 ' + name + ' …';
  const r = await window.api.pullModel(name);
  $('#btnPull').disabled = false;
  $('#btnCancelPull').style.display = 'none';
  if (!r.ok) {
    $('#pullStatus').textContent = '✗ ' + r.error;
    return;
  }
  $('#pullBar').style.width = '100%';
  $('#pullStatus').textContent = '✓ 下載完成：' + name;
  await populateModels(name); // auto-select the freshly pulled model
  updateStatus();
});
$('#btnCancelPull').addEventListener('click', () => window.api.cancelPull());

$('#btnUnload').addEventListener('click', async () => {
  $('#unloadResult').textContent = '卸載中…';
  $('#unloadResult').className = 'result';
  const r = await window.api.unloadModel();
  if (r.ok && r.data.ok) flash('#unloadResult', '已卸載，VRAM 已釋放', true);
  else flash('#unloadResult', '卸載失敗（模型可能本來就沒載入）', false);
});
window.api.onPullProgress((d) => {
  let pct = 0;
  if (d.total && d.completed) pct = Math.round((d.completed / d.total) * 100);
  if (pct) $('#pullBar').style.width = pct + '%';
  let txt = d.status || '';
  if (d.total) txt += ` — ${d.completed ? gb(d.completed) : '0GB'} / ${gb(d.total)} (${pct}%)`;
  $('#pullStatus').textContent = txt;
});

async function updateStatus() {
  const c = await window.api.testComfy();
  setDot('#comfy-dot', '#comfy-status', c.ok, c.ok ? 'ComfyUI 已連線' : 'ComfyUI 未連線');
  const o = await window.api.testOllama();
  setDot('#ollama-dot', '#ollama-status', o.ok, o.ok ? 'Ollama 已連線' : 'Ollama 未連線');
  const hint = $('#ollamaInstallHint');
  if (hint) hint.style.display = o.ok ? 'none' : 'block';
}

// external install links
$('#lnkInstallOllama').addEventListener('click', (e) => {
  e.preventDefault();
  window.api.openExternal('https://ollama.com/download');
});
$('#lnkOllamaDocs').addEventListener('click', (e) => {
  e.preventDefault();
  window.api.openExternal('https://github.com/ollama/ollama/blob/main/README.md#quickstart');
});
function setDot(dotSel, txtSel, ok, txt) {
  const d = $(dotSel);
  d.classList.toggle('ok', ok);
  d.classList.toggle('bad', !ok);
  $(txtSel).textContent = txt;
}

async function scanModels() {
  try {
    state.models = unwrap(await window.api.scanModels());
  } catch (e) {
    state.models = { loras: [] };
  }
}

function flash(sel, msg, ok) {
  const n = $(sel);
  n.textContent = msg;
  n.className = 'result ' + (ok ? 'ok' : 'bad');
  if (msg) setTimeout(() => (n.textContent = ''), 4000);
}

// ---------------- characters ----------------
async function refreshCharacters() {
  await scanModels();
  state.characters = unwrap(await window.api.listCharacters());
  const list = $('#characterList');
  list.innerHTML = '';
  state.characters.forEach((c) => {
    const item = el('div', { className: 'item' + (state.selectedChar === c.id ? ' active' : '') });
    item.append(el('div', {}, c.name || '(未命名)'));
    item.append(el('div', { className: 'sub' }, c.loraName || '無 LoRA'));
    item.addEventListener('click', () => editCharacter(c.id));
    list.append(item);
  });
}

function fillLoraSelect(sel, value) {
  sel.innerHTML = '';
  sel.append(el('option', { value: '' }, '(不使用 LoRA)'));
  state.models.loras.forEach((l) => sel.append(el('option', { value: l }, l)));
  if (value && !state.models.loras.includes(value)) sel.append(el('option', { value }, value + ' (找不到檔案)'));
  sel.value = value || '';
}

function editCharacter(id) {
  state.selectedChar = id;
  const c = state.characters.find((x) => x.id === id) || {};
  $('#characterForm').style.display = 'block';
  $('#ch-name').value = c.name || '';
  fillLoraSelect($('#ch-lora'), c.loraName);
  $('#ch-sm').value = c.strengthModel ?? 1.0;
  $('#ch-sc').value = c.strengthClip ?? 1.0;
  $('#ch-trigger').value = c.triggerWords || '';
  $('#ch-appearance').value = c.appearance || '';
  $('#ch-defaultOutfit').value = c.defaultOutfit || '';
  $('#ch-negative').value = c.negative || '';
  refreshCharacters();
}

$('#newCharacter').addEventListener('click', () => {
  state.selectedChar = null;
  $('#characterForm').style.display = 'block';
  $('#ch-name').value = '';
  fillLoraSelect($('#ch-lora'), '');
  $('#ch-sm').value = 1.0;
  $('#ch-sc').value = 1.0;
  $('#ch-trigger').value = '';
  $('#ch-appearance').value = '';
  $('#ch-defaultOutfit').value = '';
  $('#ch-negative').value = '';
});

$('#saveCharacter').addEventListener('click', async () => {
  const c = {
    id: state.selectedChar || undefined,
    name: $('#ch-name').value.trim(),
    loraName: $('#ch-lora').value,
    strengthModel: parseFloat($('#ch-sm').value),
    strengthClip: parseFloat($('#ch-sc').value),
    triggerWords: $('#ch-trigger').value.trim(),
    appearance: $('#ch-appearance').value.trim(),
    defaultOutfit: $('#ch-defaultOutfit').value.trim(),
    negative: $('#ch-negative').value.trim(),
  };
  if (!c.name) return flash('#characterSaved', '請輸入角色名稱', false);
  const saved = unwrap(await window.api.saveCharacter(c));
  state.selectedChar = saved.id;
  await refreshCharacters();
  flash('#characterSaved', '已儲存', true);
});

$('#deleteCharacter').addEventListener('click', async () => {
  if (!state.selectedChar) return;
  unwrap(await window.api.deleteCharacter(state.selectedChar));
  state.selectedChar = null;
  $('#characterForm').style.display = 'none';
  refreshCharacters();
});

// ---------------- workflows ----------------
async function refreshWorkflows() {
  state.workflows = unwrap(await window.api.listWorkflows());
  const list = $('#workflowList');
  list.innerHTML = '';
  state.workflows.forEach((w) => {
    const item = el('div', { className: 'item' + (state.selectedWf === w.id ? ' active' : '') });
    item.append(el('div', {}, w.name));
    const m = w.mapping || {};
    item.append(el('div', { className: 'sub' }, m.positiveNodeId ? `pos→#${m.positiveNodeId}` : '未對應'));
    item.addEventListener('click', () => selectWorkflow(w.id));
    list.append(item);
  });
}

$('#importWorkflow').addEventListener('click', async () => {
  const f = await window.api.pickFile('選擇 API 格式 workflow JSON');
  if (!f.ok) return flash('#importResult', f.error, false);
  if (!f.data) return;
  const r = await window.api.importWorkflow(f.data);
  if (!r.ok) return flash('#importResult', r.error, false);
  flash('#importResult', '匯入成功：' + r.data.name, true);
  await refreshWorkflows();
  selectWorkflow(r.data.id);
});

let currentNodes = [];
let currentMapping = {};
let currentOverrides = [];

async function selectWorkflow(id) {
  state.selectedWf = id;
  await refreshWorkflows();
  const wf = unwrap(await window.api.getWorkflow(id));
  currentMapping = wf.mapping || {};
  currentOverrides = (currentMapping.overrides || []).map((o) => ({ ...o }));
  currentNodes = unwrap(await window.api.workflowNodes(id));
  $('#workflowForm').style.display = 'block';
  $('#wf-name').textContent = wf.name;
  renderMappingSelects();
}

function nodeOptions(filterFn) {
  return currentNodes
    .filter(filterFn)
    .map((n) => {
      const label = `#${n.id} ${n.classType}${n.title ? ' · ' + n.title : ''}${n.textPreview ? ' · "' + n.textPreview + '"' : ''}`;
      return el('option', { value: n.id }, label);
    });
}

function renderMappingSelects() {
  const pos = $('#wf-positive');
  const neg = $('#wf-negative');
  const seed = $('#wf-seed');
  [pos, neg].forEach((s) => {
    s.innerHTML = '';
    s.append(el('option', { value: '' }, '(無)'));
    nodeOptions((n) => n.isTextEncode || n.textFields.length).forEach((o) => s.append(o));
  });
  seed.innerHTML = '';
  seed.append(el('option', { value: '' }, '(無)'));
  nodeOptions(() => true).forEach((o) => seed.append(o));

  pos.value = currentMapping.positiveNodeId || '';
  neg.value = currentMapping.negativeNodeId || '';
  seed.value = (currentMapping.seedNode && currentMapping.seedNode.id) || '';

  const lora = currentMapping.lora || {};
  let txt;
  if (lora.mode === 'existing' && lora.kind === 'power')
    txt = `偵測到 Power Lora Loader #${lora.nodeId} → 生成時會把角色 LoRA 以「新插槽」加上去（保留既有 LoRA）。`;
  else if (lora.mode === 'existing') txt = `沿用既有 LoRA 節點 #${lora.nodeId}（生成時換成角色的 LoRA）。`;
  else if (lora.mode === 'insert') txt = '此 workflow 主鏈沒偵測到 LoRA 節點 → 生成時會自動插入一個 LoraLoader 套用角色 LoRA。';
  else txt = 'LoRA 對應未知。';
  $('#wf-lora-info').textContent = txt;
  renderOverrides();
}

function renderOverrides() {
  const box = $('#wf-overrides');
  box.innerHTML = '';
  currentOverrides.forEach((ov, idx) => {
    const row = el('div', { className: 'ov-row' });
    const nodeSel = el('select', {});
    nodeSel.append(el('option', { value: '' }, '(選節點)'));
    currentNodes.forEach((n) =>
      nodeSel.append(el('option', { value: n.id }, `#${n.id} ${n.classType}${n.title ? ' · ' + n.title : ''}`))
    );
    nodeSel.value = ov.nodeId || '';
    const inputSel = el('select', {});
    const valInput = el('input', { type: 'text', value: ov.value != null ? String(ov.value) : '', placeholder: '新值' });
    const fillInputs = () => {
      inputSel.innerHTML = '';
      inputSel.append(el('option', { value: '' }, '(選參數)'));
      const node = currentNodes.find((n) => n.id === nodeSel.value);
      (node ? node.widgets || [] : []).forEach((w) =>
        inputSel.append(el('option', { value: w.name }, `${w.name} = ${String(w.value).slice(0, 24)}`))
      );
      inputSel.value = ov.input || '';
    };
    fillInputs();
    nodeSel.addEventListener('change', () => {
      ov.nodeId = nodeSel.value;
      ov.input = '';
      fillInputs();
    });
    inputSel.addEventListener('change', () => {
      ov.input = inputSel.value;
      const node = currentNodes.find((n) => n.id === nodeSel.value);
      const w = node && (node.widgets || []).find((x) => x.name === inputSel.value);
      if (w && !valInput.value) {
        valInput.value = String(w.value);
        ov.value = valInput.value;
      }
    });
    valInput.addEventListener('input', () => (ov.value = valInput.value));
    const rm = el('button', { className: 'danger' }, '✕');
    rm.addEventListener('click', () => {
      currentOverrides.splice(idx, 1);
      renderOverrides();
    });
    row.append(nodeSel, inputSel, valInput, rm);
    box.append(row);
  });
}

$('#addOverride').addEventListener('click', () => {
  currentOverrides.push({ nodeId: '', input: '', value: '' });
  renderOverrides();
});

$('#reDetect').addEventListener('click', async () => {
  const m = unwrap(await window.api.autodetectWorkflow(state.selectedWf));
  currentMapping = m;
  renderMappingSelects();
  flash('#mappingSaved', '已重新偵測', true);
});

$('#saveMapping').addEventListener('click', async () => {
  const seedId = $('#wf-seed').value;
  const seedNode = seedId
    ? currentMapping.seedNode && currentMapping.seedNode.id === seedId
      ? currentMapping.seedNode
      : { id: seedId, field: 'seed' }
    : null;
  const mapping = {
    ...currentMapping,
    positiveNodeId: $('#wf-positive').value || null,
    negativeNodeId: $('#wf-negative').value || null,
    seedNode,
    overrides: currentOverrides.filter((o) => o.nodeId && o.input),
  };
  unwrap(await window.api.updateWorkflowMapping(state.selectedWf, mapping));
  currentMapping = mapping;
  flash('#mappingSaved', '已儲存對應', true);
  refreshWorkflows();
});

$('#deleteWorkflow').addEventListener('click', async () => {
  if (!state.selectedWf) return;
  unwrap(await window.api.deleteWorkflow(state.selectedWf));
  state.selectedWf = null;
  $('#workflowForm').style.display = 'none';
  refreshWorkflows();
});

// ---------------- story / generate (multiple saved "scene-set" jobs) ----------------
async function refreshStoryPage() {
  state.characters = unwrap(await window.api.listCharacters());
  state.workflows = unwrap(await window.api.listWorkflows());
  fillCharWfSelects();
  state.jobs = unwrap(await window.api.listProjects());
  renderJobs();
}

function fillCharWfSelects() {
  const cs = $('#st-character');
  cs.innerHTML = '';
  cs.append(el('option', { value: '' }, '(不綁角色)'));
  state.characters.forEach((c) => cs.append(el('option', { value: c.id }, c.name)));
  const ws = $('#st-workflow');
  ws.innerHTML = '';
  state.workflows.forEach((w) => ws.append(el('option', { value: w.id }, w.name)));
}

const charById = (id) => state.characters.find((c) => c.id === id) || null;
const wfById = (id) => state.workflows.find((w) => w.id === id) || null;

// --- story streaming status (shared by "new" and "regenerate") ---
let storyTimer = null;
let storyStart = 0;
let storyChars = 0;
let storyFirstToken = false;

function updateStoryStatus() {
  const sec = ((performance.now() - storyStart) / 1000).toFixed(0);
  const st = $('#storyStatus');
  if (!storyFirstToken) st.textContent = `⏳ 等待 LLM 回應中… ${sec}s（第一次需把模型載入 VRAM，約 30~60 秒）`;
  else st.textContent = `✍️ LLM 產生中… ${sec}s，已接收 ${storyChars} 字`;
}
function startStoryStatus(label) {
  storyStart = performance.now();
  storyChars = 0;
  storyFirstToken = false;
  $('#storyStatus').style.display = 'block';
  $('#storyStatus').textContent = '⏳ 正在啟動 LLM… ' + (label || '');
  $('#storyStream').style.display = 'block';
  $('#storyStream').textContent = '';
  $('#cancelStory').style.display = 'inline-block';
  storyTimer = setInterval(updateStoryStatus, 500);
}
function stopStoryStatus(msg) {
  if (storyTimer) {
    clearInterval(storyTimer);
    storyTimer = null;
  }
  $('#cancelStory').style.display = 'none';
  $('#storyStatus').textContent = msg;
}
$('#cancelStory').addEventListener('click', () => {
  $('#cancelStory').disabled = true;
  window.api.cancelStory().finally(() => ($('#cancelStory').disabled = false));
});
window.api.onStoryProgress((d) => {
  if (!storyFirstToken) storyFirstToken = true;
  storyChars += (d.text || '').length;
  const s = $('#storyStream');
  s.textContent += d.text || '';
  s.scrollTop = s.scrollHeight;
});

// --- create a NEW scene-set job (does not overwrite previous ones) ---
$('#genStory').addEventListener('click', async () => {
  const premise = $('#st-premise').value.trim();
  if (!premise) return alert('請先輸入故事訴求');
  const workflowId = $('#st-workflow').value || '';
  if (!workflowId) return alert('請先選一個 workflow');
  const characterId = $('#st-character').value || '';
  const sceneCount = parseInt($('#st-scenes').value, 10);
  const perScene = parseInt($('#st-per').value, 10);
  const allowCompanion = $('#st-companion').checked;
  const autoScenes = $('#st-auto').checked;
  const useGlobalExtra = $('#st-useExtra').checked;

  const btn = $('#genStory');
  btn.disabled = true;
  btn.textContent = '產生中…';
  startStoryStatus('（新場景組）');
  const r = await window.api.generateStory({ premise, sceneCount, perScene, character: charById(characterId), allowCompanion, autoScenes, useGlobalExtra });
  btn.disabled = false;
  btn.textContent = '＋ 產生新場景組';
  const sec = ((performance.now() - storyStart) / 1000).toFixed(0);
  if (!r.ok) return stopStoryStatus('✗ 失敗（' + sec + 's）：' + r.error);
  stopStoryStatus(`✓ 完成：${r.data.length} 場景，耗時 ${sec}s`);

  const job = unwrap(
    await window.api.saveProject({
      name: premise.slice(0, 40),
      premise,
      characterId,
      workflowId,
      sceneCount,
      perScene,
      allowCompanion,
      autoScenes,
      useGlobalExtra,
      scenes: r.data,
      status: 'draft',
    })
  );
  state.expandedJobId = job.id;
  await refreshStoryPage();
});

// --- regenerate prompts for an existing job (keeps the job, replaces its scenes) ---
async function regenJob(id) {
  const job = state.jobs.find((j) => j.id === id);
  if (!job) return;
  startStoryStatus(`（重新生成：${job.name}）`);
  const r = await window.api.generateStory({
    premise: job.premise,
    sceneCount: job.sceneCount,
    perScene: job.perScene,
    character: charById(job.characterId),
    allowCompanion: job.allowCompanion,
    autoScenes: job.autoScenes,
    useGlobalExtra: job.useGlobalExtra,
  });
  const sec = ((performance.now() - storyStart) / 1000).toFixed(0);
  if (!r.ok) return stopStoryStatus('✗ 失敗（' + sec + 's）：' + r.error);
  stopStoryStatus(`✓ 重新生成完成：${r.data.length} 場景，耗時 ${sec}s`);
  job.scenes = r.data;
  job.status = 'draft';
  await window.api.saveProject(job);
  state.expandedJobId = id;
  await refreshStoryPage();
}

async function delJob(id) {
  if (!confirm('確定刪除這個場景組？')) return;
  await window.api.deleteProject(id);
  if (state.expandedJobId === id) state.expandedJobId = null;
  await refreshStoryPage();
}

function renderJobs() {
  const list = $('#jobList');
  list.innerHTML = '';
  if (!state.jobs.length) {
    list.append(el('div', { className: 'hint' }, '還沒有場景組。在上面輸入故事訴求，按「＋ 產生新場景組」。'));
    return;
  }
  [...state.jobs].reverse().forEach((job) => {
    const wrap = el('div', { className: 'job' });
    const head = el('div', { className: 'job-head' });
    head.append(el('span', { className: 'badge' }, `${job.scenes ? job.scenes.length : 0} 場`));
    head.append(el('strong', { className: 'grow' }, job.name || '(未命名)'));
    const statusTxt = { draft: '待生成', generating: '生成中', done: '已完成' }[job.status] || '';
    head.append(el('span', { className: 'jstatus ' + (job.status || '') }, statusTxt));
    head.addEventListener('click', () => {
      state.expandedJobId = state.expandedJobId === job.id ? null : job.id;
      renderJobs();
    });
    wrap.append(head);

    const ch = charById(job.characterId);
    const wf = wfById(job.workflowId);
    wrap.append(
      el('div', { className: 'job-sub' }, `${ch ? ch.name : '無角色'} · ${wf ? wf.name : '⚠ workflow 已不存在'} · 每場 ${job.perScene} 張`)
    );

    if (state.expandedJobId === job.id) {
      // editable job parameters: premise / scene count / images per scene
      const edit = el('div', { className: 'job-edit' });
      edit.append(el('label', {}, '原始情境（改完按「重新生成 prompt」套用）'));
      const pTa = el('textarea', { rows: 2, value: job.premise || '' });
      pTa.addEventListener('change', async () => {
        job.premise = pTa.value;
        await window.api.saveProject(job);
      });
      edit.append(pTa);
      const exRow = el('label', { className: 'checkrow' });
      const exCb = el('input', { type: 'checkbox' });
      exCb.checked = job.useGlobalExtra !== false;
      exCb.addEventListener('change', async () => {
        job.useGlobalExtra = exCb.checked;
        await window.api.saveProject(job);
      });
      exRow.append(exCb, document.createTextNode(' 套用設定頁的「全域額外指令」'));
      edit.append(exRow);
      const nums = el('div', { className: 'row' });
      const d1 = el('div');
      d1.append(el('label', {}, '場景數'));
      const scIn = el('input', { type: 'number', min: 1, max: 40, value: job.sceneCount, style: 'max-width:110px' });
      scIn.addEventListener('change', async () => {
        job.sceneCount = Math.max(1, parseInt(scIn.value, 10) || 1);
        await window.api.saveProject(job);
      });
      d1.append(scIn);
      const d2 = el('div');
      d2.append(el('label', {}, '每場景張數'));
      const psIn = el('input', { type: 'number', min: 1, max: 20, value: job.perScene, style: 'max-width:110px' });
      psIn.addEventListener('change', async () => {
        job.perScene = Math.max(1, parseInt(psIn.value, 10) || 1);
        await window.api.saveProject(job);
        renderJobs(); // refresh the "每場 N 張" line
      });
      d2.append(psIn);
      nums.append(d1, d2);
      edit.append(nums);
      const autoRow = el('label', { className: 'checkrow' });
      const autoCb = el('input', { type: 'checkbox' });
      autoCb.checked = !!job.autoScenes;
      autoCb.addEventListener('change', async () => {
        job.autoScenes = autoCb.checked;
        await window.api.saveProject(job);
      });
      autoRow.append(autoCb, document.createTextNode(' 自動決定場景數（上限＝上面「場景數」，改完按「重新生成 prompt」套用）'));
      edit.append(autoRow);
      const compRow = el('label', { className: 'checkrow' });
      const compCb = el('input', { type: 'checkbox' });
      compCb.checked = !!job.allowCompanion;
      compCb.addEventListener('change', async () => {
        job.allowCompanion = compCb.checked;
        await window.api.saveProject(job);
      });
      compRow.append(compCb, document.createTextNode(' 允許雙人 / 對手戲（改完按「重新生成 prompt」套用）'));
      edit.append(compRow);
      wrap.append(edit);

      const actions = el('div', { className: 'row' });
      const bRegen = el('button', {}, '重新生成 prompt');
      bRegen.addEventListener('click', () => regenJob(job.id));
      const bGen = el('button', { className: 'primary' }, '開始生成圖片');
      bGen.addEventListener('click', () => genJobImages(job.id));
      const bDel = el('button', { className: 'danger' }, '刪除');
      bDel.addEventListener('click', () => delJob(job.id));
      actions.append(bRegen, bGen, bDel);
      wrap.append(actions);

      const scenes = el('div', { className: 'scenes' });
      scenes.append(
        el('div', { className: 'job-sub', style: 'padding:0 0 4px' }, '每段 prompt：上半 = 角色固定識別，空一行後 = 本場景情境（可直接編輯，存檔自動）')
      );
      (job.scenes || []).forEach((s, i) => {
        const sc = el('div', { className: 'scene' });
        const sh = el('div', { className: 'scene-head' });
        sh.append(el('span', { className: 'badge' }, '場景 ' + (i + 1)));
        sh.append(el('strong', {}, s.title || ''));
        sc.append(sh);
        if (s.continuity_note) sc.append(el('div', { className: 'meta' }, '銜接：' + s.continuity_note));
        sc.append(el('div', { className: 'meta' }, `衣裝：${s.outfit || '-'}　動作：${s.action || '-'}`));
        if (s.framing || s.angle) sc.append(el('div', { className: 'meta' }, `景別：${s.framing || '-'}　角度：${s.angle || '-'}`));
        const ta = el('textarea', { rows: 6, value: s.positive_prompt || '' });
        ta.addEventListener('change', async () => {
          job.scenes[i].positive_prompt = ta.value;
          await window.api.saveProject(job);
        });
        sc.append(ta);
        scenes.append(sc);
      });
      wrap.append(scenes);
    }
    list.append(wrap);
  });
}

// --- image generation for a chosen job ---
let genBusy = false;
async function genJobImages(id) {
  if (genBusy) return alert('已有一個場景組在生成中，請等它完成或取消');
  const job = state.jobs.find((j) => j.id === id);
  if (!job) return;
  if (!job.workflowId || !wfById(job.workflowId)) return alert('這個場景組綁定的 workflow 已不存在');
  if (!job.scenes || !job.scenes.length) return alert('沒有場景可生成');

  genBusy = true;
  $('#genProgress').style.display = 'block';
  $('#genTitle').textContent = '生成進度 — ' + job.name;
  $('#gallery').innerHTML = '';
  $('#genLog').textContent = '';
  $('#genBar').style.width = '0%';
  $('#genCounter').textContent = '';
  $('#cancelGen').style.display = 'inline-block';
  job.status = 'generating';
  await window.api.saveProject(job);
  renderJobs();

  const r = await window.api.runGeneration({
    projectName: job.name,
    workflowId: job.workflowId,
    character: charById(job.characterId),
    scenes: job.scenes,
    perScene: job.perScene,
  });

  $('#cancelGen').style.display = 'none';
  if (!r.ok) {
    logGen('[錯誤] ' + r.error);
    job.status = 'draft';
  } else {
    logGen(`完成：共 ${r.data.count} 張，輸出於 ${r.data.outputDir}${r.data.canceled ? '（已取消）' : ''}`);
    job.status = r.data.canceled ? 'draft' : 'done';
    job.outputDir = r.data.outputDir;
  }
  await window.api.saveProject(job);
  genBusy = false;
  renderJobs();
}

$('#cancelGen').addEventListener('click', () => window.api.cancelGeneration());

// reflect auto-scene mode in the count field's label
$('#st-auto').addEventListener('change', () => {
  $('#st-scenes-label').textContent = $('#st-auto').checked ? '場景數上限' : '場景數';
});

window.api.onGenerateProgress((d) => {
  if (d.total) {
    $('#genCounter').textContent = `${d.done}/${d.total}`;
    $('#genBar').style.width = Math.round((d.done / d.total) * 100) + '%';
  }
  if (d.phase === 'unload') logGen('已卸載 LLM 釋放 VRAM，準備跑圖…');
  if (d.phase === 'queue') logGen(`場景 ${d.scene} 第 ${d.image} 張：排隊中…`);
  if (d.phase === 'done') {
    logGen(`場景 ${d.scene} 第 ${d.image} 張：完成 (${d.saved} 圖)`);
    (d.files || []).forEach((f) => $('#gallery').append(el('img', { src: fileUrl(f), loading: 'lazy' })));
  }
});

function logGen(msg) {
  const log = $('#genLog');
  log.textContent += msg + '\n';
  log.scrollTop = log.scrollHeight;
}

// ---------------- boot ----------------
(async function init() {
  await loadSettings();
  await scanModels();
  updateStatus();
})();
