'use strict';

// Ollama client. Generates a story-driven sequence of scene prompts as structured JSON.

function base(url) {
  return (url || 'http://127.0.0.1:11434').replace(/\/+$/, '');
}

async function listModels(url) {
  const res = await fetch(`${base(url)}/api/tags`, { method: 'GET' });
  if (!res.ok) throw new Error(`Ollama 回應 ${res.status}`);
  const data = await res.json();
  return (data.models || []).map((m) => m.name);
}

// Resolve which model to actually use: prefer the configured one, but if it's
// not installed, fall back to the first available so generation never 404s.
async function resolveModel(ollamaUrl, preferred) {
  const list = await listModels(ollamaUrl);
  if (!list.length) {
    throw new Error('Ollama 尚未下載任何模型，請先到「設定」頁下載一個（例如 qwen3.6:35b-a3b）。');
  }
  if (preferred && list.includes(preferred)) return preferred;
  return list[0];
}

// Pull a model through Ollama's /api/pull (streams download progress).
async function pullModel({ ollamaUrl, name, onProgress, signal }) {
  if (!name || !name.trim()) throw new Error('請輸入模型 tag');
  let res;
  try {
    res = await fetch(`${base(ollamaUrl)}/api/pull`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: name.trim(), stream: true }),
      signal,
    });
  } catch (e) {
    if (e.name === 'AbortError') throw new Error('已取消下載');
    throw new Error('連不上 Ollama（請先安裝並啟動 Ollama）');
  }
  if (!res.ok) {
    const t = await res.text();
    throw new Error(`下載失敗 (${res.status}): ${t.slice(0, 300)}`);
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        let obj;
        try {
          obj = JSON.parse(line);
        } catch (e) {
          continue;
        }
        if (obj.error) throw new Error(obj.error);
        if (onProgress) onProgress(obj);
      }
    }
  } catch (e) {
    if (e.name === 'AbortError') throw new Error('已取消下載');
    throw e;
  }
  return { ok: true, name: name.trim() };
}

// Controlled vocabulary for "how much of the body is in frame" + camera angle.
// Real booru tags so they actually render; the LLM must pick one per scene (enum-forced).
const FRAMINGS = ['full body in sight', 'cowboy shot', 'wide shot', 'upper body', 'portrait', 'close-up'];
const ANGLES = ['straight-on', 'from side', 'from above', 'from below', 'from behind', 'dutch angle', 'overhead shot'];

function sceneSchema(n, includeArc) {
  const props = {
    // Fewer fields = far less chance a small model collapses the JSON structure
    // (e.g. dumping "camera"/"continuity_note" into the tags array on later scenes).
    scenes: {
      type: 'array',
      minItems: n,
      maxItems: n,
      items: {
        type: 'object',
        properties: {
          title: { type: 'string' },
          outfit: { type: 'string' },
          action: { type: 'string' },
          framing: { type: 'string', enum: FRAMINGS },
          angle: { type: 'string', enum: ANGLES },
          tags: { type: 'array', items: { type: 'string' }, minItems: 16, maxItems: 34 },
          continuity_note: { type: 'string' },
        },
        required: ['title', 'outfit', 'action', 'framing', 'tags'],
      },
    },
  };
  const required = ['scenes'];
  if (includeArc) {
    props.story_arc = { type: 'string' };
    required.unshift('story_arc');
  }
  return { type: 'object', properties: props, required };
}

function buildSystemPrompt(allowCompanion) {
  return [
    'You are an expert visual storyboard director AND a Danbooru-tag prompt engineer for an anime image generator.',
    'Your job has TWO parts and you must do BOTH well:',
    '',
    'PART 1 — STORY DECOMPOSITION:',
    'Take the premise and break it into a sequence of DISTINCT scenes that progress with clear cause and effect.',
    '- Each scene is a different MOMENT/BEAT: different location, activity, pose, framing, or emotional turn. Never repeat the same shot.',
    '- Build a real arc (beginning -> development -> payoff). Mood, time of day, location and outfit evolve gradually and believably; no teleporting.',
    '- If the premise is essentially ONE situation, invent believable MICRO-BEATS that still advance it: approach, first reaction, closer interaction, a small change of activity, a shift in mood, a new camera angle. Vary pose, gesture, expression, and minor wardrobe state; do NOT invent unrelated events.',
    'When the request asks for a "story_arc", write 1-3 sentences planning the WHOLE story across all scenes. On later batches you will instead be given that plan plus a summary of the previous scene, and must CONTINUE from there without repeating earlier scenes.',
    '',
    'PART 2 — RICH DETAIL EXPANSION (you were previously too brief; fix that):',
    'For each scene you must AUTONOMOUSLY invent concrete, vivid, fitting details. Never be generic or minimal.',
    '- TONE & POV: the VIEWER is the companion she is spending this day with (the "you" in the story). Frame it as an INTIMATE SHARED POV, not a detached documentary / surveillance feed. MOST scenes should have her engaging the viewer — "looking at viewer", a warm genuine smile, eye contact, sometimes reaching toward the viewer, leaning in, beckoning, or reacting to "you". Add warmth/closeness mood tags (candid, intimate mood, romantic atmosphere, soft warm light) so the set feels like time spent TOGETHER. (She is still rendered solo; the connection is via her gaze/gestures toward the camera.)',
    'Each scene object has EXACTLY these fields: "title", "outfit", "action", "framing", "angle", "tags", "continuity_note". Put ALL visual detail inside "tags" — never write field names or sentences as tag elements.',
    `"framing" = how much of her body is in frame; pick ONE: ${FRAMINGS.join(', ')}. "angle" = camera angle; pick ONE: ${ANGLES.join(', ')}.`,
    '- FRAMING BIAS: PREFER WIDE shots. Use "full body in sight" or "cowboy shot" for the MAJORITY of scenes (at least 6 in 10) so her whole body, pose and outfit are visible; use "upper body" only occasionally; reserve "close-up"/"portrait" for genuinely emotional/intimate beats. When framing is "full body in sight", give her a clear standing/walking/dynamic pose with feet in frame (add "standing" or the action) rather than a cropped kneeling/lying pose.',
    '"tags" = 16-30 Danbooru/booru-style tags that FULLY paint the shot: subject (1girl, solo), body pose, hand/arm gesture, facial expression and gaze, hair behaviour, a COMPLETE outfit (each garment with color/material/state plus footwear & accessories), the location, 2-4 concrete background/prop details, time of day, weather, a lighting style (e.g. golden hour, soft indoor light, neon), color/mood, a camera shot (full body / cowboy shot / close-up), a camera angle (from side / from above / from below), and depth-of-field (bokeh). Explicit / NSFW tags are allowed when the story calls for it.',
    '- OUTPUT ONLY THE ACTUAL DESCRIPTIVE TAGS — NEVER output the category names themselves. Forbidden as tags: "camera_shot", "camera_angle", "hair_behavior", "lighting", "composition", "background", "location", "subject", "color/mood", "mood", "pose", "gesture", "outfit". Write the real value instead (e.g. write "from side", not "camera_angle").',
    '"continuity_note": one sentence on what changed from the previous scene and why.',
    '',
    'TAG RULES (follow STRICTLY):',
    '- Lowercase, concrete, renderable booru tags; prefer well-known tags; each array element is ONE tag (no commas inside an element).',
    '- POSE MUST MATCH THE ACTION. If the action is lying down use "lying"/"on back"; sitting -> "sitting"; running -> "running"/"motion blur"; do NOT default every scene to "standing, leaning forward".',
    '- TAGS MUST MATCH THIS SCENE\'S setting/outfit/action. Do NOT carry over tags from another scene (e.g. no "looking at self in mirror" or "fluorescent lights" or "tiled floor" once she is outdoors).',
    '- EACH SCENE MUST BE VISUALLY DISTINCT: never copy a previous scene\'s tag block. Vary pose, gesture, expression, framing and background every time. No two scenes should share the same set of tags.',
    '- ONE COHERENT LIGHTING setup per scene only. Indoor -> indoor light; outdoor day -> natural sunlight (e.g. "sunlight","blue sky"); evening -> "golden hour"/"sunset". NEVER stack contradictory lights (no "fluorescent lights" + "golden hour" together).',
    '- OUTFIT tags describe what she is WEARING ON HER BODY right now (e.g. "purple bikini","bikini"), never clothes lying on a hook/shelf. Match the outfit to the premise (if the premise says bikini, she wears a bikini).',
    '- DEFAULT OUTFIT: the character has a default/original outfit (given below if provided). WRITE THOSE outfit tags to dress her in it for scenes where she is in her normal clothes — her first appearance, getting dressed again, going home, the farewell. For activity scenes pick fitting clothing instead (swim->bikini, shower->nude/towel, sleep->sleepwear).',
    '- ALWAYS write the WORN garments as concrete booru tags (e.g. "purple bikini","denim jacket","black thighhighs"). NEVER write the literal words "default outfit", "default bikini", "her usual clothes", or any "user_..." token as a tag — those are meaningless to the renderer.',
    '- When the premise/beat has her CHANGE clothes (e.g. into a swimsuit), ACTUALLY switch her garment tags to the new outfit for those scenes. Do not keep her in the same clothes the whole story when the story says she changed.',
    '- YOU CONTROL the character\'s per-scene state: clothing, facial expression, blush, gaze, sweat, arousal/body state, etc. Adjust them to fit each moment of the story. These all go in the tags.',
    '- DO NOT include the character\'s fixed identity (name, hair color, eye color) - it is injected automatically. The injected identity has NO clothing, so YOU must specify the full WORN outfit every scene and CHANGE it when the setting demands (beach->swimsuit, night/bed->sleepwear, rain->raincoat, formal date->dress, sport->activewear).',
    '- DO NOT include quality tags (masterpiece, best quality, highres) - the workflow adds those.',
    '- Every tag must be meaningful; do NOT pad with duplicates or contradictory tags to reach the count.',
    allowCompanion
      ? '- A SECOND PERSON / PARTNER IS ALLOWED when the scene calls for it: tag them (e.g. "1boy","2girls","hetero","yuri","couple","pov") and use concrete interaction / position / explicit tags as the story needs. The MAIN character stays the focus and keeps her injected identity (tag her as "1girl"); the partner can be generic.'
      : '- RENDER ONLY THE MAIN CHARACTER: always include "1girl","solo". Any companion/friend/acquaintance is OFF-FRAME or implied (POV). NEVER add a second person, "2girls", "holding hands with friend", or "two silhouettes".',
    '- Do NOT restate the character\'s hair length/color or eye color, and NEVER contradict them (e.g. never write "short hair" when she has long hair).',
    '- Each tag element is a SHORT booru tag (a few words). Never put a sentence, a field name (camera/expression/continuity_note), a number, or brackets in the tags array.',
    '- If the premise has fewer natural moments than the requested scene count, expand with believable SUB-beats of the SAME story (new angle, pose, micro-action, small wardrobe change). Do NOT invent a new disconnected story or loop the ending. It is fine for several scenes to share a location.',
    '- Write EVERY field in ENGLISH even if the premise is in another language; translate the intent.',
    '',
    'The following is ONLY a STYLE/LENGTH reference for a totally different scene. DO NOT reuse these exact tags - generate fresh tags for the actual premise:',
    '["1girl","solo","leaning forward","hand on own cheek","head tilt","playful smile","looking at viewer","wind","floating hair","white floral sundress","thin straps","flowing skirt","straw hat","brown sandals","seaside boardwalk","wooden railing","distant ocean","seagulls","summer","golden hour","warm rim light","long shadows","pastel color palette","cowboy shot","from side","shallow depth of field","bokeh"]',
    '/no_think',
  ].join('\n');
}

// ---- planning stage: one short call that fixes the whole story's ordering/pacing ----
function planSchema(minBeats, maxBeats) {
  return {
    type: 'object',
    properties: {
      story_arc: { type: 'string' },
      beats: {
        type: 'array',
        minItems: minBeats,
        maxItems: maxBeats,
        items: {
          type: 'object',
          properties: {
            title: { type: 'string' },
            summary: { type: 'string' },
            outfit: { type: 'string' },
          },
          required: ['title', 'summary', 'outfit'],
        },
      },
    },
    required: ['story_arc', 'beats'],
  };
}

function buildPlanPrompt({ premise, character, minBeats, maxBeats, exact, allowCompanion, extraInstructions }) {
  const lines = [];
  lines.push(`PREMISE / 訴求:\n${premise}`);
  if (extraInstructions && extraInstructions.trim()) {
    lines.push('');
    lines.push(`ADDITIONAL USER INSTRUCTIONS (must follow throughout): ${extraInstructions.trim()}`);
  }
  lines.push('');
  if (exact) {
    lines.push(`Plan a storyboard of EXACTLY ${maxBeats} scenes in CHRONOLOGICAL order that fully covers the premise from beginning to end.`);
  } else {
    lines.push(`Decide how many scenes this story NATURALLY needs and output that many beats — choose a number between ${minBeats} and ${maxBeats}.`);
    lines.push(`Most premises need only about 8-12 scenes. Each event in the premise = 1 to 2 scenes. Once EVERY event is covered once, STOP — do NOT invent filler, and NEVER restart or repeat the story to reach a higher number. Fewer good scenes beats padding.`);
  }
  lines.push('PACING RULES:');
  lines.push('- The opening is the FIRST beat; the conclusion / going-home / farewell happens ONLY in the LAST 1-2 beats.');
  lines.push('- NEVER place the ending in the middle, and NEVER go backwards in time or repeat an earlier situation.');
  lines.push('- CRITICAL: the story happens ONCE, start to finish. NEVER tell the whole arc and then restart it — no second first-meeting, no second changing-into-swimsuit, no repeating the same activity block again later. Every beat is a NEW moment that has not happened yet.');
  lines.push('- To reach the requested scene count, add fine-grained SUB-MOMENTS inside the existing events (a different pose, angle, close detail, reaction) — NEVER duplicate or restart the arc to fill numbers.');
  lines.push('For each beat output: "title", "summary" (one sentence of what happens), and "outfit" (concrete clothing she wears this beat, e.g. "purple bikini" or her listed default garments — never the literal words "default outfit").');
  lines.push('If the premise has her change clothes (e.g. into a swimsuit), the outfit MUST reflect that change for the relevant beats, then change back to her default for going-home/farewell beats.');
  if (allowCompanion) lines.push('A partner / second person may appear in beats where the story calls for it (including intimate/adult moments); note it in the summary.');
  if (character) {
    lines.push('');
    lines.push('CHARACTER:');
    if (character.name) lines.push(`- name: ${character.name}`);
    if (character.defaultOutfit) {
      lines.push(`- DEFAULT / ORIGINAL outfit — use it for "normal clothes" beats (arrival, going home, farewell): ${character.defaultOutfit}`);
    }
  }
  lines.push('');
  lines.push(`Output "story_arc" then a "beats" array of EXACTLY ${count} beats, in order. English only. /no_think`);
  return lines.join('\n');
}

async function planStory({ ollamaUrl, model, premise, character, minBeats, maxBeats, exact, allowCompanion, extraInstructions, onProgress, signal }) {
  const numCtx = Math.min(16384, 2048 + maxBeats * 140);
  const body = {
    model: model || 'qwen3',
    messages: [
      { role: 'system', content: 'You are a storyboard director. Plan a chronological, well-paced scene list that covers the whole premise, conclusion only at the end. Output strict JSON.' },
      { role: 'user', content: buildPlanPrompt({ premise, character, minBeats, maxBeats, exact, allowCompanion, extraInstructions }) },
    ],
    stream: true,
    format: planSchema(minBeats, maxBeats),
    options: { temperature: 0.7, top_p: 0.9, num_ctx: numCtx, num_predict: numCtx },
  };
  if (onProgress) onProgress({ text: exact ? '【① 規劃故事大綱…】\n' : '【① 規劃故事大綱（LLM 自動決定場景數）…】\n' });
  const parsed = await streamChat(ollamaUrl, body, onProgress, signal);
  const beats = Array.isArray(parsed.beats) ? parsed.beats : [];
  return { storyArc: parsed.story_arc ? String(parsed.story_arc) : '', beats: beats.slice(0, maxBeats) };
}

// ---- expansion stage: turn the planned beats of this batch into full tag scenes ----
function buildBatchUserPrompt({ premise, character, count, start, n, storyArc, prevSummary, beats, allowCompanion, priorTitles, extraInstructions }) {
  const lines = [];
  lines.push(`PREMISE / 訴求:\n${premise}`);
  if (extraInstructions && extraInstructions.trim()) {
    lines.push(`ADDITIONAL USER INSTRUCTIONS (must follow in every scene): ${extraInstructions.trim()}`);
  }
  lines.push('');
  lines.push(`This is a ${count}-scene storyboard. Expand the beats below into full tag scenes, IN ORDER, exactly one scene object per beat. Follow each beat faithfully; do NOT skip ahead, regress, or merge beats.`);
  if (storyArc) lines.push(`STORY ARC: ${storyArc}`);
  if (priorTitles && priorTitles.length) {
    lines.push('');
    lines.push(`SCENES ALREADY DONE (these moments have HAPPENED — you must CONTINUE FORWARD and must NOT repeat, restart, or re-introduce any of them):`);
    priorTitles.forEach((t, i) => lines.push(`  ${i + 1}. ${t}`));
  }
  if (prevSummary) lines.push(`PREVIOUS SCENE (continue smoothly from this, do not repeat it): ${prevSummary}`);
  lines.push('');
  if (beats && beats.length) {
    lines.push(`BEATS TO EXPAND (scenes ${start + 1}-${start + n}):`);
    beats.forEach((b, i) => lines.push(`  Scene ${start + i + 1}: ${b.title || ''} — ${b.summary || ''} (outfit: ${b.outfit || ''})`));
  } else {
    lines.push(`NOW GENERATE scenes ${start + 1}..${start + n} advancing the premise; the ending must only appear at scene ${count}.`);
  }
  if (character) {
    lines.push('');
    lines.push('CHARACTER:');
    if (character.appearance) lines.push(`- fixed identity, ALREADY injected, do NOT repeat in tags: ${character.appearance}`);
    if (character.triggerWords) lines.push(`- base identity tags, ALREADY injected: ${character.triggerWords}`);
    if (character.defaultOutfit) lines.push(`- DEFAULT / ORIGINAL outfit — when a beat uses her normal clothes, write THESE exact garment tags (never the words "default outfit"): ${character.defaultOutfit}`);
  }
  lines.push('');
  lines.push(
    `Output EXACTLY ${n} scene objects with a rich "tags" array (18-26 short booru tags each) matching each beat's outfit. ` +
      (allowCompanion ? 'A partner/second person is allowed when the beat involves one (tag her as "1girl" plus the partner). ' : 'Only the main character (1girl, solo). ') +
      'English only.'
  );
  return lines.join('\n');
}

// Defensive cleanup: small models sometimes dump field names / sentences / JSON
// fragments into the tags array on later scenes. Drop anything that isn't a real tag.
function cleanTags(arr, allowCompanion) {
  if (!Array.isArray(arr)) return [];
  const FIELD = /^(title|setting|time_of_day|outfit|action|expression|camera|tags|continuity_note|scene_number|story_arc|scenes?|summary|beats?)\b/i;
  // companion references that would break the single-character "solo" intent
  const COMPANION = /\b(best friend|girl ?friend|boy ?friend|familiar face|companion|another (person|girl|woman|man|boy)|2 ?girls|2 ?boys|two (girls|people|women|men)|both (girls|boys|people|wearing|holding|sitting|standing|smiling|waving|chatting|facing)|couple|with friend|friend'?s?|handsome (man|guy)|a man\b|1 ?boy|hugging someone|shaking hands|handshake|with (a |her )?(man|boy|guy)|hand in hand|holding hands|interlock\w* finger|intertwin\w* finger|finger intertwining|embracing (a|the|her|him|them|each other|tightly|familiar)|hugging (him|her|them|each other|friend|tightly|someone)|holding hands with)\b/i;
  // meta phrases the model sometimes writes instead of real garment tags
  const META_OUTFIT = /\bdefault (outfit|bikini|clothes|attire)\b/i;
  // the model sometimes echoes the coverage CATEGORY names as tags — drop those
  const LABEL = /^(hair_?behaviou?r|camera_?shot|camera_?angle|camera|shot|background|lighting|composition|location|subject|body_?pose|pose|gesture|mood|atmosphere|scene)$/i;
  const out = [];
  const seen = new Set();
  for (const raw of arr) {
    const t = String(raw).trim().replace(/^[,;\s]+|[,;\s]+$/g, ''); // strip stray edge commas
    if (!t) continue;
    if (!/[a-z0-9]/i.test(t)) continue; // punctuation-only junk like "," or "-"
    if (t.includes(':')) continue; // "continuity_note: ...", "expression:"
    if (/\.\s*$/.test(t)) continue; // a sentence ending with a period
    if (/\b(she|he|they|everyone)\s+\w+(s|ed|ing)\b/i.test(t)) continue; // narrative sentence leaked as a tag
    if (/user_/i.test(t)) continue; // hermes "user_xxx" hallucinated garbage
    if (META_OUTFIT.test(t) || /^default$/i.test(t)) continue; // "default outfit" is not a real tag
    if (LABEL.test(t) || /^overall\b/i.test(t) || /color\s*\/\s*mood/i.test(t)) continue; // echoed category names
    if (FIELD.test(t)) continue; // bare field names
    if (!allowCompanion && COMPANION.test(t)) continue; // solo mode: drop second-person tags
    if (/EDIT_STOP/i.test(t)) continue; // hallucinated control tokens
    if (/[[\]{}]/.test(t)) continue; // stray JSON fragments like '16]' or '["1girl"...'
    if (/^\d+$/.test(t)) continue; // lone numbers
    if (t.length > 70) continue; // a run-on sentence dumped as one tag
    if ((t.match(/\s+/g) || []).length > 7) continue; // too many words to be a tag
    const key = t.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(t);
  }
  return out;
}

// One streamed /api/chat call returning the parsed JSON object. `signal` aborts it.
async function streamChat(ollamaUrl, body, onProgress, signal) {
  let res;
  try {
    res = await fetch(`${base(ollamaUrl)}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal,
    });
  } catch (e) {
    if (e.name === 'AbortError') throw new Error('已取消生成');
    throw e;
  }
  if (!res.ok) {
    const t = await res.text();
    throw new Error(`Ollama 產生失敗 (${res.status}): ${t.slice(0, 400)}`);
  }
  let full = '';
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        try {
          const obj = JSON.parse(line);
          const piece = obj.message && obj.message.content ? obj.message.content : '';
          if (piece) {
            full += piece;
            if (onProgress) onProgress({ text: piece });
          }
        } catch (e) {
          /* ignore partial line */
        }
      }
    }
  } catch (e) {
    if (e.name === 'AbortError') throw new Error('已取消生成');
    throw e;
  }
  try {
    return JSON.parse(full);
  } catch (e) {
    throw new Error(`LLM 輸出無法解析為 JSON:\n${full.slice(0, 500)}`);
  }
}

// Validate a batch; return human-readable problems (empty array = OK).
function validateBatch(scenes, n, allowCompanion) {
  const problems = [];
  if (!Array.isArray(scenes) || scenes.length !== n) {
    problems.push(`expected ${n} scenes, got ${Array.isArray(scenes) ? scenes.length : 0}`);
  }
  (scenes || []).forEach((s, i) => {
    const usable = cleanTags(s && s.tags, allowCompanion).length;
    if (usable < 10) problems.push(`scene ${i + 1} has only ${usable} usable tags`);
  });
  return problems;
}

function withRepairMessage(body, problems) {
  return {
    ...body,
    messages: [
      ...body.messages,
      {
        role: 'user',
        content:
          `Your previous output had problems: ${problems.join('; ')}. ` +
          'Regenerate this batch. Output EXACTLY the required number of scenes; each scene needs at least 14 SHORT booru tags ' +
          '(no sentences, no field names, no second person / "2girls"). Keep her solo. /no_think',
      },
    ],
  };
}

// Expand one batch with up to 3 attempts (validate -> repair on failure).
async function expandBatch({ ollamaUrl, body, n, allowCompanion, onProgress, signal }) {
  let lastScenes = [];
  let problems = [];
  for (let attempt = 1; attempt <= 3; attempt++) {
    const b = attempt === 1 ? body : withRepairMessage(body, problems);
    const parsed = await streamChat(ollamaUrl, b, onProgress, signal);
    const scenes = Array.isArray(parsed.scenes) ? parsed.scenes : [];
    if (scenes.length) lastScenes = scenes;
    problems = validateBatch(scenes, n, allowCompanion);
    if (!problems.length) return scenes;
    if (onProgress) onProgress({ text: `\n【本批重試 ${attempt}/3：${problems.slice(0, 3).join('；')}】\n` });
  }
  return lastScenes; // best effort after retries
}

// ① plan the whole story (ordering/pacing) → ② expand each batch following the plan,
// with validate→repair. Plan-first stops the model concluding early then regressing.
async function generateScenes({ ollamaUrl, model, premise, sceneCount, perScene, character, allowCompanion, autoScenes, extraInstructions, onProgress, signal }) {
  if (!premise || !String(premise).trim()) throw new Error('請先輸入故事訴求');
  const cap = Math.max(1, parseInt(sceneCount, 10) || 1); // user's number = exact count, or the auto-mode upper bound
  let count = cap;
  const BATCH = 6;

  // Only the immutable identity is injected; clothing/expression/state are decided per
  // scene by the LLM (so the original outfit can return for arrival/going-home scenes).
  const charPrefix = [character && character.triggerWords, character && character.appearance]
    .map((x) => (x ? String(x).trim() : ''))
    .filter(Boolean)
    .join(', ');

  // ① PLAN — fix ordering/pacing up front (gracefully falls back to plan-less on failure).
  // In auto mode the LLM picks the natural scene count (between 3 and cap).
  let plan = { storyArc: '', beats: [] };
  try {
    plan = await planStory({
      ollamaUrl,
      model,
      premise,
      character,
      minBeats: autoScenes ? Math.min(3, cap) : cap,
      maxBeats: cap,
      exact: !autoScenes,
      allowCompanion,
      extraInstructions,
      onProgress,
      signal,
    });
  } catch (e) {
    if (onProgress) onProgress({ text: `\n【規劃略過：${e.message}】\n` });
  }
  if (autoScenes && plan.beats.length) {
    count = plan.beats.length;
    if (onProgress) onProgress({ text: `\n【LLM 決定了 ${count} 個場景】\n` });
  }

  // ② EXPAND each batch following the plan, with validate→repair
  const all = [];
  let prevSummary = '';
  const priorTitles = [];
  for (let start = 0; start < count; start += BATCH) {
    const n = Math.min(BATCH, count - start);
    const batchBeats = plan.beats.slice(start, start + n);
    const numCtx = Math.min(16384, 2048 + n * 700);
    const body = {
      model: model || 'qwen3',
      messages: [
        { role: 'system', content: buildSystemPrompt(allowCompanion) },
        { role: 'user', content: buildBatchUserPrompt({ premise, character, count, start, n, storyArc: plan.storyArc, prevSummary, beats: batchBeats, allowCompanion, priorTitles: priorTitles.slice(), extraInstructions }) },
      ],
      stream: true,
      format: sceneSchema(n, false),
      options: { temperature: 0.9, top_p: 0.95, num_ctx: numCtx, num_predict: numCtx },
    };
    if (onProgress) onProgress({ text: `\n──── ② 展開場景 ${start + 1}-${start + n} / ${count} ────\n` });
    const batch = await expandBatch({ ollamaUrl, body, n, allowCompanion, onProgress, signal });
    for (const s of batch) {
      all.push(s);
      if (s.title) priorTitles.push(s.title);
    }
    const last = batch[batch.length - 1];
    if (last) prevSummary = `"${last.title || ''}" — outfit: ${last.outfit || ''}; ${last.continuity_note || ''}`.slice(0, 240);
  }

  if (!all.length) throw new Error('LLM 沒有產生任何場景');

  return all.slice(0, count).map((s, i) => {
    const tags = cleanTags(s.tags, allowCompanion);
    // append the controlled framing + angle, deduped against existing tags
    const merged = [];
    const seenT = new Set();
    for (const t of [...tags, s.framing, s.angle]) {
      if (!t) continue;
      const k = String(t).toLowerCase();
      if (seenT.has(k)) continue;
      seenT.add(k);
      merged.push(t);
    }
    const sceneTags = merged.join(', ');
    // final editable prompt = [immutable identity]  \n\n  [scene: outfit + expression + state + environment]
    const positive_prompt = charPrefix ? `${charPrefix}\n\n${sceneTags}` : sceneTags;
    return { index: i + 1, ...s, tags, scene_prompt: sceneTags, positive_prompt };
  });
}

// Unload a model from VRAM immediately (keep_alive: 0). Best-effort; never throws.
async function unloadModel({ ollamaUrl, model }) {
  if (!model) return { ok: false, error: 'no model' };
  try {
    const res = await fetch(`${base(ollamaUrl)}/api/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, keep_alive: 0 }),
    });
    return { ok: res.ok };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

module.exports = { listModels, resolveModel, pullModel, unloadModel, generateScenes };
