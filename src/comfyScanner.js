'use strict';

const path = require('path');
const fs = require('fs');

const MODEL_EXTS = new Set(['.safetensors', '.ckpt', '.pt', '.pth', '.bin', '.gguf', '.sft']);

// Recursively list model files under `dir`, returned as paths relative to `dir`
// using the OS separator (backslash on Windows) so they match the strings
// ComfyUI shows in its lora_name / ckpt_name combo widgets.
function listRelative(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  const walk = (cur) => {
    let entries;
    try {
      entries = fs.readdirSync(cur, { withFileTypes: true });
    } catch (e) {
      return;
    }
    for (const e of entries) {
      const full = path.join(cur, e.name);
      if (e.isDirectory()) {
        walk(full);
      } else if (MODEL_EXTS.has(path.extname(e.name).toLowerCase())) {
        out.push(path.relative(dir, full));
      }
    }
  };
  walk(dir);
  out.sort((a, b) => a.localeCompare(b));
  return out;
}

function scanModels(comfyPath) {
  const modelsDir = path.join(comfyPath, 'models');
  const result = {
    loras: listRelative(path.join(modelsDir, 'loras')),
    checkpoints: listRelative(path.join(modelsDir, 'checkpoints')),
    vaes: listRelative(path.join(modelsDir, 'vae')),
    diffusionModels: listRelative(path.join(modelsDir, 'diffusion_models')),
    unet: listRelative(path.join(modelsDir, 'unet')),
  };
  return result;
}

module.exports = { scanModels, listRelative };
