'use strict';

const { contextBridge, ipcRenderer } = require('electron');

function invoke(channel, ...args) {
  return ipcRenderer.invoke(channel, ...args);
}

contextBridge.exposeInMainWorld('api', {
  // settings
  getSettings: () => invoke('settings:get'),
  saveSettings: (patch) => invoke('settings:save', patch),

  // misc
  openExternal: (url) => invoke('open:external', url),

  // dialogs
  pickDir: (title) => invoke('dialog:pickDir', title),
  pickFile: (title) => invoke('dialog:pickFile', title),

  // comfy
  scanModels: () => invoke('comfy:scan'),
  testComfy: () => invoke('comfy:test'),

  // ollama
  testOllama: () => invoke('ollama:test'),
  pullModel: (name) => invoke('ollama:pull', name),
  cancelPull: () => invoke('ollama:pullCancel'),
  unloadModel: () => invoke('ollama:unload'),
  onPullProgress: (cb) => ipcRenderer.on('ollama:pullProgress', (_e, d) => cb(d)),

  // workflows
  importWorkflow: (filePath) => invoke('workflow:import', filePath),
  listWorkflows: () => invoke('workflow:list'),
  getWorkflow: (id) => invoke('workflow:get', id),
  updateWorkflowMapping: (id, mapping) => invoke('workflow:updateMapping', id, mapping),
  deleteWorkflow: (id) => invoke('workflow:delete', id),
  autodetectWorkflow: (id) => invoke('workflow:autodetect', id),
  workflowNodes: (id) => invoke('workflow:nodes', id),

  // characters
  listCharacters: () => invoke('characters:list'),
  saveCharacter: (c) => invoke('characters:save', c),
  deleteCharacter: (id) => invoke('characters:delete', id),

  // projects
  listProjects: () => invoke('projects:list'),
  getProject: (id) => invoke('projects:get', id),
  saveProject: (p) => invoke('projects:save', p),
  deleteProject: (id) => invoke('projects:delete', id),

  // story + generation
  generateStory: (params) => invoke('story:generate', params),
  cancelStory: () => invoke('story:cancel'),
  runGeneration: (params) => invoke('generate:run', params),
  cancelGeneration: () => invoke('generate:cancel'),

  // events
  onStoryProgress: (cb) => ipcRenderer.on('story:progress', (_e, d) => cb(d)),
  onGenerateProgress: (cb) => ipcRenderer.on('generate:progress', (_e, d) => cb(d)),
});
