'use strict';

const { app, BrowserWindow, ipcMain, dialog, shell } = require('electron');
const path = require('path');
const fs = require('fs');

const store = require('./src/store');
const scanner = require('./src/comfyScanner');
const graph = require('./src/workflowGraph');
const comfy = require('./src/comfyClient');
const llm = require('./src/llmClient');

// All persistent data + imported workflows + generated images live under the app folder on D:.
const ROOT = __dirname;
const DATA_DIR = path.join(ROOT, 'data');
store.init(DATA_DIR);

let mainWindow = null;
let cancelGeneration = false;

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1180,
    height: 820,
    minWidth: 900,
    minHeight: 640,
    title: 'CharFlow',
    show: false, // show only when ready, so we can grab focus reliably
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  mainWindow.removeMenu();
  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));

  // When launched from a hidden launcher (啟動.vbs), the window can appear without
  // OS focus, so inputs ignore clicks until you alt-tab. Force focus on show.
  mainWindow.once('ready-to-show', () => {
    mainWindow.show();
    if (process.platform === 'win32') {
      try {
        app.focus({ steal: true });
      } catch (e) {}
    }
    mainWindow.focus();
    mainWindow.webContents.focus();
  });

  if (process.argv.includes('--dev')) mainWindow.webContents.openDevTools();
}

app.whenReady().then(() => {
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

function send(channel, payload) {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, payload);
}

// ---- helper to wrap handlers so renderer always gets {ok, data|error} ----
function handle(channel, fn) {
  ipcMain.handle(channel, async (_evt, ...args) => {
    try {
      const data = await fn(...args);
      return { ok: true, data };
    } catch (err) {
      console.error(`[${channel}]`, err);
      return { ok: false, error: err && err.message ? err.message : String(err) };
    }
  });
}

// ---------- Settings ----------
handle('settings:get', () => store.getSettings());
handle('settings:save', (patch) => store.saveSettings(patch));

// Open an external URL in the system default browser (only allow http/https).
handle('open:external', async (url) => {
  if (!/^https?:\/\//i.test(url)) throw new Error('只允許 http/https 連結');
  await shell.openExternal(url);
  return true;
});

// ---------- Dialogs ----------
handle('dialog:pickDir', async (title) => {
  const r = await dialog.showOpenDialog(mainWindow, {
    title: title || 'Select folder',
    properties: ['openDirectory'],
  });
  return r.canceled ? null : r.filePaths[0];
});

handle('dialog:pickFile', async (title) => {
  const r = await dialog.showOpenDialog(mainWindow, {
    title: title || 'Select workflow JSON',
    properties: ['openFile'],
    filters: [{ name: 'JSON', extensions: ['json'] }],
  });
  return r.canceled ? null : r.filePaths[0];
});

// ---------- ComfyUI scan / connectivity ----------
handle('comfy:scan', async () => {
  const s = store.getSettings();
  if (!s.comfyPath) throw new Error('尚未設定 ComfyUI 路徑');
  return scanner.scanModels(s.comfyPath);
});

handle('comfy:test', async () => {
  const s = store.getSettings();
  return comfy.testConnection(s.comfyUrl);
});

// ---------- Ollama ----------
handle('ollama:test', async () => {
  const s = store.getSettings();
  return llm.listModels(s.ollamaUrl);
});

let pullAbort = null;
handle('ollama:pull', async (name) => {
  const s = store.getSettings();
  pullAbort = new AbortController();
  try {
    return await llm.pullModel({
      ollamaUrl: s.ollamaUrl,
      name,
      signal: pullAbort.signal,
      onProgress: (d) => send('ollama:pullProgress', d),
    });
  } finally {
    pullAbort = null;
  }
});
handle('ollama:pullCancel', () => {
  if (pullAbort) pullAbort.abort();
  return true;
});

// Manually unload the LLM to free VRAM.
handle('ollama:unload', async () => {
  const s = store.getSettings();
  return llm.unloadModel({ ollamaUrl: s.ollamaUrl, model: s.ollamaModel });
});

// ---------- Workflows ----------
handle('workflow:import', async (filePath) => {
  const raw = fs.readFileSync(filePath, 'utf-8');
  let json;
  try {
    json = JSON.parse(raw);
  } catch (e) {
    throw new Error('檔案不是合法 JSON');
  }
  const fmt = graph.detectFormat(json);
  if (fmt === 'ui') {
    throw new Error(
      '這是 UI 格式的 workflow（含 nodes/links），ComfyUI 的 /prompt 不吃。\n' +
      '請在 ComfyUI 開啟 Dev mode → 選單「Save (API Format)」匯出後再匯入。'
    );
  }
  if (fmt !== 'api') {
    throw new Error('無法辨識的 workflow 格式');
  }
  const mapping = graph.detectMapping(json);
  const name = path.basename(filePath).replace(/\.json$/i, '');
  return store.addWorkflow({ name, api: json, mapping });
});

handle('workflow:list', () => store.listWorkflows());
handle('workflow:get', (id) => store.getWorkflow(id));
handle('workflow:updateMapping', (id, mapping) => store.updateWorkflowMapping(id, mapping));
handle('workflow:delete', (id) => store.deleteWorkflow(id));

// Re-run auto detection on an existing workflow (used by the mapping UI "auto" button).
handle('workflow:autodetect', (id) => {
  const wf = store.getWorkflow(id);
  if (!wf) throw new Error('workflow 不存在');
  return graph.detectMapping(wf.api);
});

// Node list for the mapping UI (so the user can override the auto-detected picks).
handle('workflow:nodes', (id) => {
  const wf = store.getWorkflow(id);
  if (!wf) throw new Error('workflow 不存在');
  return graph.summarizeNodes(wf.api);
});

// ---------- Characters ----------
handle('characters:list', () => store.listCharacters());
handle('characters:save', (c) => store.saveCharacter(c));
handle('characters:delete', (id) => store.deleteCharacter(id));

// ---------- Projects ----------
handle('projects:list', () => store.listProjects());
handle('projects:get', (id) => store.getProject(id));
handle('projects:save', (p) => store.saveProject(p));
handle('projects:delete', (id) => store.deleteProject(id));

// ---------- Story generation (LLM) ----------
let storyAbort = null;
handle('story:generate', async (params) => {
  const s = store.getSettings();
  // Auto-pick an installed model if the configured one is missing.
  const model = await llm.resolveModel(s.ollamaUrl, s.ollamaModel);
  if (model !== s.ollamaModel) store.saveSettings({ ollamaModel: model });
  storyAbort = new AbortController();
  try {
    return await llm.generateScenes({
      ollamaUrl: s.ollamaUrl,
      model,
      premise: params.premise,
      sceneCount: params.sceneCount,
      perScene: params.perScene,
      character: params.character,
      allowCompanion: params.allowCompanion,
      autoScenes: params.autoScenes,
      extraInstructions: params.useGlobalExtra ? s.globalExtraInstructions || '' : '',
      onProgress: (chunk) => send('story:progress', chunk),
      signal: storyAbort.signal,
    });
  } finally {
    storyAbort = null;
  }
});

handle('story:cancel', () => {
  if (storyAbort) storyAbort.abort();
  return true;
});

// ---------- Image generation (ComfyUI batch) ----------
handle('generate:cancel', () => {
  cancelGeneration = true;
  // also stop the image ComfyUI is currently rendering
  const s = store.getSettings();
  comfy.interrupt(s.comfyUrl);
  return true;
});

handle('generate:run', async (params) => {
  cancelGeneration = false;
  const s = store.getSettings();
  const wf = store.getWorkflow(params.workflowId);
  if (!wf) throw new Error('找不到綁定的 workflow');
  const character = params.character;
  const scenes = params.scenes;
  const perScene = Math.max(1, parseInt(params.perScene, 10) || 1);
  const negative = (character && character.negative) || s.defaultNegative || '';

  // Free VRAM: unload the LLM before handing the GPU to ComfyUI (sequential pipeline).
  if (s.unloadLlmBeforeGenerate !== false) {
    send('generate:progress', { phase: 'unload' });
    await llm.unloadModel({ ollamaUrl: s.ollamaUrl, model: s.ollamaModel });
  }

  const outBase = path.join(s.outputDir || path.join(ROOT, 'output'), store.safeName(params.projectName || 'project'));
  fs.mkdirSync(outBase, { recursive: true });

  const total = scenes.length * perScene;
  let done = 0;
  const results = [];

  for (let si = 0; si < scenes.length; si++) {
    if (cancelGeneration) break;
    const scene = scenes[si];
    const sceneDir = path.join(outBase, store.safeName(`${String(si + 1).padStart(2, '0')}_${scene.title || 'scene'}`));
    fs.mkdirSync(sceneDir, { recursive: true });

    // scene.positive_prompt already contains the character's fixed tags + a blank
    // line + the scene tags (built when scenes were generated / shown in the editor),
    // so we send it verbatim — what you see in the editor is what gets generated.
    const positive = scene.positive_prompt || '';

    for (let i = 0; i < perScene; i++) {
      if (cancelGeneration) break;
      const seed = Math.floor(Math.random() * 1_000_000_000_000_000);
      const apiPrompt = graph.buildPrompt(wf.api, wf.mapping, {
        positive,
        negative,
        seed,
        lora: character
          ? {
              name: character.loraName,
              strengthModel: character.strengthModel,
              strengthClip: character.strengthClip,
            }
          : null,
      });

      send('generate:progress', { phase: 'queue', scene: si + 1, image: i + 1, done, total });
      const promptId = await comfy.queuePrompt(s.comfyUrl, apiPrompt);
      const outputs = await comfy.waitForPrompt(s.comfyUrl, promptId, () => cancelGeneration);
      const images = comfy.collectImages(outputs);

      let saved = 0;
      const savedFiles = [];
      for (const img of images) {
        const buf = await comfy.fetchImage(s.comfyUrl, img);
        const ext = (img.filename.split('.').pop() || 'png').toLowerCase();
        const fname = `${String(i + 1).padStart(2, '0')}_${saved}_${seed}.${ext}`;
        const dest = path.join(sceneDir, fname);
        fs.writeFileSync(dest, buf);
        results.push({ scene: si + 1, file: dest });
        savedFiles.push(dest);
        saved++;
      }
      done++;
      send('generate:progress', { phase: 'done', scene: si + 1, image: i + 1, done, total, saved, dir: sceneDir, files: savedFiles });
    }
  }

  return { outputDir: outBase, count: results.length, canceled: cancelGeneration, results };
});
