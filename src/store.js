'use strict';

const path = require('path');
const fs = require('fs');

let DATA_DIR = null;
let WF_DIR = null;

const DEFAULT_SETTINGS = {
  comfyPath: '',
  comfyUrl: 'http://127.0.0.1:8188',
  ollamaUrl: 'http://127.0.0.1:11434',
  ollamaModel: 'qwen3.6:35b-a3b',
  outputDir: '', // filled to <root>/output on first init if empty
  unloadLlmBeforeGenerate: true, // free VRAM by unloading the Ollama model before image generation
  defaultNegative:
    'worst quality, low quality, bad quality, lowres, jpeg artifacts, bad anatomy, ' +
    'bad hands, extra fingers, missing fingers, watermark, signature, text',
  globalExtraInstructions: '', // shared extra LLM instructions; jobs opt in via a checkbox
};

function init(dataDir) {
  DATA_DIR = dataDir;
  WF_DIR = path.join(DATA_DIR, 'workflows');
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.mkdirSync(WF_DIR, { recursive: true });
  // make sure base files exist
  if (!fs.existsSync(file('settings.json'))) {
    const s = { ...DEFAULT_SETTINGS, outputDir: path.join(path.dirname(DATA_DIR), 'output') };
    writeJson('settings.json', s);
  }
  for (const f of ['characters.json', 'workflows.json', 'projects.json']) {
    if (!fs.existsSync(file(f))) writeJson(f, []);
  }
}

function file(name) {
  return path.join(DATA_DIR, name);
}

function readJson(name, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file(name), 'utf-8'));
  } catch (e) {
    return fallback;
  }
}

function writeJson(name, obj) {
  fs.writeFileSync(file(name), JSON.stringify(obj, null, 2), 'utf-8');
}

function uid(prefix) {
  return `${prefix}_${Math.floor(Math.random() * 1e9).toString(36)}${Date.now().toString(36)}`;
}

function safeName(s) {
  return String(s || '')
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80) || 'untitled';
}

// ---------- settings ----------
function getSettings() {
  return { ...DEFAULT_SETTINGS, ...readJson('settings.json', {}) };
}
function saveSettings(patch) {
  const merged = { ...getSettings(), ...patch };
  writeJson('settings.json', merged);
  return merged;
}

// ---------- characters ----------
function listCharacters() {
  return readJson('characters.json', []);
}
function saveCharacter(c) {
  const list = listCharacters();
  if (c.id) {
    const i = list.findIndex((x) => x.id === c.id);
    if (i >= 0) list[i] = { ...list[i], ...c };
    else list.push(c);
  } else {
    c.id = uid('char');
    list.push(c);
  }
  writeJson('characters.json', list);
  return c;
}
function deleteCharacter(id) {
  writeJson('characters.json', listCharacters().filter((x) => x.id !== id));
  return true;
}

// ---------- workflows ----------
function listWorkflows() {
  // return lightweight records (no big api json)
  return readJson('workflows.json', []).map((w) => ({
    id: w.id,
    name: w.name,
    mapping: w.mapping,
    createdAt: w.createdAt,
  }));
}
function getWorkflow(id) {
  const meta = readJson('workflows.json', []).find((w) => w.id === id);
  if (!meta) return null;
  const api = readJson(path.join('workflows', `${id}.json`), null);
  return { ...meta, api };
}
function addWorkflow({ name, api, mapping }) {
  const list = readJson('workflows.json', []);
  const id = uid('wf');
  const rec = { id, name, mapping, createdAt: new Date().toISOString() };
  list.push(rec);
  writeJson('workflows.json', list);
  fs.writeFileSync(path.join(WF_DIR, `${id}.json`), JSON.stringify(api), 'utf-8');
  return rec;
}
function updateWorkflowMapping(id, mapping) {
  const list = readJson('workflows.json', []);
  const i = list.findIndex((w) => w.id === id);
  if (i < 0) throw new Error('workflow 不存在');
  list[i].mapping = mapping;
  writeJson('workflows.json', list);
  return list[i];
}
function deleteWorkflow(id) {
  writeJson('workflows.json', readJson('workflows.json', []).filter((w) => w.id !== id));
  try {
    fs.unlinkSync(path.join(WF_DIR, `${id}.json`));
  } catch (e) {}
  return true;
}

// ---------- projects ----------
function listProjects() {
  return readJson('projects.json', []);
}
function getProject(id) {
  return listProjects().find((p) => p.id === id) || null;
}
function saveProject(p) {
  const list = listProjects();
  if (p.id) {
    const i = list.findIndex((x) => x.id === p.id);
    if (i >= 0) list[i] = { ...list[i], ...p, updatedAt: new Date().toISOString() };
    else list.push(p);
  } else {
    p.id = uid('proj');
    p.createdAt = new Date().toISOString();
    list.push(p);
  }
  writeJson('projects.json', list);
  return p;
}
function deleteProject(id) {
  writeJson('projects.json', listProjects().filter((x) => x.id !== id));
  return true;
}

module.exports = {
  init,
  safeName,
  getSettings,
  saveSettings,
  listCharacters,
  saveCharacter,
  deleteCharacter,
  listWorkflows,
  getWorkflow,
  addWorkflow,
  updateWorkflowMapping,
  deleteWorkflow,
  listProjects,
  getProject,
  saveProject,
  deleteProject,
};
