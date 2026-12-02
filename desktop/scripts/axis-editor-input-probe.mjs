// Windows WebView2, Node 22+. Attach only to an Axis Editor window showing a
// temporary sample.md copy. Output contains counts and timings, never note text.
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import path from "node:path";
import { readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const [port, output, ...options] = process.argv.slice(2);
const image = options.includes("--image");
const nativeIndex = options.indexOf("--native-ime");
assert(/^\d+$/.test(port) && output, "Usage: node axis-editor-input-probe.mjs PORT OUTPUT.json [--image] [--native-ime WINDOW_PID]");
const pages = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
const targets = pages.filter(p => p.url === "http://tauri.localhost/axis-editor.html" && p.title === "sample.md — Axis Editor");
assert.equal(targets.length, 1, "Open one clean temporary sample in Axis Editor");
const socket = new WebSocket(targets[0].webSocketDebuggerUrl);
await new Promise((ok, no) => { socket.onopen = ok; socket.onerror = no; });
let seq = 0;
const calls = new Map();
socket.onmessage = m => {
  const { id, result, error } = JSON.parse(m.data);
  if (calls.has(id)) { const [ok, no] = calls.get(id); calls.delete(id); error ? no(Error(error.message)) : ok(result); }
};
function send(method, params = {}) {
  return new Promise((ok, no) => {
    calls.set(++seq, [ok, no]);
    socket.send(JSON.stringify({ id: seq, method, params }));
  });
}
async function evaluate(expression) {
  const reply = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
  if (reply.exceptionDetails) throw Error(reply.exceptionDetails.exception?.description ?? "WebView evaluation failed");
  return reply.result.value;
}

// This function runs in WebView2. Wrappers are confined to the probe window.
function instrument() {
  const box = document.querySelector(".ProseMirror");
  let fiber = box.parentElement[Object.keys(box.parentElement).find(key => key.startsWith("__reactFiber"))];
  let view;
  for (; fiber && !view; fiber = fiber.return) {
    for (let h = fiber.memoizedState; h; h = h.next) {
      if (h.memoizedState?.current?.dom === box) { view = h.memoizedState.current; break; }
    }
  }
  if (!view || document.visibilityState !== "visible") throw Error("Expected a visible mounted editor");
  const editable = [...box.children].filter(e => e.matches('p[data-kind="body"]') && e.lastChild?.nodeType === 3);
  const target = editable[Math.floor(editable.length / 2)];
  if (!target) throw Error("No editable paragraph with a plain text ending");
  box.focus();
  const selection = getSelection();
  selection.collapse(target.lastChild, target.lastChild.length);
  target.scrollIntoView({ block: "center" });
  const records = [], cpu = [], queue = [];
  let phase = "", active = false, pending = 0, category = "warmup";
  function wrap(obj, key, name) {
    const fn = obj[key];
    obj[key] = function (...args) {
      const prev = phase, t = performance.now();
      phase = name;
      try { return fn.apply(this, args); }
      finally { if (active) cpu.push([category, name, performance.now() - t]); phase = prev; }
    };
  }
  wrap(view, "dispatch", "dispatch");
  wrap(view, "updateState", "viewUpdate");
  for (const plugin of view.state.plugins) {
    if (plugin.spec.filterTransaction) wrap(plugin.spec, "filterTransaction", "guard");
    if (plugin.props.decorations) {
      wrap(plugin.props, "decorations", "decorations");
      const stateField = view.state.config.fields.find(f => f.name === plugin.key);
      if (stateField) wrap(stateField, "apply", "decorationState");
    }
  }
  // After updateState, the only top-level doc.forEach directly inside
  // dispatchTransaction in the baseline is markdownRows. Count full row walks.
  const proto = Object.getPrototypeOf(view.state.doc), originalEach = proto.forEach;
  proto.forEach = function (...args) {
    if (!active || this.type.name !== "doc" || phase !== "dispatch") return originalEach.apply(this, args);
    const t = performance.now();
    try { return originalEach.apply(this, args); }
    finally { cpu.push([category, "dispatchDocWalk", performance.now() - t]); }
  };
  const samplePath = document.querySelector(".file-path").title;
  let ownDraftKey;
  const put = IDBObjectStore.prototype.put;
  IDBObjectStore.prototype.put = function (...args) {
    if (this.name === "drafts" && args[0]?.doc?.file?.path === samplePath) ownDraftKey = args[0].owner;
    if (!active || this.name !== "drafts") return put.apply(this, args);
    const cat = category, t = performance.now(), depth = ++pending;
    this.transaction.addEventListener("complete", () => {
      pending--; queue.push([cat, depth, performance.now() - t]);
    }, { once: true });
    try { return put.apply(this, args); }
    finally { cpu.push([cat, "draftPutSync", performance.now() - t]); }
  };
  const nextFrameTask = fn => requestAnimationFrame(() => {
    const pair = new MessageChannel();
    pair.port1.onmessage = () => { fn(); pair.port1.close(); pair.port2.close(); };
    pair.port2.postMessage(0);
  });
  let lastKey;
  box.addEventListener("keydown", e => { lastKey = e.timeStamp; }, true);
  box.addEventListener("beforeinput", e => {
    if (!active || !e.data) return;
    const start = ["keys", "afterImage", "nativeIme"].includes(category) ? lastKey : e.timeStamp;
    if (start == null) return;
    const sample = { category, entered: performance.now() - start };
    const text = e.data;
    box.addEventListener("input", () => {
      sample.dom = performance.now() - start;
      const node = getSelection()?.focusNode;
      const at = getSelection()?.focusOffset;
      sample.matched = node?.nodeType === 3 && (node.textContent.slice(0, at).endsWith(text) || node.textContent.includes(text));
      nextFrameTask(() => { sample.frame = performance.now() - start; });
    }, { once: true });
    records.push(sample);
  }, true);
  let starts = 0, ends = 0, nativeStarts = 0, nativeEnds = 0, nativeHan = 0;
  box.addEventListener("compositionstart", () => { starts++; });
  box.addEventListener("compositionend", () => { ends++; });
  box.addEventListener("compositionstart", () => { if (category === "nativeIme") nativeStarts++; });
  box.addEventListener("compositionend", e => {
    if (category === "nativeIme") { nativeEnds++; nativeHan += (e.data.match(/\p{Script=Han}/gu) ?? []).length; }
  });
  const initial = target.textContent;
  const info = { rows: view.state.doc.childCount, protected: box.querySelectorAll(".axis-markdown-protected").length,
    editable: editable.length, chars: view.state.doc.textContent.length, webview: navigator.userAgent.match(/Edg\/[\d.]+/)?.[0] };
  window.axisInputProbe = {
    set(name) { category = name; active = true; },
    finish() { active = false; return { info, records, cpu, queue, starts, ends, nativeStarts, nativeEnds, nativeHan,
      textCorrect: target.textContent === initial + "w" + "k".repeat(32) + "中文输入".repeat(8),
      visible: document.visibilityState }; },
    afterImage() {
      const node = getSelection()?.focusNode;
      const row = node?.parentElement?.closest("[data-row-id]");
      return node?.textContent?.endsWith("z".repeat(16)) && row?.previousElementSibling?.classList.contains("axis-markdown-attachment");
    },
    hasOwnDraft() {
      if (!ownDraftKey) throw Error("No write was observed for this temporary sample");
      return new Promise((ok, no) => {
        const req = indexedDB.open("axis-editor-recovery");
        req.onerror = () => no(req.error);
        req.onsuccess = () => {
          const db = req.result, key = db.transaction("drafts").objectStore("drafts").getKey(ownDraftKey);
          key.onerror = () => { db.close(); no(key.error); };
          key.onsuccess = () => { db.close(); ok(key.result === ownDraftKey); };
        };
      });
    },
  };
}

async function key(letter) {
  const spec = { key: letter, code: "Key" + letter.toUpperCase(), windowsVirtualKeyCode: letter.toUpperCase().charCodeAt(0) };
  await send("Input.dispatchKeyEvent", { type: "keyDown", ...spec, text: letter });
  await send("Input.dispatchKeyEvent", { type: "keyUp", ...spec });
}

try {
  const shown = await evaluate('document.querySelector(".file-path")?.title');
  assert(shown && path.basename(shown) === "sample.md" && /^axis-input-perf-[\w-]+$/i.test(path.basename(path.dirname(shown)))
    && path.resolve(path.dirname(path.dirname(shown))).toLowerCase() === path.resolve(tmpdir()).toLowerCase(), "Expected %TEMP%/axis-input-perf-*/sample.md");
  await send("Page.bringToFront");
  await evaluate(`(${instrument})()`);
  await delay(220);
  await key("w");
  await delay(500);
  await evaluate('axisInputProbe.set("keys")');
  for (let i = 0; i < 32; i++) { await key("k"); await delay(35 + (i % 4) * 7); }
  await delay(300);
  await evaluate('axisInputProbe.set("composition")');
  for (let i = 0; i < 8; i++) {
    for (const value of ["z", "zh", "zhong", "中文"]) {
      await send("Input.imeSetComposition", { text: value, selectionStart: value.length, selectionEnd: value.length });
      await delay(45);
    }
    await send("Input.insertText", { text: "中文输入" });
    await delay(95);
  }
  await delay(500);
  const baseline = await evaluate("axisInputProbe.finish()");
  assert(baseline.textCorrect && baseline.starts === 8 && baseline.ends === 8, "Text or composition verification failed");
  let result = baseline;
  if (image) {
    await evaluate('axisInputProbe.set("afterImage")');
    await evaluate(`(async()=>{const canvas=document.createElement("canvas");canvas.width=canvas.height=4;
      const png=await new Promise(ok=>canvas.toBlob(ok,"image/png"));const data=new DataTransfer();
      data.items.add(new File([png],"probe.png",{type:"image/png"}));
      document.querySelector(".ProseMirror").dispatchEvent(new ClipboardEvent("paste",{clipboardData:data,bubbles:true,cancelable:true}));})()`);
    for (let i = 0; i < 16; i++) { await key("z"); await delay(45); }
    let ready = false;
    for (let i = 0; !ready && i < 100; i++) {
      await delay(100);
      ready = await evaluate('Array.from(document.querySelectorAll(".axis-markdown-attachment img")).some(i => i.complete && i.naturalWidth === 4 && i.naturalHeight === 4)');
    }
    assert(ready && await evaluate("axisInputProbe.afterImage()"), "Expected a decoded PNG followed by all sixteen keys at the caret");
    result = await evaluate("axisInputProbe.finish()");
  }
  if (nativeIndex >= 0) {
    const pid = options[nativeIndex + 1];
    assert(/^\d+$/.test(pid), "Expected the PID of this sample window");
    await evaluate('axisInputProbe.set("nativeIme")');
    execFileSync("powershell.exe", ["-NoProfile", "-File",
      fileURLToPath(new URL("./axis-editor-ime-keys.ps1", import.meta.url)), "-WindowProcessId", pid], { stdio: "inherit" });
    await delay(600);
    result = await evaluate("axisInputProbe.finish()");
    assert(result.nativeStarts === 8 && result.nativeEnds === 8 && result.nativeHan > 0, "Windows IME did not commit the eight candidate groups");
  }
  for (const category of ["keys", "composition", ...(image ? ["afterImage"] : []), ...(nativeIndex >= 0 ? ["nativeIme"] : [])]) {
    const samples = result.records.filter(x => x.category === category);
    assert(samples.length >= (category === "afterImage" ? 16 : 32) && samples.every(x => Number.isFinite(x.frame) && x.matched), "Incomplete samples: " + category);
  }
  assert.equal(result.visible, "visible", "The editor lost visibility during measurement");
  result.textCorrect = baseline.textCorrect;
  result.imageFollowupVerified = image;
  if (options.includes("--check-save")) {
    const digest = async () => createHash("sha256").update(await readFile(shown)).digest("hex");
    const before = await digest();
    async function shortcut(letter) {
      const spec = { key: letter, code: "Key" + letter.toUpperCase(), modifiers: 2, windowsVirtualKeyCode: letter.toUpperCase().charCodeAt(0) };
      await send("Input.dispatchKeyEvent", { type: "rawKeyDown", ...spec });
      await send("Input.dispatchKeyEvent", { type: "keyUp", ...spec });
    }
    async function waitStatus(status) {
      for (let i = 0; i < 80; i++) {
        if (await evaluate('document.querySelector("footer [role=status]")?.textContent') === status) return;
        await delay(100);
      }
      throw Error("Temporary file did not reach the expected save state");
    }
    const ownDraft = () => evaluate("axisInputProbe.hasOwnDraft()");
    assert(await ownDraft(), "Expected an on-disk recovery draft for this copy");
    await shortcut("s");
    await waitStatus("已保存");
    const saved = await digest();
    assert.notEqual(saved, before, "Saving did not change the temporary Markdown");
    assert(!(await ownDraft()), "Saving did not clear the recovery draft");
    await delay(650);
    await key("q");
    await waitStatus("未保存");
    await shortcut("z");
    await waitStatus("已保存");
    assert.equal(await digest(), saved);
    result.temporarySaveUndoDraftVerified = true;
  }
  await writeFile(output, JSON.stringify({ utc: new Date().toISOString(), ...result }, null, 2) + "\n");
  console.log(JSON.stringify({ rows: result.info.rows, samples: result.records.length, output }));
} finally { socket.close(); }
