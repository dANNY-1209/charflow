'use strict';

// Minimal ComfyUI HTTP client. Uses polling on /history (no websocket dep).

function base(url) {
  return (url || 'http://127.0.0.1:8188').replace(/\/+$/, '');
}

async function testConnection(url) {
  const res = await fetch(`${base(url)}/system_stats`, { method: 'GET' });
  if (!res.ok) throw new Error(`ComfyUI 回應 ${res.status}`);
  return res.json();
}

// Interrupt the prompt ComfyUI is currently running.
async function interrupt(url) {
  try {
    await fetch(`${base(url)}/interrupt`, { method: 'POST' });
    return true;
  } catch (e) {
    return false;
  }
}

async function queuePrompt(url, apiPrompt) {
  const res = await fetch(`${base(url)}/prompt`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ prompt: apiPrompt }),
  });
  const text = await res.text();
  if (!res.ok) {
    // ComfyUI returns a detailed validation error body — surface it.
    throw new Error(`排隊失敗 (${res.status}): ${text.slice(0, 800)}`);
  }
  let data;
  try {
    data = JSON.parse(text);
  } catch (e) {
    throw new Error(`排隊回應非 JSON: ${text.slice(0, 200)}`);
  }
  if (!data.prompt_id) throw new Error(`排隊回應缺少 prompt_id: ${text.slice(0, 200)}`);
  return data.prompt_id;
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

// Poll /history/<id> until the prompt finishes. isCanceled() lets the caller abort.
async function waitForPrompt(url, promptId, isCanceled, timeoutMs = 1000 * 60 * 30) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (isCanceled && isCanceled()) throw new Error('已取消');
    const res = await fetch(`${base(url)}/history/${promptId}`, { method: 'GET' });
    if (res.ok) {
      const hist = await res.json();
      const entry = hist[promptId];
      if (entry && entry.status && entry.status.completed) return entry.outputs || {};
      // some builds omit status.completed; fall back to "outputs present"
      if (entry && entry.outputs && Object.keys(entry.outputs).length) return entry.outputs;
    }
    await sleep(1200);
  }
  throw new Error('等待 ComfyUI 逾時');
}

// Collect images from history, de-duplicated. Keeps only the FINAL saved outputs
// (type "output"); intermediate previews/comparers/color-match nodes emit type
// "temp" and are dropped so you don't get the in-between images. Falls back to all
// if a workflow only has preview nodes.
function collectImages(outputs) {
  const seen = new Set();
  const all = [];
  for (const nodeOut of Object.values(outputs || {})) {
    if (!nodeOut || !Array.isArray(nodeOut.images)) continue;
    for (const img of nodeOut.images) {
      if (!img || !img.filename) continue;
      const key = `${img.type || ''}/${img.subfolder || ''}/${img.filename}`;
      if (seen.has(key)) continue;
      seen.add(key);
      all.push(img);
    }
  }
  const finals = all.filter((i) => (i.type || 'output') === 'output');
  return finals.length ? finals : all;
}

async function fetchImage(url, img) {
  const q = new URLSearchParams({
    filename: img.filename,
    subfolder: img.subfolder || '',
    type: img.type || 'output',
  });
  const res = await fetch(`${base(url)}/view?${q.toString()}`);
  if (!res.ok) throw new Error(`抓圖失敗 ${res.status}: ${img.filename}`);
  const ab = await res.arrayBuffer();
  return Buffer.from(ab);
}

module.exports = { testConnection, interrupt, queuePrompt, waitForPrompt, collectImages, fetchImage };
