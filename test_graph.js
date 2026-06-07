'use strict';
// Quick self-test for the graph logic. Run: node test_graph.js
const fs = require('fs');
const graph = require('./src/workflowGraph');
const scanner = require('./src/comfyScanner');

let pass = 0, fail = 0;
const ok = (cond, msg) => { if (cond) { pass++; } else { fail++; console.error('  ✗ FAIL:', msg); } };

// 1) real UI workflow must be detected as 'ui' (and thus rejected on import)
const uiPath = 'C:\\Users\\danny\\Documents\\ComfyUI\\user\\default\\workflows\\Anima Text2Img v3 AIO (API).json';
if (fs.existsSync(uiPath)) {
  const ui = JSON.parse(fs.readFileSync(uiPath, 'utf-8'));
  ok(graph.detectFormat(ui) === 'ui', 'real file should be UI format');
}

// 2) synthetic API workflow mimicking the Anima base graph (UNET + separate CLIP, Seed Generator, no LoRA in chain)
const api = {
  '1': { class_type: 'UNETLoader', inputs: { unet_name: 'anima.safetensors' } },
  '2': { class_type: 'CLIPLoader', inputs: { clip_name: 'qwen.safetensors' } },
  '43': { class_type: 'PathchSageAttentionKJ', inputs: { model: ['1', 0], sage_attention: 'disabled' } },
  '6': { class_type: 'CLIPTextEncode', _meta: { title: 'positive' }, inputs: { clip: ['2', 0], text: 'PLACEHOLDER' } },
  '7': { class_type: 'CLIPTextEncode', _meta: { title: 'negative' }, inputs: { clip: ['2', 0], text: 'bad' } },
  '41': { class_type: 'EmptyLatentImage', inputs: { width: 1024, height: 1024, batch_size: 1 } },
  '42': { class_type: 'Seed Generator', inputs: { seed: 5 } },
  '3': { class_type: 'KSampler', inputs: { model: ['43', 0], positive: ['6', 0], negative: ['7', 0], latent_image: ['41', 0], seed: ['42', 0], steps: 25 } },
  '8': { class_type: 'VAEDecode', inputs: { samples: ['3', 0], vae: ['9', 0] } },
};

ok(graph.detectFormat(api) === 'api', 'synthetic should be API format');
const m = graph.detectMapping(api);
ok(m.samplerId === '3', 'base sampler = 3, got ' + m.samplerId);
ok(m.positiveNodeId === '6', 'positive = 6, got ' + m.positiveNodeId);
ok(m.negativeNodeId === '7', 'negative = 7, got ' + m.negativeNodeId);
ok(m.sizeNodeId === '41', 'size = 41, got ' + m.sizeNodeId);
ok(m.seedNode && m.seedNode.id === '42', 'seed node = 42 (generator), got ' + JSON.stringify(m.seedNode));
ok(m.lora.mode === 'insert', 'lora mode insert, got ' + m.lora.mode);
ok(JSON.stringify(m.lora.modelRef) === JSON.stringify(['43', 0]), 'lora modelRef = [43,0], got ' + JSON.stringify(m.lora.modelRef));
ok(JSON.stringify(m.lora.clipRef) === JSON.stringify(['2', 0]), 'lora clipRef = [2,0], got ' + JSON.stringify(m.lora.clipRef));

// 3) buildPrompt injects text/seed and inserts a LoRA, rewiring sampler.model + encode.clip
const built = graph.buildPrompt(api, m, {
  positive: 'sunny park, dating, smile',
  negative: 'NEG',
  seed: 12345,
  lora: { name: 'MyChar.safetensors', strengthModel: 0.8, strengthClip: 1.0 },
});
ok(built['6'].inputs.text === 'sunny park, dating, smile', 'positive text injected');
ok(built['7'].inputs.text === 'NEG', 'negative text injected');
ok(built['42'].inputs.seed === 12345, 'seed injected into generator');
const newIds = Object.keys(built).filter((k) => !api[k]);
ok(newIds.length === 1, 'one new node inserted, got ' + newIds.length);
const lid = newIds[0];
ok(built[lid].class_type === 'LoraLoader', 'inserted node is LoraLoader');
ok(built[lid].inputs.lora_name === 'MyChar.safetensors', 'lora_name set');
ok(built[lid].inputs.strength_model === 0.8, 'strength_model set');
ok(JSON.stringify(built[lid].inputs.model) === JSON.stringify(['43', 0]), 'lora.model wired to original model source');
ok(JSON.stringify(built[lid].inputs.clip) === JSON.stringify(['2', 0]), 'lora.clip wired to original clip source');
ok(JSON.stringify(built['3'].inputs.model) === JSON.stringify([lid, 0]), 'sampler.model rewired to lora');
ok(JSON.stringify(built['6'].inputs.clip) === JSON.stringify([lid, 1]), 'positive.clip rewired to lora');
ok(JSON.stringify(built['7'].inputs.clip) === JSON.stringify([lid, 1]), 'negative.clip rewired to lora');
// original must be untouched (deep clone)
ok(api['3'].inputs.model[0] === '43', 'original api not mutated');

// 4) existing-LoRA path
const api2 = JSON.parse(JSON.stringify(api));
api2['10'] = { class_type: 'LoraLoader', inputs: { model: ['43', 0], clip: ['2', 0], lora_name: 'old.safetensors', strength_model: 1, strength_clip: 1 } };
api2['3'].inputs.model = ['10', 0];
api2['6'].inputs.clip = ['10', 1];
api2['7'].inputs.clip = ['10', 1];
const m2 = graph.detectMapping(api2);
ok(m2.lora.mode === 'existing' && m2.lora.nodeId === '10', 'detects existing LoRA node 10, got ' + JSON.stringify(m2.lora));
const built2 = graph.buildPrompt(api2, m2, { positive: 'x', negative: 'y', seed: 1, lora: { name: 'NEW.safetensors', strengthModel: 0.7, strengthClip: 0.9 } });
ok(built2['10'].inputs.lora_name === 'NEW.safetensors', 'existing lora name swapped');
ok(built2['10'].inputs.strength_model === 0.7, 'existing lora strength swapped');
ok(Object.keys(built2).length === Object.keys(api2).length, 'no node inserted when reusing existing lora');

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
