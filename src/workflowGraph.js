'use strict';

// Works on ComfyUI **API-format** prompts: a flat object keyed by node id, where
// each value is { class_type, inputs: { name: literal | [sourceNodeId, slot] }, _meta? }.

const SAMPLER_RE = /KSampler|SamplerCustom/i;
const TEXTENCODE_RE = /TextEncode/i;
const EMPTYLATENT_RE = /Empty.*Latent|Latent.*Empty/i;
const LORALOADER_RE = /lora\s*loader|power\s*lora/i;
const VAEENCODE_RE = /VAEEncode/i;
const SEED_FIELDS = ['seed', 'noise_seed'];
const COND_INPUTS = ['conditioning', 'positive', 'cond', 'conditioning_1', 'conditioning_to', 'base', 'samples'];

function isLink(v) {
  return Array.isArray(v) && v.length === 2 && (typeof v[0] === 'string' || typeof v[0] === 'number') && typeof v[1] === 'number';
}
function linkId(v) {
  return String(v[0]);
}
function nodeTitle(node) {
  return (node && node._meta && node._meta.title) || '';
}

function detectFormat(json) {
  if (!json || typeof json !== 'object') return 'unknown';
  if (Array.isArray(json.nodes)) return 'ui';
  const vals = Object.values(json);
  if (vals.length && vals.some((v) => v && typeof v === 'object' && typeof v.class_type === 'string')) return 'api';
  return 'unknown';
}

function findSamplers(api) {
  const ids = [];
  for (const [id, node] of Object.entries(api)) {
    if (!node || !node.class_type) continue;
    const inp = node.inputs || {};
    if (SAMPLER_RE.test(node.class_type) || ('positive' in inp && 'negative' in inp && 'latent_image' in inp)) {
      ids.push(id);
    }
  }
  return ids;
}

// Follow latent_image backwards. Returns {emptyId, passedSampler}.
function traceLatent(api, samplerId) {
  let ref = api[samplerId] && api[samplerId].inputs && api[samplerId].inputs.latent_image;
  const seen = new Set();
  let passedSampler = false;
  let depth = 0;
  while (isLink(ref) && depth++ < 50) {
    const id = linkId(ref);
    if (seen.has(id)) break;
    seen.add(id);
    const node = api[id];
    if (!node) break;
    if (EMPTYLATENT_RE.test(node.class_type)) return { emptyId: id, passedSampler };
    if (id !== samplerId && SAMPLER_RE.test(node.class_type)) passedSampler = true;
    // step to this node's own latent-ish input
    const inp = node.inputs || {};
    const next =
      inp.latent_image || inp.samples || inp.latent || inp.LATENT ||
      Object.values(inp).find((v) => isLink(v));
    ref = next;
  }
  return { emptyId: null, passedSampler };
}

// Pick the base (txt2img) sampler: the one whose latent reaches an Empty latent
// without first passing through another sampler.
function pickBaseSampler(api, samplers) {
  let fallback = samplers[0] || null;
  let best = null;
  for (const s of samplers) {
    const { emptyId, passedSampler } = traceLatent(api, s);
    if (emptyId && !passedSampler) {
      if (!best) best = { id: s, emptyId };
    }
  }
  if (best) return best;
  // otherwise prefer one that reaches an empty latent at all
  for (const s of samplers) {
    const { emptyId } = traceLatent(api, s);
    if (emptyId) return { id: s, emptyId };
  }
  return fallback ? { id: fallback, emptyId: null } : null;
}

// Walk a conditioning link until a *TextEncode* node is reached.
function followToTextEncode(api, ref) {
  const seen = new Set();
  let cur = ref;
  let depth = 0;
  while (isLink(cur) && depth++ < 50) {
    const id = linkId(cur);
    if (seen.has(id)) break;
    seen.add(id);
    const node = api[id];
    if (!node) break;
    if (TEXTENCODE_RE.test(node.class_type)) return id;
    const inp = node.inputs || {};
    let next = null;
    for (const name of COND_INPUTS) {
      if (name in inp && isLink(inp[name])) { next = inp[name]; break; }
    }
    if (!next) next = Object.values(inp).find((v) => isLink(v));
    cur = next;
  }
  return null;
}

// Walk model input backwards, collecting LoraLoader nodes.
function traceModelChain(api, samplerId) {
  const loras = [];
  let ref = api[samplerId] && api[samplerId].inputs && api[samplerId].inputs.model;
  const seen = new Set();
  let depth = 0;
  while (isLink(ref) && depth++ < 50) {
    const id = linkId(ref);
    if (seen.has(id)) break;
    seen.add(id);
    const node = api[id];
    if (!node) break;
    if (LORALOADER_RE.test(node.class_type)) loras.push(id);
    const inp = node.inputs || {};
    ref = inp.model || inp.MODEL;
  }
  return loras;
}

function resolveSeedNode(api, samplerId) {
  const inp = api[samplerId].inputs || {};
  for (const f of SEED_FIELDS) {
    if (f in inp) {
      const v = inp[f];
      if (isLink(v)) {
        // seed comes from an upstream generator node (e.g. rgthree Seed Generator)
        const genId = linkId(v);
        const gen = api[genId];
        if (gen) {
          const gfield = SEED_FIELDS.find((sf) => sf in (gen.inputs || {})) || 'seed';
          return { id: genId, field: gfield };
        }
      }
      return { id: samplerId, field: f };
    }
  }
  return null;
}

function detectMapping(api) {
  const samplers = findSamplers(api);
  if (!samplers.length) {
    return { error: '在 workflow 找不到任何取樣器 (KSampler 類)。' };
  }
  const base = pickBaseSampler(api, samplers);
  const samplerId = base.id;
  const sInputs = api[samplerId].inputs || {};

  const positiveNodeId = followToTextEncode(api, sInputs.positive);
  const negativeNodeId = followToTextEncode(api, sInputs.negative);
  const seedNode = resolveSeedNode(api, samplerId);
  const sizeNodeId = base.emptyId;

  const existingLoras = traceModelChain(api, samplerId);
  const loraNode = existingLoras.length ? api[existingLoras[0]] : null;
  const isPowerLora =
    loraNode &&
    (/power\s*lora/i.test(loraNode.class_type) ||
      Object.entries(loraNode.inputs || {}).some(([k, v]) => /^lora_\d+$/.test(k) && v && typeof v === 'object'));
  const lora = existingLoras.length
    ? { mode: 'existing', nodeId: existingLoras[0], kind: isPowerLora ? 'power' : 'standard' }
    : {
        mode: 'insert',
        // captured from original graph; used to wire a freshly inserted LoraLoader
        modelRef: sInputs.model || null,
        clipRef: (api[positiveNodeId] && api[positiveNodeId].inputs && api[positiveNodeId].inputs.clip) || null,
      };

  return {
    samplerId,
    seedNode,
    positiveNodeId,
    negativeNodeId,
    sizeNodeId,
    lora,
    detectedAt: new Date().toISOString(),
  };
}

// Human-readable node list for the mapping UI (lets the user override picks).
function summarizeNodes(api) {
  const out = [];
  for (const [id, node] of Object.entries(api)) {
    if (!node || !node.class_type) continue;
    const inp = node.inputs || {};
    const textFields = ['text', 'prompt', 'text_g', 'text_l'].filter((f) => f in inp && typeof inp[f] === 'string');
    // literal (non-wired) inputs the user can override, e.g. a switch "select", steps, cfg, denoise
    const widgets = Object.entries(inp)
      .filter(([, v]) => !isLink(v) && (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean'))
      .map(([name, value]) => ({ name, value }));
    out.push({
      id,
      classType: node.class_type,
      title: nodeTitle(node),
      isTextEncode: TEXTENCODE_RE.test(node.class_type),
      isSampler: SAMPLER_RE.test(node.class_type),
      isLora: LORALOADER_RE.test(node.class_type),
      isEmptyLatent: EMPTYLATENT_RE.test(node.class_type),
      textFields,
      textPreview: textFields.length ? String(inp[textFields[0]]).slice(0, 60) : '',
      widgets,
    });
  }
  out.sort((a, b) => (parseInt(a.id, 10) || 0) - (parseInt(b.id, 10) || 0));
  return out;
}

function setTextInput(node, value) {
  if (!node || !node.inputs) return;
  const inp = node.inputs;
  if ('text' in inp) inp.text = value;
  else if ('prompt' in inp) inp.prompt = value;
  else if ('text_g' in inp || 'text_l' in inp) {
    if ('text_g' in inp) inp.text_g = value;
    if ('text_l' in inp) inp.text_l = value;
  } else {
    inp.text = value; // last resort
  }
}

function nextNumericId(api) {
  let max = 0;
  for (const k of Object.keys(api)) {
    const n = parseInt(k, 10);
    if (!Number.isNaN(n) && n > max) max = n;
  }
  return String(max + 1);
}

// Coerce a user-entered override string to the type of the original input value.
function coerceLike(value, original) {
  if (typeof original === 'number') {
    const n = Number(value);
    return Number.isNaN(n) ? original : n;
  }
  if (typeof original === 'boolean') return /^(true|1|on|yes)$/i.test(String(value).trim());
  return value;
}

// Produce a ready-to-queue API prompt with the scene's values injected.
function buildPrompt(api, mapping, { positive, negative, seed, lora }) {
  const p = structuredClone(api);

  // user-defined node parameter overrides (e.g. HighresFix switch select=2, steps, cfg)
  if (Array.isArray(mapping.overrides)) {
    for (const ov of mapping.overrides) {
      if (!ov || !ov.nodeId || !ov.input) continue;
      const node = p[ov.nodeId];
      if (!node || !node.inputs || !(ov.input in node.inputs)) continue;
      if (isLink(node.inputs[ov.input])) continue; // never clobber a wired input
      node.inputs[ov.input] = coerceLike(ov.value, node.inputs[ov.input]);
    }
  }

  if (mapping.positiveNodeId && p[mapping.positiveNodeId]) setTextInput(p[mapping.positiveNodeId], positive);
  if (mapping.negativeNodeId && p[mapping.negativeNodeId] && typeof negative === 'string') {
    setTextInput(p[mapping.negativeNodeId], negative);
  }

  if (mapping.seedNode && p[mapping.seedNode.id] && p[mapping.seedNode.id].inputs) {
    p[mapping.seedNode.id].inputs[mapping.seedNode.field] = seed;
  }

  if (lora && lora.name && mapping.lora && mapping.lora.mode !== 'none') {
    const sm = lora.strengthModel == null ? 1.0 : Number(lora.strengthModel);
    const sc = lora.strengthClip == null ? 1.0 : Number(lora.strengthClip);
    if (mapping.lora.mode === 'existing' && p[mapping.lora.nodeId]) {
      const li = p[mapping.lora.nodeId].inputs;
      const slotKeys = Object.keys(li).filter((k) => /^lora_\d+$/.test(k) && li[k] && typeof li[k] === 'object');
      if (mapping.lora.kind === 'power' || slotKeys.length) {
        // rgthree Power Lora Loader: add the character LoRA as a new enabled slot (keeps existing ones)
        let max = 0;
        for (const k of slotKeys) max = Math.max(max, parseInt(k.match(/^lora_(\d+)$/)[1], 10));
        li[`lora_${max + 1}`] = { on: true, lora: lora.name, strength: sm };
      } else {
        li.lora_name = lora.name;
        if ('strength_model' in li) li.strength_model = sm;
        if ('strength_clip' in li) li.strength_clip = sc;
      }
    } else if (mapping.lora.mode === 'insert' && mapping.lora.modelRef && mapping.lora.clipRef) {
      const newId = nextNumericId(p);
      p[newId] = {
        class_type: 'LoraLoader',
        _meta: { title: 'CharFlow LoRA' },
        inputs: {
          model: mapping.lora.modelRef,
          clip: mapping.lora.clipRef,
          lora_name: lora.name,
          strength_model: sm,
          strength_clip: sc,
        },
      };
      // rewire sampler model + text-encode clips to go through the LoRA
      if (p[mapping.samplerId]) p[mapping.samplerId].inputs.model = [newId, 0];
      if (mapping.positiveNodeId && p[mapping.positiveNodeId] && p[mapping.positiveNodeId].inputs.clip != null) {
        p[mapping.positiveNodeId].inputs.clip = [newId, 1];
      }
      if (mapping.negativeNodeId && p[mapping.negativeNodeId] && p[mapping.negativeNodeId].inputs.clip != null) {
        p[mapping.negativeNodeId].inputs.clip = [newId, 1];
      }
    }
  }

  return p;
}

module.exports = {
  detectFormat,
  detectMapping,
  summarizeNodes,
  buildPrompt,
  isLink,
};
