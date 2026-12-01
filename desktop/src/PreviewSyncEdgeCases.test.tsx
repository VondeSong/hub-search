// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import type { Draft } from "./PreviewEditSync";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
const obsidian = { provider: "obsidian" as const, libraryId: "vault", documentId: "file", pageId: "file" };
const craft = { provider: "craft" as const, libraryId: "space", documentId: "doc", pageId: "subpage" };
function note(texts: string[], version: string): Draft {
  let offset = 0;
  return { identity: "file", version, rows: texts.map(text => {
    const row = { id: offset, text, group: 0 };
    offset += text.length + 2;
    return row;
  }) };
}
function editFirst(base: Draft, text: string): Draft {
  return { ...base, originalRows: base.rows, rows: [{ ...base.rows[0], text }, ...base.rows.slice(1)] };
}
function page(first: string, version: string, writable = true): Draft {
  return {
    identity: "subpage", version,
    base: [{ id: "row-one", markdown: first }, { id: "row-two", markdown: "Other plain paragraph" }],
    rows: [{ id: 0, text: first, group: writable ? 0 : null }, { id: 1, text: "Other plain paragraph", group: writable ? 0 : 1 }],
  };
}
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.resetModules();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
});

it("opens an Obsidian reading heading at its visible caret while leaving selections and links intact", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const {PreviewEditableBody} = await import("./PreviewEditableBody");
  vi.mocked(invoke).mockResolvedValue({...note(["另一段", "## 正文标题"], "r1"), layoutVersion:3});
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  try {
    await act(async () => root.render(createElement(PreviewEditableBody, {
      target:obsidian, result:{id:"file"} as import("./SearchTypes").SearchResult, onOpenOriginal() {},
      children:<div className="preview-document-obsidian"><h2>正文标题</h2><p><a href="#target">链接</a></p></div>,
    })));
    const heading = host.querySelector("h2")!;
    const selection = window.getSelection()!;
    const range = document.createRange();
    range.selectNodeContents(heading);
    selection.removeAllRanges();
    selection.addRange(range);
    await act(async () => { heading.click(); host.querySelector("a")!.click(); });
    expect(host.querySelector(".preview-block-editor")).toBeNull();
    selection.collapse(heading.firstChild, 2);
    await act(async () => heading.click());
    await act(async () => { await vi.dynamicImportSettled(); });
    const input = host.querySelector("textarea");
    expect(input?.value).toBe("正文标题");
    expect(input?.selectionStart).toBe(2);
    expect(document.activeElement).toBe(input);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it.each([1, 2])("opens the clicked Craft heading among %i matches while preserving link clicks and selection", async count => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const {PreviewEditableBody} = await import("./PreviewEditableBody");
  const label = "项目规范";
  const headings = Array.from({length: count}, (_, i) => "#".repeat(i + 1) + " **" + label + "**");
  const source: Draft = { identity: "subpage", version: "h1",
    base: headings.map((markdown, i) => ({ id: "heading-" + i, markdown })),
    rows: headings.map((text, id) => ({ id, group: null, text, editKind: "rich", rich: {level: id + 1, runs: [{start: id + 4, end: id + 8, marks: ["bold"]}] } })) };
  vi.mocked(invoke).mockResolvedValue(source);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  try {
    await act(async () => root.render(createElement(PreviewEditableBody, {
      target: craft, result: { id: "doc" } as import("./SearchTypes").SearchResult, onOpenOriginal() {},
      children: <div className="preview-document-craft">{source.rows.map(r => createElement(r.id === 0 ? "h1" : "h2", {key: r.id}, <strong>{label}</strong>))}<p><a href="#child">打开</a></p></div>,
    })));
    host.querySelector("a")!.click();
    const strong = host.querySelectorAll("strong")[count - 1];
    const selection = window.getSelection()!;
    const range = document.createRange();
    range.selectNodeContents(strong);
    selection.addRange(range);
    strong.click();
    expect(host.querySelector(".preview-block-editor")).toBeNull();
    selection.removeAllRanges();
    await act(async () => strong.click());
    await act(async () => { await vi.dynamicImportSettled(); });
    const input = host.querySelector('[role="textbox"]');
    expect(input).toBe(document.activeElement);
    expect(input?.textContent).toBe(label);
    expect(input?.getAttribute("aria-label")).toBe(`编辑第 ${count} 段文字`);
    expect(vi.mocked(invoke).mock.calls.filter(([name]) => name === "commit_craft_preview_blocks")).toHaveLength(0);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it.each(["cold", "polling", "cached"])("keeps the reading body available and uses one source read on %s editor opens", async mode => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  const {PreviewEditableBody} = await import("./PreviewEditableBody");
  const result = {id: "doc", documentId: "doc", pageId: "subpage"} as import("./SearchTypes").SearchResult;
  let finish!: (draft: Draft) => void;
  const source = new Promise<Draft>(resolve => { finish = resolve; });
  vi.mocked(invoke).mockImplementation(async name => {
    if (name === "load_craft_preview_blocks") return source;
  });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(createElement(PreviewEditableBody, {
      target: craft, result, onOpenOriginal() {}, children: createElement("article", null, "Readable while opening")
    })));
    if (mode !== "cold") await vi.waitFor(() => expect(invoke).toHaveBeenCalledWith("load_craft_preview_blocks", expect.anything()), {timeout: 3500});
    if (mode === "cached") await act(async () => finish(page("Live paragraph", "v1")));
    await act(async () => { host.querySelector("button")!.click(); await vi.dynamicImportSettled(); });
    if (mode !== "cached") {
      expect(host.querySelector("article")?.textContent).toBe("Readable while opening");
      await act(async () => finish(page("Live paragraph", "v1")));
    }
    expect(host.textContent).toContain("Live paragraph");
    expect(host.textContent).not.toContain("Readable while opening");
    const close = [...host.querySelectorAll("button")].find(button => button.textContent === "返回阅读")!;
    await act(async () => close.click());
    await act(async () => host.querySelector("button")!.click());
    expect(host.textContent).toContain("Live paragraph");
    expect(vi.mocked(invoke).mock.calls.filter(([name]) => name === "load_craft_preview_blocks")).toHaveLength(1);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.restoreAllMocks();
  }
});

it.each([
  { base: ["Same", "Same", "Third"], remote: ["Same", "External", "Third"] },
  { base: ["First", "Second", "Third"], remote: ["First", "First", "Third"] },
  { base: ["First", "Second", "Third"], remote: ["Second", "Third", "First"] },
])("retains the local draft and never commits with an ambiguous paragraph $base -> $remote", async ({base, remote}) => {
  vi.useFakeTimers();
  const sync = await import("./PreviewEditSync");
  const before = note(base, "base");
  const after = note(remote, "external");
  const writes: unknown[] = [];
  vi.mocked(invoke).mockImplementation(async (name, args) => {
    if (name === "load_preview_blocks") return after;
    writes.push(args);
    return {};
  });
  sync.queueEdit(obsidian, editFirst(before, "First edited"));
  sync.syncNow(obsidian);
  await vi.advanceTimersByTimeAsync(100);
  expect(sync.getSyncSnapshot(obsidian).phase).toBe("conflict");
  const review = await sync.reviewNoteRecovery(obsidian);
  expect(review.differences.length).toBeGreaterThan(0);
  expect(review.merged).toBeUndefined();
  expect(() => sync.applyNoteRecovery(obsidian, {...review, merged: {...after, rows: editFirst(after, "First edited").rows}})).toThrow();
  await vi.advanceTimersByTimeAsync(10001);
  expect(writes).toEqual([]);
  expect(sync.pendingDraft(obsidian)?.rows[0].text).toBe("First edited");
  expect(after.rows.map(row => row.text)).toEqual(remote);
});

it("rechecks the reviewed Obsidian version when a paragraph moves after the user saw the proposal", async () => {
  vi.useFakeTimers();
  const sync = await import("./PreviewEditSync");
  const base = note(["First", "Second"], "base");
  let remote = base;
  let attempts = 0;
  vi.mocked(invoke).mockImplementation(async (name) => {
    if (name === "load_preview_blocks") return remote;
    attempts++;
    throw Error("unknown write acknowledgement");
  });
  sync.queueEdit(obsidian, editFirst(base, "First edited"));
  sync.syncNow(obsidian);
  await vi.advanceTimersByTimeAsync(10000);
  expect(sync.getSyncSnapshot(obsidian).phase).toBe("conflict");
  const review = await sync.reviewNoteRecovery(obsidian);
  expect(review.merged?.rows[0].text).toBe("First edited");
  remote = note(["Second", "First"], "moved-during-review");
  sync.applyNoteRecovery(obsidian, review);
  await vi.advanceTimersByTimeAsync(10000);
  expect(attempts).toBe(1);
  expect(sync.getSyncSnapshot(obsidian).phase).toBe("conflict");
  expect(remote.rows.map(r => r.text)).toEqual(["Second", "First"]);
});

it("keeps the Craft decision available when the same native block turns read-only after a write receipt", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const sync = await import("./PreviewEditSync");
  const { default: Editor } = await import("./PreviewBlockEditor");
  const base = page("First plain paragraph", "base");
  const external = page("Remote formatted block", "external", false);
  let remote = base;
  let commits = 0;
  vi.mocked(invoke).mockImplementation(async (name) => {
    if (name === "load_craft_preview_blocks") return remote;
    if (name === "commit_craft_preview_blocks") {
      remote = external;
      commits++;
    }
  });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(createElement(Editor, {...craft, onClose() {}, onOpenOriginal() {}})));
    await act(async () => {
      sync.queueEdit(craft, {...base, rows:[{...base.rows[0], text:"Local edited paragraph"},base.rows[1]]});
      sync.syncNow(craft);
      await vi.advanceTimersByTimeAsync(150);
    });
    expect(commits).toBe(1);
    expect(sync.getSyncSnapshot(craft).phase).toBe("conflict");
    const draft = sync.pendingDraft(craft);
    expect(draft?.conflicts?.["row-one"]).toEqual({base:"First plain paragraph", local:"Local edited paragraph", remote:"Remote formatted block"});
    const sourceDecision = host.querySelector('[aria-label*="来源版本"]');
    const structureDecision = [...host.querySelectorAll("button")].some(b => b.textContent?.includes("采用来源位置"));
    console.info("Craft read-only conflict evidence", {commits, conflict: sync.getSyncSnapshot(craft).hasCraftConflicts,
      readOnly: host.querySelector("pre")?.getAttribute("aria-label"), sourceDecision: !!sourceDecision, structureDecision,
      clipboard: [...host.querySelectorAll("button")].some(b => b.textContent === "复制本机文本"),
      remoteTextVisible: host.textContent?.includes("Remote formatted block")});
    expect(sourceDecision).toBeTruthy();
    expect(host.querySelector('[aria-label*="保留第 1 段本机修改"]')).toBeNull();
    expect([...host.querySelectorAll("button")].some(b => b.textContent === "复制本机文本")).toBe(true);
    await act(async () => {
      (sourceDecision as HTMLButtonElement).click();
      sync.syncNow(craft);
      await vi.advanceTimersByTimeAsync(150);
    });
    expect(commits).toBe(1);
    expect(sync.pendingDraft(craft)).toBeUndefined();
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it.each([false, true])("skips an undone Obsidian write and attributes the version correctly (external save: %s)", async (externalSave) => {
  vi.useFakeTimers();
  const sync = await import("./PreviewEditSync");
  let remote = note(["First", "Second"], "base");
  const events: [string, string][] = [];
  const listener = (e: Event) => {
    const {source, version} = (e as CustomEvent).detail;
    events.push([source,version]);
  };
  window.addEventListener("hub:preview-blocks-committed", listener);
  vi.mocked(invoke).mockImplementation(async (name, args) => {
    if (name === "load_preview_blocks") return remote;
    const texts = (args as Draft).rows.map(row => row.text);
    if (texts[0] !== remote.rows[0].text) remote = note(texts, "saved");
    return {version:remote.version,indexFlushed:true};
  });
  try {
    const base = await sync.readSource(obsidian);
    sync.queueEdit(obsidian, editFirst(base, "Edited"));
    sync.syncNow(obsidian);
    await vi.advanceTimersByTimeAsync(150);
    expect(events).toEqual([["local","saved"]]);
    const prior = await sync.readSource(obsidian);
    sync.queueEdit(obsidian, editFirst(prior, "Undo this edit"));
    sync.queueEdit(obsidian, prior);
    if (externalSave) remote = note(["External edit", "Second"], "external");
    sync.syncNow(obsidian);
    await vi.advanceTimersByTimeAsync(150);
    expect(sync.getSyncSnapshot(obsidian).phase).toBe("synced");
    expect(events).toEqual(externalSave ? [["local", "saved"], ["external", "external"]] : [["local", "saved"]]);
    expect(vi.mocked(invoke).mock.calls.filter(([name]) => name === "commit_preview_blocks")).toHaveLength(1);
  } finally {
    window.removeEventListener("hub:preview-blocks-committed", listener);
  }
});

it("opens adjudication if a block already read back is edited before a multi-block Craft batch ends", async () => {
  vi.useFakeTimers();
  const sync = await import("./PreviewEditSync");
  const base = page("Original A", "base");
  let remote = base;
  let commits = 0;
  vi.mocked(invoke).mockImplementation(async (name) => {
    if (name === "load_craft_preview_blocks") return remote;
    if (name === "commit_craft_preview_blocks") {
      commits++;
      if (commits === 1) remote = page("Hub A", "first-confirmed");
      else if (commits === 2) {
        const fresh = page("Parallel A", "both");
        remote = { ...fresh, base:[fresh.base![0],{id:"row-two",markdown:"Hub B"}],
          rows:[fresh.rows[0],{...fresh.rows[1],text:"Hub B"}]};
      } else throw Error("Unexpected retry");
    }
  });
  sync.queueEdit(craft, {...base, rows:[{...base.rows[0],text:"Hub A"},{...base.rows[1],text:"Hub B"}]});
  sync.syncNow(craft);
  await vi.advanceTimersByTimeAsync(150);
  expect(commits).toBe(2);
  expect(remote.rows.map(r => r.text)).toEqual(["Parallel A","Hub B"]);
  const snapshot = sync.getSyncSnapshot(craft);
  console.info("Craft multi-block race evidence", {phase: snapshot.phase, hasDraft: !!sync.pendingDraft(craft), commits});
  expect(snapshot.phase).toBe("conflict");
  const draft = sync.pendingDraft(craft)!;
  expect(draft.conflicts?.["row-one"]?.local).toBe("Hub A");
  sync.queueEdit(craft, {...draft, conflicts:{}, rows:remote.rows});
  sync.syncNow(craft);
  await vi.advanceTimersByTimeAsync(10000);
  expect(commits).toBe(2);
  expect(sync.pendingDraft(craft)).toBeUndefined();
});

it("refreshes the reading body when the same external revision succeeds in refreshing the cache on retry", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  const sync = await import("./PreviewEditSync");
  const {PreviewEditableBody} = await import("./PreviewEditableBody");
  const {usePreviewController} = await import("./usePreviewController");
  const result = { id:"file", entityKey:"file", libraryId:"vault", spaceId:"vault", documentId:"file",
    title:"Test note", provider:"obsidian", sourceType:"obsidian_markdown", contentType:"obsidian_markdown",
    libraryName:"Vault", spaceName:"Vault", path:"Test note.md", matchField:"title", matchCount:1, matchTerms:[], subMatches:[], snippet:"" } as import("./SearchTypes").SearchResult;
  let body = "Old cache";
  let refreshes = 0;
  const version = note(["New body"], "external");
  vi.mocked(invoke).mockImplementation(async name => {
    if (name === "local_document") return body;
    if (name === "load_preview_blocks") {
      refreshes++;
      if (refreshes === 1) return {...version, indexFlushed:false, cacheUpdated:false, indexWarning:"缓存刷新失败"};
      body = "New body";
      return {...version, indexFlushed:true, cacheUpdated:true};
    }
  });
  function Reader() {
    const {preview} = usePreviewController({selected:result, results:[], selectedIndex:0, selectedMatchTerms:[],
      showPreviewPane:true,showOperationStatus(){}});
    return createElement(PreviewEditableBody,{result,target:obsidian,onOpenOriginal(){},children:createElement("output",null,preview)});
  }
  const host = document.createElement("div");
  document.body.append(host);
  const root=createRoot(host);
  try {
    sync.observeVersion(obsidian,"base");
    await act(async () => root.render(createElement(Reader)));
    await act(async () => vi.advanceTimersByTimeAsync(1100));
    expect(sync.getSyncSnapshot(obsidian).phase).toBe("synced_index_warn");
    expect(host.querySelector("output")?.textContent).toBe("Old cache");
    await act(async () => vi.advanceTimersByTimeAsync(10000));
    expect(refreshes).toBe(2);
    expect(sync.getSyncSnapshot(obsidian).phase).toBe("synced");
    console.info("Cache retry evidence", {phase:sync.getSyncSnapshot(obsidian).phase, cache:body, preview:host.querySelector("output")?.textContent});
    expect(host.querySelector("output")?.textContent).toBe("New body");
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.restoreAllMocks();
  }
});

it.each(["native subtitle", "stale heading", "stale bold range"])("checks the rendered style of even a unique text match (%s)", async mode => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const {PreviewEditableBody} = await import("./PreviewEditableBody");
  const text = "**项目**规范";
  const source: Draft = {identity: "subpage", version: "v2",
    base: [{id: "block", markdown: text, textStyle: mode === "stale heading" ? "heading" : "subtitle"}],
    rows: [{id: 0, text, group: null, editKind: "rich", rich: {runs: [
      {start: 2, end: 4, marks: ["bold"]}, {start: 6, end: 8, marks: []},
    ]}}]};
  vi.mocked(invoke).mockResolvedValue(source);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  try {
    await act(async () => root.render(createElement(PreviewEditableBody, {target: craft,
      result: {id: "doc"} as import("./SearchTypes").SearchResult, onOpenOriginal() {},
      children: <div className="preview-document-craft"><h2>{mode === "stale bold range"
        ? <>项目<strong>规范</strong></> : <><strong>项目</strong>规范</>}</h2></div>})));
    await act(async () => host.querySelector("h2")!.click());
    await act(async () => { await vi.dynamicImportSettled(); });
    expect(host.querySelector(".preview-block-editor")).toBeTruthy();
    if (mode === "native subtitle") expect(host.querySelector("h2 [role=textbox]")).toBe(document.activeElement);
    else expect(host.querySelector("[role=textbox]")).toBeNull();
  } finally { await act(async () => root.unmount()); host.remove(); }
});

it.each(["h2","bullet","quote","task"] as const)("opens a native v3 Craft %s without a legacy edit group", async blockStyle=>{
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  const {PreviewEditableBody}=await import("./PreviewEditableBody");
  const text="ReadyHeading";
  const row={id:0,text,group:null,blockStyle,depth:0,...(blockStyle==="task" ? {checked:false} : {})};
  const prefix={h2:"## ",quote:"> ",bullet:"- ",task:"- [ ] "}[blockStyle];
  const base={id:"native",type:"text",textStyle:blockStyle==="h2" ? "h2" : "body",markdown:prefix+text,
    ...(blockStyle==="quote" ? {decorations:["quote"]} : blockStyle==="h2" ? {} : {listStyle:blockStyle}),
    ...(blockStyle==="task" ? {taskInfo:{state:"todo"}} : {})};
  vi.mocked(invoke).mockResolvedValue({identity:"subpage",version:"v3",layoutVersion:3,base:[base],rows:[row],originalRows:[row]});
  const children=blockStyle==="h2"? <h2>{text}</h2> : blockStyle==="quote"? <blockquote><p>{text}</p></blockquote>
    : <ul><li>{blockStyle==="task" && <input type="checkbox" disabled/>}{text}</li></ul>;
  const host=document.body.appendChild(document.createElement("div"));
  const root=createRoot(host);
  try {
    await act(async()=>root.render(<PreviewEditableBody target={craft} result={{id:"doc"} as import("./SearchTypes").SearchResult} onOpenOriginal={()=>{}}>
      <div className="preview-document-craft">{children}</div></PreviewEditableBody>));
    const line=host.querySelector("h2,p,li") as HTMLElement;
    window.getSelection()?.collapse(line.lastChild,3);
    await act(async()=>line.click());
    await act(async()=>{await vi.dynamicImportSettled();});
    const input=host.querySelector("textarea");
    expect(input?.value).toBe(text);
    expect(input?.selectionStart).toBe(3);
    expect(document.activeElement).toBe(input);
  } finally {await act(async()=>root.unmount());host.remove();}
});
