# 桌面正文双向编辑同步交互方案

## 当前桌面预览的编辑范围

只有已接入的本地 Obsidian Markdown 笔记开放正文编辑。搜索、收藏和资料库共用此规则。打开铅笔或点击可编辑正文后，可以改字、拆段、拖动并保存到原文件；遇到外部并发修改时沿用草稿和冲突处理。

### 桌面文档编辑器

点标题旁的铅笔打开全宽编辑页，点笔记正文则在预览栏原位编辑。「全宽编辑」和「返回预览栏」切换同一份文档，保留选区和草稿。「返回阅读」回到原来浏览的位置。搜索、收藏和资料库共用这个入口。

在一篇笔记中可以跨段选择、替换和撤销，使用 Ctrl+B、Ctrl+I 修改粗斜体，通过块手柄移动同一可编辑区域内的段落。已有 Markdown 链接和带别名双链保留原目标。复杂表格、嵌入等作为受保护的阅读内容；跨越保护块的替换整次拒绝。保存时核对文件身份与原版本，由本地写回层保留未修改的 Markdown、文件属性和换行。已存在的旧格式草稿按创建时的布局版本恢复。

本地原型左下的「Markdown 编辑体验」使用和桌面相同的组件。开发服务启动后可打开 [示例页面](http://localhost:1420/markdown-editor.html)。示例的修改仅在本页保留；实际文件编辑从 Axis 客户端的笔记预览进入。

Craft 预览用于阅读、划选、导航和打开来源。需要修改文档时使用「在 Craft 中打开」。取消桌面预览对 Craft 原件的写入，原因是远端块的并发修改、格式和身份校验带来的维护与恢复成本。已有的 Craft 编辑草稿不再展示、恢复或重试。原有记录留在本机，加载预览和刷新索引只读取 Craft 来源。

验收覆盖搜索、收藏和资料库中的 Craft 阅读、旧草稿在启动及恢复联网时的行为、原生写入入口关闭，以及本地 Obsidian 原件的编辑与保存。

## 历史方案与验收基线

以下记录保留了两个来源曾共用块编辑器时的设计和验收条件。涉及 Craft 本地编辑、写回或草稿的条款已退役。

### 正文块的连续编辑与拖放

在桌面搜索、收藏和资料库预览中，用标题栏铅笔打开整页编辑。阅读时也可点击能够唯一定位的正文或标题，从点击处继续输入。划选文字沿用摘录操作，链接沿用来源导航。首次读取期间保留阅读正文。编辑页在块旁提供添加、拖柄和更多操作，正文保持与阅读时相同的排列。

| 操作 | 交互与写回验收 |
| --- | --- |
| 跨段选取与复制 | 在编辑页的正文展示状态，从首段中部拖到第三段中部，或从末端反向拖回。Ctrl+C 只复制所选文字，保留段落间的换行和空段。普通正文保留支持的行内格式，跨受保护块时复制可见文字。单击正文进入该块编辑。跨块选区按 Ctrl+X 时正文保持原样；复制和取消选区均不创建草稿、来源写回或撤销记录。 |
| 连续输入 | 在支持结构编辑的块内，Enter 从光标处拆分或替换选区，新块获得焦点。段首 Backspace 将可合并的相邻文本接回上一块。中文输入法确认候选时保留原块。 |
| 多行粘贴 | 在项目符号或编号列表中粘贴至少两条同类平级条目，沿用目标列表的一层标记，保留选区两侧正文和剪贴板中的空行。按一次 Ctrl+Z 回到原块并恢复原选区，接着按 Ctrl+Y 或 Ctrl+Shift+Z，光标回到末条粘入文字与原后缀之间。嵌套或混合标记按原字符保留，写回遵循来源的结构保护。 |
| 变换块 | 输入 `/`，用方向键或鼠标选择正文、三级标题、项目列表、编号、待办或引用。待办状态与来源一起保存。块菜单支持添加、创建副本、删除和撤销。 |
| 拖放与缩进 | 拖动左侧手柄时显示目标位置。可以落在另一块前、后，或进入支持嵌套的目标。移动父项时带上子项。Tab、Shift+Tab 和键盘移动提供相应操作。 |
| 保存后继续编辑 | 来源确认后仍可撤销或重做。确认期间继续输入时保留光标和新文字。发生并发修改时保留草稿，裁决前保持来源版本。 |
| 来源保真 | Obsidian 保留原件换行、日志边界、块引用和受保护的 Markdown。编号列表按实际 Markdown 解析层级验收。Craft 按原生块 ID 核验操作和返回结果，保留富文本、子页、链接及受保护元数据。 |

普通结构块支持回车分段。Obsidian 普通正文还支持 Shift+Enter 软换行。Craft 页面标题、子页标题、受保护的富文本片段和旧布局的单行输入只支持原位改字，回车结束后焦点回到原处。含子页或富文本的 Craft 页面也可在末尾追加普通正文。在真实验收页上，分别核对分段前后原件、保存后撤销、原始块身份和既有草稿。交互参照 [Notion 的块编辑说明](https://www.notion.com/help/writing-and-editing-basics)。

### 双来源块编辑体验（历史）

点击标题栏铅笔后，阅读正文在首次载入期间继续可见。已取得的同页近期版本或正在进行的读取可供编辑器复用。点击普通段落原位输入，悬停段落或用键盘聚焦时，左侧显示拖柄，右侧提供段落操作。键盘可用 Alt 加上下方向键调整顺序。

Obsidian 日志的同步注释留在原文件。段落按可安全修改的文本范围写回，原有草稿继续使用建立时的段落布局。Craft 标题、高亮、子页和块链接显示为文档内容。同级可移动块按来源 ID 排序，保留子页身份和格式。可编辑文字与可移动位置分别由原生端核验。

在 Craft 阅读页，点文档名称可改名，点章节标题或正文可直接进入该块输入。遇到同名块时按来源顺序核对，节选无法准确定位时打开完整编辑页供选择。划选文字继续用于摘录，阅读链接继续用于导航。也可用铅笔进入编辑，在原位点子页标题、高亮文字或链接名称改字。原件保留标题级别、高亮颜色、链接目标和子页身份。分隔线继续支持同级拖动。

同步以原生块 ID 定位，每次写入后重新读取来源。不同块的改动独立处理；同一富文本块两端同时改字时显示两版，保留本机草稿。若来源已改变链接目标或格式结构，只能采用来源或复制本机文字重新编辑。

验收时分别检查首次打开、阅读轮询中打开和已有缓存时打开，确认点击前后正文可见、同一次读取可复用。对真实日志和含子页的 Craft 目录核对可见文本、拖柄和原件身份；用定向测试验证写回、撤销和不允许跨越的结构边界。

以下方案基于对 `AGENTS.md`、桌面端现有实现（[PreviewEditableBody.tsx](../src/PreviewEditableBody.tsx)、[PreviewEditSync.ts](../src/PreviewEditSync.ts)、[PreviewBlockEditor.tsx](../src/PreviewBlockEditor.tsx)、[PreviewCraftMerge.ts](../src/PreviewCraftMerge.ts)、[PreviewPane.tsx](../src/PreviewPane.tsx)、[usePreviewController.ts](../src/usePreviewController.ts)、[App.tsx](../src/App.tsx)、[LibraryBrowse.tsx](../src/LibraryBrowse.tsx)、[LibraryDualPaperView.tsx](../src/LibraryDualPaperView.tsx)、[main.tsx](../src/main.tsx)）、Rust 后端写回与索引链路（[preview_block_edit.rs](../src-tauri/src/preview_block_edit.rs)、[craft.rs](../src-tauri/src/preview_block_edit/craft.rs)、[obsidian_edit.rs](../src-tauri/src/obsidian_edit.rs)、[lib.rs](../src-tauri/src/lib.rs)）及既有原型与设计（[PreviewBlockDemo.tsx](file:///D:/03_Resources/Software/Apps/Craft/search/sites/hub-workspace/app/PreviewBlockDemo.tsx)、[ASSISTANT_SITE_ALIGNMENT_20261111.md](../docs/ASSISTANT_SITE_ALIGNMENT_20261111.md)）的源码核查整理，供 Astra 实施、Sol Max 独立验收。

---

## 一、现状盘点与已确认问题

### 1. 真实调用链路与已有基础
- **挂载入口**：[PreviewPane.tsx](../src/PreviewPane.tsx#L246) 在 `runtimeCapabilities.desktop && !taskPreview && !ocrImagePreview && !pdfPreview` 时通过 [editableTarget](../src/PreviewEditableBody.tsx#L18) 判定可编辑目标，并以 `key={JSON.stringify(editTarget)}` 挂载 [PreviewEditableBody](../src/PreviewEditableBody.tsx#L32)（已保证同一 Craft 页面切换相邻搜索命中 chunk 时编辑器不卸载）。
- **后台队列与持久化**：[PreviewEditSync.ts](../src/PreviewEditSync.ts#L112) 已实现本机草稿节流（1s 防抖 / 5s 上限）写入 `UserProfileStorage`（`hub.preview-outbox.*`）、远端同步节流（3s 防抖 / 15s 上限）、应用退出前落盘（[main.tsx](../src/main.tsx#L31)）、Craft 逐块三方合并与步骤回执校验（[PreviewCraftMerge.ts](../src/PreviewCraftMerge.ts)）、Obsidian Windows 句柄锁写回与差异恢复。
- **既有原型对照**：[PreviewBlockDemo.tsx](file:///D:/03_Resources/Software/Apps/Craft/search/sites/hub-workspace/app/PreviewBlockDemo.tsx) 演示了 1s/5s 本机落盘、3s/15s 同步、同段/顺序冲突暂停、IME 组合暂停与多标签页双向同步；[ASSISTANT_SITE_ALIGNMENT_20261111.md](../docs/ASSISTANT_SITE_ALIGNMENT_20261111.md#L38) 确立了“保留原文/frontmatter、写后读回与索引状态分别记录、结果未知只核对不盲目覆盖”的核心原则。

### 2. 当前实现中已确认的 7 类核心问题
1. **键盘冲突与快捷键误触发（高危）**
   - [PreviewBlockEditor.tsx](../src/PreviewBlockEditor.tsx#L322) 未声明 `data-hub-keyboard-scope` 且未处理 `Escape`；在搜索/收藏/任务预览编辑态按 `Esc` 会直接落入 [App.tsx](../src/App.tsx#L777) 触发**隐藏主窗口或退出专注模式**。
   - [PreviewBlockEditor.tsx](../src/PreviewBlockEditor.tsx#L288) 排序后 `region.current?.focus()` 将焦点放到 `<section tabIndex={-1}>`，该节点不在 [AppKeyboardScope.ts](../src/AppKeyboardScope.ts#L1) 的 `nativeKeyboardControls` 中，导致搜索视图内按 `↑/↓/Home/End/Enter/字母键` 会被 [App.tsx](../src/App.tsx#L865) 劫持为**切换搜索结果或抢焦点回搜索框**。
2. **入口与视觉割裂**
   - 仅资料库单页白纸（`libraryPaper`）向 `PreviewEditableBody` 传入 `renderHeader`，使用铅笔图标按钮（[PreviewEditableBody.tsx](../src/PreviewEditableBody.tsx#L98)）；搜索预览、收藏白纸等其他桌面预览场景退化为无样式裸 `<button>编辑正文块</button>`，且 [LibraryBrowse.css](../src/LibraryBrowse.css#L779) 的编辑器按钮样式未覆盖非资料库场景。
   - 阅读态完全不展示当前文档的「未同步草稿 / 同步中 / 冲突暂停」状态；切出再切回时用户无法感知草稿存在或已暂停。
3. **缺少闭环操作（打开原件 / 立即同步 / 手动重试 / 放弃草稿）**
   - [PreviewEditableBody.tsx](../src/PreviewEditableBody.tsx#L110) 传入了 `onOpenOriginal`，但 [PreviewBlockEditor.tsx](../src/PreviewBlockEditor.tsx#L119) **未接收也未使用**；冲突、结构变化、只读块或超限文件无法直接跳原件处理。
   - 缺少手动「立即同步 / 重试」（含 `Ctrl/Cmd+S`）；无脏草稿时点击「重新读取原件」仍强制二次确认；恢复旧版草稿（`hub.preview-edit.*`）后无「立即同步 / 放弃」按钮。
4. **Rust 写回与索引回流断层**
   - **Craft 索引未即时刷新**：[craft.rs](../src-tauri/src/preview_block_edit/craft.rs#L169) 在 `refresh_cache=true` 时调用 `persist_document_batch` 仅写入 SQLite 并将 `upsert_lexical` 放入 `index_jobs`，**未调用 `flush_index_jobs`**，导致改完 Craft 后立即搜索新词滞后。
   - **Craft 写回缺会话续期**：[craft.rs](../src-tauri/src/preview_block_edit/craft.rs#L217) `commit_craft_preview_blocks` 直接调用 `session_for_space`，未像 `load_craft_preview_blocks` 那样对缺失/过期会话执行 `refresh_craft_session` 自动续期。
   - **Obsidian 索引刷新结果被吞且重复扫描**：[preview_block_edit.rs](../src-tauri/src/preview_block_edit.rs#L199) 无论索引刷新成功或失败均返回 `Ok(String)` 且固定文案为“目标索引状态尚未核实”；[PreviewEditSync.ts](../src/PreviewEditSync.ts#L430) 完全丢弃返回值，随后又在 `readSource(t, true)` 重复调用一次 `sync_obsidian_changed_paths_database`。
   - **回流监听覆盖不全**：`hub:preview-blocks-committed` 无事件载荷，[usePreviewController.ts](../src/usePreviewController.ts#L102) 每次无差别清空 24 条文档缓存，且 [LibraryDualPaperView.tsx](../src/LibraryDualPaperView.tsx#L17) 未监听该事件。
5. **状态表达单一，同步机缺少结构化订阅**
   - [PreviewEditSync.ts](../src/PreviewEditSync.ts#L77) 仅发送纯文本 `message`，无法区分“本机保存中 / 待同步 / 同步中 / 离线暂存 / 可自动重试错误 / 冲突暂停 / 已保存但索引待刷新”。
6. **撤销与输入态细节缺陷**
   - [PreviewBlockEditor.tsx](../src/PreviewBlockEditor.tsx#L359) 撤销按钮依赖 `history.current.length`（ref），缺少重做（Redo），且每次收到 `hub:preview-sync` 携带 `draft` 就直接清空撤销栈。
   - 段落按钮与排序控件缺少带段号的无障碍名称，只读块未说明受限原因，[PreviewSelectionActions.tsx](../src/PreviewSelectionActions.tsx#L42) 在编辑态下仍可能对只读块划词弹出阅读浮条。
7. **桌面/Android 平台越界隐患**
   - [main.tsx](../src/main.tsx#L91) 写为 `if (!quickAssistant) startPreviewSync();`，**缺少 `runtimeCapabilities.desktop` 守卫**，在 Android 上也会初始化预览同步 outbox 与 `online` 监听。

---

## 二、桌面双向编辑同步交互方案

### 1. 统一状态模型（[PreviewEditSync.ts](../src/PreviewEditSync.ts)）

将当前纯文本状态升级为结构化 `PreviewSyncSnapshot`，对外提供同步查询、订阅与显式动作 API：

```ts
export type PreviewSyncPhase =
  | "idle"              // 无本地草稿，与来源一致
  | "dirty"             // 有未落盘的本机编辑
  | "saved_local"       // 已落盘到 UserProfileStorage，等待自动同步或用户手动同步
  | "syncing"           // 正在与来源核对 / 写回 / 回读
  | "synced"            // 来源写回并回读核验成功，缓存与索引均已刷新
  | "synced_index_warn" // 原件已保存并回读核验，但搜索索引刷新失败/待刷新（不阻塞编辑，提供提示）
  | "offline"           // Craft 离线，草稿已落盘本机，联网后自动继续
  | "retry_scheduled"   // 临时失败（网络/文件短暂占用/Craft 限流等），已排期退避重试，允许立即重试
  | "conflict"          // 冲突暂停（同段冲突/结构变化/身份变更/Obsidian 写后回读异常），需用户决策
  | "blocked";          // 规则或环境受限暂停（只读块/非纯文本/超 48KB/权限不足/连续拒绝）

export type PreviewSyncSnapshot = {
  key: string;
  phase: PreviewSyncPhase;
  message: string;
  updatedAt: number;
  hasDraft: boolean;
  canRetry: boolean;
  canSyncNow: boolean;
  needsReview: boolean;         // Obsidian 差异恢复可用
  hasCraftConflicts: boolean;   // Craft 逐段/顺序冲突存在
  retryAt?: number;             // 下次自动重试时间戳
  indexWarning?: string;        // 原件已写入但索引未完成刷新时的明确说明
  lastCommittedVersion?: string;
};
```

新增导出 API：
- `getSyncSnapshot(target: Target): PreviewSyncSnapshot`
- `subscribePreviewSync(target: Target, listener: (snap: PreviewSyncSnapshot, draft?: Draft) => void): () => void`
- `syncNow(target: Target): void`（取消防抖等待，立即触发 `deliver`；若处于 `retry_scheduled` / `offline` / `blocked` 中可重试态则解除等待并立即执行）
- `discardDraft(target: Target): Promise<Draft>`（非 `busy` 时拉取最新来源并清理 outbox 与旧版草稿键）
- `listPendingTargets(): PreviewSyncSnapshot[]`（供退出前检查或跨条目状态展示使用）

---

### 2. 九大交互域完整设计与源码落点

#### （1）编辑入口与只读边界
- **统一桌面入口位置**：
  - 所有桌面 `PreviewPane` 场景（搜索预览、资料库单页白纸、收藏白纸、任务关联的非任务文档）统一在标题行（[PreviewTitle.tsx](../src/PreviewTitle.tsx) 的 `actions` 槽位）展示一致的编辑入口按钮（`Pencil` 图标 + 语义 `aria-label="编辑正文块"` + `title="编辑正文块"`），消除非资料库视图的裸按钮割裂。
  - 若当前文档存在未完成同步的草稿（`phase` 为 `dirty / saved_local / syncing / offline / retry_scheduled / conflict / blocked`），阅读态标题行紧邻编辑按钮显示紧凑状态胶囊（如「待同步」「同步中」「离线已保存」「同步冲突 · 去处理」），点击该胶囊直接进入编辑态并定位到首个冲突或状态栏。
- **不可编辑与部分可编辑的诚实提示**：
  - 严格遵守各来源真实能力（见第三节矩阵），不支持的来源（飞书、滴答清单、Hub 内置阅读/闪卡、PDF/OCR/附件、任务预览）**不显示编辑按钮**，避免虚假入口。
  - 编辑器按原生返回的能力显示可编辑文字及拖柄。Craft 章节标题、子页标题和已识别的富文本支持原位改字；复杂块继续按阅读样式呈现。混排文档保留视觉层级，不为每个结构块重复添加“只读”前缀。
  - 当整页既无可改字的段落或富文本，也无可编辑的结构块时，提示在原应用中编辑文字和格式。若仍有可移动的同级块，一并提示可拖动调整顺序。
- **源码落点**：[PreviewPane.tsx](../src/PreviewPane.tsx#L246)、[PreviewEditableBody.tsx](../src/PreviewEditableBody.tsx#L32)、[PreviewBlockEditor.css](../src/PreviewBlockEditor.css)（将基础按钮/工具栏样式从 `LibraryBrowse.css` 下沉到 `PreviewBlockEditor.css`，使搜索/收藏/资料库样式完全统一）。

#### （2）草稿生命周期与本机持久化
- **双级节流与防丢保护（沿用并增强）**：
  - 每次段落修改或同组排序立即更新内存 `draft`，状态转为 `dirty`（显示“未落盘 · 正在保存本机草稿”）。
  - 本机落盘（`UserProfileStorage` key `hub.preview-outbox.<editKey>`）：1s 防抖、连续输入最长 5s 强制落盘，落盘后调用 `flushUserProfileStorage()` 确认持久化到 SQLite `user_profile_values`，状态转为 `saved_local`（“本机已保存 · 待同步”或离线时“离线 · 本机已保存”）。
  - **IME 输入法保护**：`compositionstart` 期间不写入 outbox、不触发远端同步与外部拉取覆盖；`compositionend` 后立即将已确认文本进入 `queueEdit`。若用户在 IME 组合尚未结束时点击「返回阅读」或触发卸载，先主动 `blur` 当前编辑器促使浏览器提交或取消组合，再执行 `flushDocument(target)`，确保已确认文字不丢。
- **重启恢复与旧版草稿迁移**：
  - 桌面启动时（仅 `runtimeCapabilities.desktop`），`startPreviewSync()` 从 `user_profile_values` 恢复所有 `hub.preview-outbox.*`：非 `paused` 任务 500ms 后自动续传；`paused` 任务保持暂停并在用户打开该文档时立刻在阅读态胶囊与编辑态状态栏可见。
  - 若命中遗留键 `hub.preview-edit.*`，进入编辑态后展示清晰恢复横幅：“已恢复上次未同步草稿”，提供三个显式动作：**「立即同步」**（直接入队 `queueEdit` + `syncNow`）、**「继续编辑」**、**「放弃草稿并读取原件」**。
- **应用退出协调**：
  - 保持 [main.tsx](../src/main.tsx#L22) 退出前 `checkpointPreviewEdits()` + `flushUserProfileStorage()` 流程；若存在 `syncing` 或 `saved_local` 未写回原件的草稿，本机持久化成功后允许安全退出，下次启动桌面端自动续传（不阻断正常退出，符合 `AGENTS.md` 常规退出规范）。
- **源码落点**：[PreviewEditSync.ts](../src/PreviewEditSync.ts#L82)、[PreviewBlockEditor.tsx](../src/PreviewBlockEditor.tsx#L147)、[main.tsx](../src/main.tsx#L30)。

#### （3）保存回写与手动触发
- **自动回写节奏**：保留 3s 防抖 / 15s 最大等待自动提交，避免每次按键都触发文件锁或 Craft MCP 写入。
- **显式「立即同步」与 `Ctrl/Cmd+S`**：
  - 编辑器顶部工具栏始终提供状态驱动的主操作按钮：
    - 当 `phase` 为 `dirty / saved_local` 时，显示「立即同步」（快捷键 `Ctrl/Cmd+S`），点击后先立即 `checkpoint` 落盘再零延迟触发 `deliver`；
    - 当 `phase` 为 `syncing` 时，禁用按钮并显示旋转图标 +「正在同步…」；
    - 当 `phase` 为 `retry_scheduled / offline / blocked（可重试）` 时，变为「立即重试」；
    - 当 `phase` 为 `idle / synced` 时，显示低强调「已与原件同步」。
  - 同步过程中仍允许用户继续输入（非阻塞编辑器，不在 `syncing` 时锁定整个 `<fieldset>`；仅在「重新读取原件」或「应用合并」等破坏性替换期间设置 `pending` 锁定），新输入通过既有 `revision > confirmedRevision` 机制在当前批次确认后自动合入下一批。
- **工具栏统一结构（左到右）**：
  1. 「返回阅读」按钮（始终可见，不阻塞；若仍有未同步草稿，返回后阅读态标题行持续显示状态胶囊）
  2. 「撤销」「重做」按钮（真实受 state 驱动，修复 ref 不触发重渲染问题）
  3. 「立即同步 / 立即重试」按钮（按 `phase` 切换）
  4. 「重新读取原件」按钮（仅在 `hasDraft === true` 时触发二次确认「确认用原件覆盖草稿」+「保留草稿」；无脏草稿时直接刷新）
  5. 「在 Obsidian / Craft 中打开」按钮（接通 `onOpenOriginal`，任何受限/冲突/需要富文本编辑时一键直达原件）
- **源码落点**：[PreviewBlockEditor.tsx](../src/PreviewBlockEditor.tsx#L354)、[PreviewEditSync.ts](../src/PreviewEditSync.ts#L168)。

#### （4）来源更新（外源变更拉取）
- **阅读态静默拉取（[PreviewEditableBody.tsx](../src/PreviewEditableBody.tsx#L48)）**：
  - 维持首次延迟 1s（避免快速翻阅搜索结果触发远端拉取）、窗口聚焦 / 可见性恢复与 10s 退避轮询。
  - **关键改进**：仅当 `snapshot.phase === "idle" || snapshot.phase === "synced"` 时执行无提示自动刷新；若当前文档有草稿（尤其 `conflict`），阅读态不静默覆盖，而是维持顶部状态胶囊提醒。
  - 当检测到外源新版本时，派发带载荷的 `hub:preview-blocks-committed` 事件（`detail: { target, version, source: "external", indexFlushed }`），仅刷新该文档预览并在非打扰位置提示“原件有更新，已刷新预览”（Obsidian 本机文件快速刷新；Craft 仅在版本 hash 真正变化时才拉取全文入库）。
- **编辑态外源更新（[PreviewBlockEditor.tsx](../src/PreviewBlockEditor.tsx#L158)）**：
  - 无本地未同步改动且未处于 IME 组合态时，检测到外源新版本后：
    - 保持现有 Obsidian `viewKeys` 稳定性，若外源仅修改了前序段落长度，继续保留当前激活段落的编辑器实例与选区（既有测试必须继续通过）。
    - 状态栏短暂提示“原件已在外部更新，内容已同步”（3s 后恢复平静态），避免内容“悄悄跳变”让用户困惑。
    - 若当前用户聚焦的正是被外部修改的那一段（且用户尚未输入脏内容），安全更新内容并保持焦点可继续编辑，同时明确提示“此段已在外部更新”。
  - 若当前已有本地草稿，不直接覆盖界面，交由 `PreviewEditSync` 的三方合并（Craft 按块/字符级 disjoint merge；Obsidian 按段三方合并）在同步阶段自动融合或进入冲突态。
- **源码落点**：[PreviewEditableBody.tsx](../src/PreviewEditableBody.tsx#L48)、[PreviewBlockEditor.tsx](../src/PreviewBlockEditor.tsx#L158)。

#### （5）切换条目与多视图协同
- **同一文档的相邻搜索分块**：保持 [PreviewPane.tsx](../src/PreviewPane.tsx#L460) 的 `key={JSON.stringify(editTarget)}`，切到同一 Craft 页面或 Obsidian 文档的另一处命中 chunk 时，编辑态与未提交内容保持挂载不中断。
- **切换到不同文档 / 切换侧栏模块 / 历史前进后退 / 关闭预览窗格**：
  - **不弹窗强拦**（保持 Hub 轻快流转），卸载前确保先结束活跃输入并 `flushDocument(target)` 落盘到 `UserProfileStorage`，后台 outbox 继续异步同步。
  - 若原文档正在同步或处于 `conflict / blocked`，通过全局轻提示（`onNotify`）通知一次：“《文档标题》的修改已保存在本机，后台继续同步”（或“《文档标题》存在同步冲突，可稍后切回处理”）。
  - 切回该文档时，阅读态胶囊立即反映最新状态（例如已后台同步完成则消失并展示最新正文；若仍在同步或已冲突则显示胶囊，点开直接恢复原草稿/冲突面板）。
- **双白纸对照（[LibraryDualPaperView.tsx](../src/LibraryDualPaperView.tsx)）**：
  - 保持双白纸为**只读对照视图**（避免左右打开同一文档导致双编辑器状态分裂）；
  - 为 `useLocalDocumentContent` 增加 `hub:preview-blocks-committed` 监听（仅在事件 `detail.target` 匹配左右任一文档时重新读取 `local_document`），确保后台同步完成后对照内容实时更新；
  - 若某侧文档存在未同步/冲突草稿，在其页眉显示轻量只读提示徽标（如“有未同步草稿”），点击「单页打开」即可衔接单页编辑态。
- **源码落点**：[PreviewEditableBody.tsx](../src/PreviewEditableBody.tsx)、[PreviewPane.tsx](../src/PreviewPane.tsx)、[LibraryDualPaperView.tsx](../src/LibraryDualPaperView.tsx#L17)。

#### （6）并发冲突与差异恢复
保留现有严谨的合并安全底线（绝不静默覆盖未知外源变更），补齐清晰、可操作、可撤回的冲突处理体验：

- **Craft 冲突（原生按块 ID 精准定位）**：
  - **无重叠修改**：不同块、或同一块内不重叠的字符编辑（[mergeText](../src/PreviewCraftMerge.ts#L21)）自动合并写回，状态栏提示“已自动合并来源更新并同步”。
  - **同块重叠冲突（`draft.conflicts[blockId]`）**：
    - 顶部出现冲突摘要栏：“发现 N 处段落冲突，已暂停自动同步”，提供「跳到下一处冲突」与「在 Craft 中打开」；
    - 冲突段内嵌结构化对比卡（`role="region" aria-label="第 X 段冲突核对"`），并列展示「修改前基线」「Craft 当前版本」「本机修改」，提供清晰三选一：
      - **保留本机修改**（清除该段冲突并保留本地文案，全部解决后自动继续同步）；
      - **采用 Craft 版本**（替换为远端文案）；
      - **手动编辑合并**（把焦点放入该段输入框，确认后清除冲突继续同步）。
  - **结构/顺序冲突（`draft.structureConflict` / `desiredOrder`）**：
    - 清晰展示被移除段落保留的文字（支持一键「复制保留文字」防丢）或本机目标顺序；
    - 提供「已核对，采用来源位置继续同步」与「在 Craft 中打开」。
- **Obsidian 冲突（整文件哈希锁 + 差异核对）**：
  - **无重叠修改**：其他段落外部改动而段落结构未变时，自动重绑字节偏移并合并写回（[mergeNote](../src/PreviewEditSync.ts#L233)）。
  - **冲突暂停（同段冲突 / 结构变化 / 文件身份变化 / 写后回读异常 / 连续 3 次预检拒绝）**：
    - 顶部冲突横幅明确给出具体原因，提供四个闭环操作：
      1. **「查看原件与草稿差异」**（调用 `reviewNoteRecovery`，增加加载态，展开按段对比卡：基线 / 当前原件 / 本机草稿 / 合并预览）；
      2. 若 `review.merged` 可安全自动应用：高亮**「应用合并并重新同步」**；
      3. 若 `review.merged` 为 `undefined`（结构/身份变化或换位歧义）：提供**「复制本机修改文本」** + **「在 Obsidian 中打开原件」** + **「放弃草稿，读取最新原件」**（带二次确认）；
      4. 任何冲突态均明确告知：“草稿已安全保存在本机，未写入冲突内容”。
- **源码落点**：[PreviewBlockEditor.tsx](../src/PreviewBlockEditor.tsx#L369)、[PreviewEditSync.ts](../src/PreviewEditSync.ts#L275)。

#### （7）失败分类与重试策略
将 `deliver()` 的错误统一分类并映射为用户可理解的中文文案与可执行动作：

| 失败类型 | 典型触发条件 | 状态阶段 | 自动行为 | 用户动作与反馈 |
| --- | --- | --- | --- | --- |
| 离线（仅 Craft） | `!navigator.onLine` | `offline` | 监听 `online` 自动重试 | 显示“离线 · 本机已保存，联网后自动同步” + 「立即重试」 |
| Craft 会话过期/未建立 | `session_for_space` 失败或鉴权错误 | `syncing` → `retry_scheduled` / `blocked` | **后端先自动 `refresh_craft_session` 一次**；仍失败则退避或提示重连 | 文案区分网络超时 vs 连接失效；连接失效时提示前往设置检查 Craft 授权 + 「重试」 |
| Obsidian 文件被占用 | `LockedNote::open` 共享锁冲突 | `retry_scheduled` | 指数退避重试（3s→6s→…→120s） | 显示“文件正被其他程序占用，将在 Ns 后重试” + 「立即重试」 |
| 预检连续拒绝 | 写入前原件连续 3 次变化 | `conflict` | 满 3 次自动暂停，保留草稿 | 显示差异核对入口 + 「立即重试」 |
| 格式/能力受限 | 非纯文本 Markdown 语法、跨只读块、>48KB、非 UTF-8、符号链接/硬链接、frontmatter 缺失结束符 | `blocked` | 暂停自动重试，不丢草稿；用户修正后新 revision 自动解除暂停 | 给出具体受限原因（例如“含 Markdown 语法字符，请移除或撤销”）+ 「撤销」/「在原应用中打开」 |
| 原件已写入但索引未刷入 | `commit_*` 写入成功，但 `sync_obsidian_changed_paths_database` 或 `flush_index_jobs` 失败 | `synced_index_warn` | 清空编辑 outbox（防止重复写回原件），仅标记索引待刷新 | 明确分开反馈：“原件已保存并核验；搜索索引暂未刷新（原因）”，不误报为写入失败 |
| 本机个人数据保存失败 | `UserProfileStorage` 写入超限或 SQLite 报错 | `dirty` / 全局 `PersonalDataStatus` | 内存保留草稿 | 编辑器状态栏与全局 `PersonalDataStatus` 均提示重试保存 |

- **源码落点**：[PreviewEditSync.ts](../src/PreviewEditSync.ts#L557)、[craft.rs](../src-tauri/src/preview_block_edit/craft.rs#L217)、[obsidian_edit.rs](../src-tauri/src/obsidian_edit.rs)。

#### （8）回读验证与索引回流（Rust + 前端协同）
修复当前“原件写回、缓存更新、词法索引刷新、界面重绘”四段脱节的问题：

1. **Obsidian 写回返回结构化回执（[preview_block_edit.rs](../src-tauri/src/preview_block_edit.rs#L122)）**：
   - 将 `commit_preview_blocks` 返回值升级为结构化 JSON（或新增清晰字段同时兼容旧测试），包含：
     ```json
     {
       "changed": true,
       "version": "<after_hash>",
       "identity": "<file_identity>",
       "rows": [...],
       "cacheUpdated": true,
       "indexFlushed": true,
       "indexWarning": null
     }
     ```
   - 写后先回读文件并校验 `after_hash` 与结构，再执行 `sync_obsidian_changed_paths_database`（同步 SQLite `documents` / `content_items` / 队列 `index_jobs`），再执行 `flush_index_jobs(&app, &state).await`（同步刷新 Tantivy 词法索引）。
   - 若 `flush_index_jobs` 成功则 `indexFlushed: true`；若 SQLite 或 Tantivy 任一失败，诚实返回 `indexFlushed: false` 与 `indexWarning`，前端据此进入 `synced_index_warn`，且 `PreviewEditSync.ts` 在回读校验时传入 `knownVersion: receipt.version` 避免重复扫描磁盘。
2. **Craft 写回后补齐会话续期与即时词法索引刷新（[craft.rs](../src-tauri/src/preview_block_edit/craft.rs#L141)）**：
   - `commit_craft_preview_blocks` 复用与 `load_craft_preview_blocks` 相同的 `ensure_craft_session` + 认证失效自动续期逻辑（单次重试，避免盲目重放写操作：仅在读前或确认未写入时续期）。
   - `load_craft_preview_blocks` 在 `refresh_cache == Some(true)` 完成 `persist_document_batch` 之后，调用 `crate::flush_index_jobs(&app, &state).await`，并在返回 JSON 中附带 `cacheUpdated`、`indexFlushed`、`indexWarning`（不因索引刷新失败而推翻原件已读回的事实）。
3. **前端精准回流**：
   - `hub:preview-blocks-committed` 升级为 `CustomEvent`：`detail: { target, version, source: "local" | "external", indexFlushed, indexWarning }`。
   - [usePreviewController.ts](../src/usePreviewController.ts#L101)：仅使匹配 `target`（同 `spaceId` + `documentId`）的缓存条目失效并重拉 `local_document`（避免清空其他 23 篇缓存），并在阅读态维持滚动位置尽量不跳顶。
   - [LibraryDualPaperView.tsx](../src/LibraryDualPaperView.tsx#L17)：监听该事件，命中左右任一白纸时刷新其正文。
   - 当 `indexFlushed === true` 时，如果搜索栏当前有查询词且正在展示搜索结果，保持当前阅读焦点不跳动，不强行重置滚动位置，但下一次检索即可立刻命中刚保存的新词。

#### （9）键盘交互与可访问性（A11y）
1. **彻底修复全局快捷键冲突（高优）**：
   - 在 [PreviewBlockEditor.tsx](../src/PreviewBlockEditor.tsx#L322) 的 `<section className="preview-block-editor">` 上声明 `data-hub-keyboard-scope="preview-block-editor"`，并在编辑态挂载期间由自身接管局部键盘：
     - `Escape` 分层退出（`stopPropagation()` + `preventDefault()`）：
       1. 若处于 IME 组合态 → 不拦截，交给输入法；
       2. 若存在「确认用原件替换草稿」二次确认 → 先取消二次确认，焦点回到「重新读取原件」；
       3. 若当前有激活的段落输入框（`active !== null`）→ 结束该段输入（`setActive(null)`），焦点精确回到对应段落的 `.preview-edit-text` 按钮；
       4. 否则 → 执行 `onClose()` 返回阅读态，焦点回到阅读态的「编辑正文块」按钮。
     - 由此彻底阻止 `Esc` 穿透到 [App.tsx](../src/App.tsx#L807) 隐藏窗口，或穿透到 [LibraryBrowse.tsx](../src/LibraryBrowse.tsx#L610) 退出专注模式。
   - 在 [AppKeyboardScope.ts](../src/AppKeyboardScope.ts#L9) 确认：当 `target` 位于 `data-hub-keyboard-scope` 内部时，`canHandleSearchWorkspaceKeyboard` 返回 `false`，因此焦点落在编辑器容器或按钮上时，`↑/↓/Home/End/Enter/字母键` 绝不会切走搜索结果或抢焦点。
   - 编辑态下停用 [PreviewSelectionActions.tsx](../src/PreviewSelectionActions.tsx)（通过 `enabled` 传入 `!editing`），防止选中只读块文字时弹出与编辑冲突的划词浮条。
2. **编辑器内快捷键**：
   - `Ctrl/Cmd+S`：阻止浏览器默认保存，立即 `checkpoint` 并触发 `syncNow(target)`；状态栏播报“正在同步…”。
   - `Ctrl/Cmd+Z`：非 IME 组合时撤销上一步；`Ctrl/Cmd+Shift+Z` 与 `Ctrl+Y`：重做。将撤销/重做栈计数同步到 React state（如 `historyState: { past, future }`），按钮 `disabled` 与快捷键状态实时一致。当后台同步带回无冲突合并稿时，若与当前内容相同不清空历史；若因外部合并导致结构/文案变化则清空历史并提示“已合并来源更新”。
   - 普通结构块使用 `PreviewBlockInput`。Enter 在光标处分段，有选区时先替换选区，光标落在新块开头。Shift+Enter 只在 Obsidian 普通正文中写入软换行，其他结构块提示按 Enter 新建块。输入法确认候选时按键交给输入法。
   - 旧布局等仅可改字的段落使用 `ParagraphInput`，Craft 的页面标题、子页标题和受保护的富文本片段使用 `PreviewCraftRichText`。在这些单行输入中，Enter 或 Shift+Enter 结束改字，焦点回到同一段落或同一文字片段。粘贴多行时保留原文并提示分段粘贴。
   - `Alt+ArrowUp` / `Alt+ArrowDown`（焦点在段落按钮或输入框时）：在同组允许范围内快捷上移/下移段落，并保持焦点跟随被移动段落，为拖动手柄提供等效键盘能力（`move()` 完成后焦点跟随目标行的段落按钮或对应移动按钮，而不再粗暴把焦点丢回外层 `<section>`）。
3. **可访问性规范**：
   - 编辑器使用名为「原件块编辑」的 `<section tabIndex={-1}>`。从铅笔进入时，容器接住焦点并限定局部快捷键，读屏可按区域名称定位。Tab 进入工具栏的首个可用控件。
   - 状态播报分离：常规同步进度使用 `<div role="status" aria-live="polite">`，阻塞性冲突/保存失败使用 `role="alert"`（避免静默漏读，也不因每次按键打断读屏）。
   - 每行控件带明确上下文名称：
     - 普通结构块用原生 `textarea`，名称为「编辑第 N 段正文」。单行改字的输入区声明 `aria-multiline="false"`，名称标明对应段落、标题或富文本片段。
     - 拖动手柄：`aria-label="拖动第 N 段"`；
     - 上移/下移按钮：`aria-label="上移第 N 段"` / `"下移第 N 段"`；
     - 只读块：`aria-label="第 N 块只读内容，保留原格式不可直接编辑"`。
   - 编辑器容器获得程序化焦点时，正文沿用阅读版式。键盘移到工具栏、块菜单、段落输入框、富文本片段或可移动块时，在对应控件显示 2px `--hub-accent` 轮廓。退出编辑后焦点回到标题栏铅笔。

---

## 三、各来源真实能力尊重表

| 来源 / 内容类型 | 桌面预览可否编辑 | 真实能力边界与交互策略 |
| --- | --- | --- |
| **Obsidian 本地 Markdown 笔记**（Windows 桌面） | **支持（受控块级）** | 启用库内的 UTF-8 `.md` 最多 48,000 字节，若有 frontmatter 须闭合。排除路径、符号链接、目录联接和多硬链接受保护。由 Markdown 解析器识别的简单正文、一至三级标题、列表、待办和引用可在组内分段、重排或转换。代码、注释、块引用等受保护内容保留原样，旧草稿沿用原布局。通过 Windows 文件独占锁写回，写前备份到 `preview_note_edits`，随后刷新增量索引。 |
| **Craft 页面 / 子页面**（桌面） | **支持受控块编辑** | 原生端确认安全的普通正文、标题、列表、待办及引用支持分段、转换和移动。页面标题、子页标题与富文本中的可编辑文字按块 ID 原位改字，保留链接目标、样式和子页身份。同级排序独立核验。Craft 缺少远端原子锁，每次更新或移动后均回读核验。 |
| **飞书（`feishu`）** | **只读** | 当前仅提供 MCP 只读检索与读取，无写回接口 → 不展示编辑按钮，保留「在飞书中打开」 |
| **滴答清单（`dida365`）及任务预览** | **不走正文块编辑** | 任务状态与字段由任务管理模块独立处理（`taskPreview` 门控），不混入正文块编辑 |
| **Hub 内置（阅读 / 闪卡 / 日志）** | **不走正文块编辑** | 各有独立编辑界面（`provider === "hub"`），预览中保持跳转对应模块编辑 |
| **PDF / OCR 图片 / 附件** | **只读** | `sourceItemId` 或 `attachment/ocr/pdf` 类型严格排除出 `editableTarget`，不展示编辑按钮 |
| **双白纸对照（`LibraryDualPaperView`）** | **只读对照 + 自动刷新** | 不在并排对照中双开编辑器，监听 `hub:preview-blocks-committed` 自动更新内容，有草稿时提示并可点「单页打开」衔接编辑 |

---

## 四、桌面与 Android 共用边界及防干扰护栏

为确保桌面双向编辑同步与当前 Android 复习 / 助手并行推进且互不干扰，明确以下硬边界：

| 层级 | 涉及文件 | 共用 / 独占属性 | 强制护栏（不可违反） |
| --- | --- | --- | --- |
| **启动与后台同步** | [main.tsx](../src/main.tsx#L31)、[PreviewEditSync.ts](../src/PreviewEditSync.ts) | **桌面独占** | **必须修复**：将 `main.tsx:91` 改为 `if (!quickAssistant && runtimeCapabilities.desktop) startPreviewSync();`，且 `checkpointPreviewEdits()` 同样受 `runtimeCapabilities.desktop` 保护；Android 绝不启动 outbox 轮询或 `online` 回放 |
| **持久化存储键** | [UserProfileStorage.ts](../src/UserProfileStorage.ts)、`user_profile_values` | **底层共用，键空间隔离** | `hub.preview-outbox.*` 与 `hub.preview-edit.*` 仅归桌面本机编辑队列使用；不得修改 `UserProfileStorage` 通用读写契约，不得影响 Android 闪卡复习进度、助手会话或速记存储键 |
| **预览壳层** | [PreviewPane.tsx](../src/PreviewPane.tsx)、[usePreviewController.ts](../src/usePreviewController.ts)、[PreviewTitle.tsx](../src/PreviewTitle.tsx) | **桌面与 Android 共用** | 1. 编辑入口、状态胶囊、编辑态状态全部严格门控在 `runtimeCapabilities.desktop && Boolean(editTarget)`；<br>2. `PreviewBlockEditor` 保持 `React.lazy` 动态导入，不增加 Android 首屏 bundle；<br>3. 不改动 `mobileDock`、`MobileReaderFontButton`、移动端命中导航与 `useMobileOverlayHistory` |
| **编辑核心组件与样式** | [PreviewEditableBody.tsx](../src/PreviewEditableBody.tsx)、[PreviewBlockEditor.tsx](../src/PreviewBlockEditor.tsx)、[PreviewBlockEditor.css](../src/PreviewBlockEditor.css) | **桌面独占** | 样式限定在 `.preview-block-editor` / `.preview-edit-*` 及 `html:not([data-runtime-platform="android"])`，**禁止触碰** `MobileBaseWhite.css`、`MobileFlashcard*.css`、`MobileFlashcard*.tsx`、`FlashcardsWorkspace*`、`CloudAgents*` |
| **键盘作用域** | [AppKeyboardScope.ts](../src/AppKeyboardScope.ts)、[App.tsx](../src/App.tsx) | **桌面键盘为主** | 仅通过 `data-hub-keyboard-scope` 隔离编辑器局部键盘，不修改移动端路由返回栈、复习手势/快捷键或助手抽屉键盘规则 |
| **Rust 写回与索引** | [preview_block_edit.rs](../src-tauri/src/preview_block_edit.rs)、[craft.rs](../src-tauri/src/preview_block_edit/craft.rs)、[obsidian_edit.rs](../src-tauri/src/obsidian_edit.rs) | **桌面写回（编译跨端兼容）** | 保持 `obsidian_edit.rs` 的 `#[cfg(windows)]` / `#[cfg(not(windows))]` 条件编译完整，确保 Android target 编译不受影响；**禁止修改** `flashcard_*.rs`、`quick_journal.rs`、云端助手及 Android 原生配置（`gen/android/`、`vite.android.config.ts`） |

---

## 五、给 Astra 的实施落点清单

1. **平台边界与同步内核**（[main.tsx](../src/main.tsx)、[PreviewEditSync.ts](../src/PreviewEditSync.ts)）
   - 为 `main.tsx` 的 `startPreviewSync` / `checkpointPreviewEdits` 增加 `runtimeCapabilities.desktop` 守卫。
   - 实现 `PreviewSyncSnapshot`、`getSyncSnapshot`、`subscribePreviewSync`、`syncNow`、`discardDraft`，完善错误分类与 `synced_index_warn` 状态；处理 `commit_preview_blocks` 与 `load_craft_preview_blocks` 返回的结构化回执，避免 Obsidian 重复全文件扫描；为 `hub:preview-blocks-committed` 附带 `{ target, version, source, indexFlushed, indexWarning }`。
2. **Rust 回执与索引回流**（[preview_block_edit.rs](../src-tauri/src/preview_block_edit.rs)、[craft.rs](../src-tauri/src/preview_block_edit/craft.rs)）
   - Obsidian `commit_preview_blocks` 返回结构化回执并诚实报告 `cacheUpdated` / `indexFlushed` / `indexWarning`。
   - Craft `commit_craft_preview_blocks` 补齐会话自动初始化/过期续期；`load_craft_preview_blocks(refresh_cache=true)` 在 `persist_document_batch` 后调用 `flush_index_jobs(&app, &state).await` 并返回索引回执字段。
3. **预览壳层与多视图协同**（[PreviewPane.tsx](../src/PreviewPane.tsx)、[PreviewEditableBody.tsx](../src/PreviewEditableBody.tsx)、[usePreviewController.ts](../src/usePreviewController.ts)、[LibraryDualPaperView.tsx](../src/LibraryDualPaperView.tsx)）
   - 统一搜索、收藏、资料库单页等全部桌面预览的标题行编辑按钮与阅读态草稿/同步状态胶囊。
   - 编辑态禁用 `PreviewSelectionActions`；阅读态仅在 `idle/synced` 时静默轮询；`usePreviewController` 按 `target` 精准失效缓存；`LibraryDualPaperView` 监听 `hub:preview-blocks-committed` 刷新正文并展示草稿徽标。
4. **编辑器交互、冲突处理与 A11y**（[PreviewBlockEditor.tsx](../src/PreviewBlockEditor.tsx)、[PreviewBlockEditor.css](../src/PreviewBlockEditor.css)、[LibraryBrowse.css](../src/LibraryBrowse.css)）
   - 增加 `data-hub-keyboard-scope="preview-block-editor"`、分层 `Esc`、`Ctrl/Cmd+S`、`Ctrl/Cmd+Shift+Z`/`Ctrl+Y`、`Alt+↑/↓`、结构块 Enter 分段、Obsidian 普通正文 Shift+Enter 软换行，以及受保护单行输入结束后的焦点回归。
   - 接通 `onOpenOriginal`；增加「立即同步 / 立即重试」、无脏草稿免确认刷新、旧版草稿恢复操作栏、Craft 逐段三选一冲突卡（含基线/远端/本机与跳下一处冲突）、Obsidian 差异核对加载态与复制本机文本兜底。
   - 补齐带段号的 `aria-label`、分离 `role="status"` 与 `role="alert"`、统一样式下沉至 `PreviewBlockEditor.css`。

---

## 六、可测验收标准（供 Sol Max 独立验收）

> 验收原则：前端/Rust 自动化测试验证核心状态机、合并算法、键盘隔离与平台边界；桌面实机验收严格遵循 `AGENTS.md`，使用日常真实资料库与真实数据（不建隔离示例库、不向真实库注入合成内容；写回验证仅在明确选定的可逆测试段落上执行并还原，缺某类样本时如实记录未验证项）。

### A. 自动化测试验收（必过）
| 编号 | 验收项 | 覆盖文件 / 检查命令 | 通过标准 |
| --- | --- | --- | --- |
| **AT-01** | 同步状态机与结构化回执 | `PreviewEditSync.test.ts` | 覆盖 `dirty → saved_local → syncing → synced`、`synced_index_warn`（索引失败不重放写入）、`syncNow()` 零延迟触发、离线暂存与联网自动续传、Obsidian 写回不再二次触发冗余全量同步 |
| **AT-02** | 冲突合并与恢复闭环 | `PreviewEditSync.test.ts`、`PreviewBlockEditor.test.tsx` | Craft 无重叠自动合并、同段重叠暂停并支持保留本机/采用来源/手动编辑、结构移除保留文案可复制；Obsidian 同段/结构/身份/3 次预检拒绝暂停、`reviewNoteRecovery` 展示基线/原件/本机并支持应用合并或放弃重读 |
| **AT-03** | 键盘隔离与 A11y | `PreviewBlockEditor.test.tsx`、`Phase1PreviewIntegration.test.tsx`、`AppKeyboardScope.test.ts` | 编辑态按 `Esc` 逐层退出（取消二次确认→结束段落输入回按钮→退出编辑回铅笔按钮），**绝不**触发 `hideWindow` 或退出专注模式；排序后焦点留在当前行，按 `↑/↓/Enter/字母键` 不切走搜索结果；`Ctrl/Cmd+S` 触发立即同步；`Ctrl+Z` / `Ctrl+Shift+Z` 正确撤销重做；IME 组合期间不落盘不同步；每行控件具备带段号 `aria-label` |
| **AT-04** | 多入口统一与同页不卸载 | `Phase1PreviewIntegration.test.tsx`、`LibraryDualAndFavorites.test.tsx`、`PreviewSearchEdit.test.ts` | 搜索/资料库/收藏桌面预览均显示一致标题行编辑按钮与阅读态状态胶囊；同页切换相邻搜索分块编辑器不卸载；双白纸监听 `hub:preview-blocks-committed` 精准刷新；飞书/滴答/Hub/PDF/OCR/附件均无编辑入口 |
| **AT-05** | Rust 写回与索引刷新 | `cargo test`（`preview_block_edit` 相关单测） | Obsidian 写回返回结构化回执且保护只读块/frontmatter/48KB/锁冲突；Craft 写回支持会话续期、刷新缓存后调用词法索引刷新并返回状态 |
| **AT-06** | Android 边界零干扰 | 前端测试 + Android 相关现有测试 | 模拟 `runtimeCapabilities.mobile === true`（Android UA）时：`main.tsx` 不调用 `startPreviewSync()`；`PreviewPane` 不渲染编辑入口与状态胶囊；现有 `MobileFlashcard*`、`MobileBaseWhiteFlows.test.tsx`、`CloudAgents.test.tsx` 全绿 |

### B. 桌面真实资料库手工验收（Sol Max 实机核验）
| 编号 | 场景 | 操作步骤 | 可测通过标准 |
| --- | --- | --- | --- |
| **MT-01** | 入口一致性与只读边界 | 依次在「搜索」「资料库单页」「收藏」打开 Obsidian 笔记、Craft 页面、Craft 子页面、PDF/图片附件、滴答任务（及飞书文档，若真实库存在） | 前三类均在标题行显示一致铅笔按钮；后几类无编辑按钮；进入编辑后只读排版块有清晰 `只读` 标识，不可编辑；编辑态划词不弹阅读划词浮条 |
| **MT-02** | Obsidian 双向编辑与搜索回流 | 在 Hub 编辑一篇真实 Obsidian 笔记中的某独立纯文本段，按 `Ctrl+S` 立即同步 → 返回阅读 → 立刻在全局搜索框搜刚输入的词 → 在外部 Obsidian 修改该笔记另一段落并保存 → 切回 Hub | Hub 3 秒内状态转为「已同步」，阅读态立即呈现新正文，全局搜索立刻命中新词；外部修改后聚焦 Hub，1~10s 内自动刷新阅读态/无冲突同步编辑态（验证后还原原文本） |
| **MT-03** | Craft 双向编辑、会话续期与搜索回流 | 在 Hub 编辑一篇真实 Craft 页面中的可编辑纯文本段并保存 → 立即搜索新词 → 断网后再改一段检查离线态 → 恢复网络观察自动续传 | 状态经历「待同步 → 正在同步 → 已同步」，全局搜索立即命中新词；断网时显示「离线 · 本机已保存」，联网后自动写回并核验（验证后还原） |
| **MT-04** | 切换条目与重启不丢稿 | 改一段后未等同步完成立即点击「返回阅读」或切到另一文档，再切回；另测断网修改后正常退出并重开 Hub | 切走无报错，切回阅读态立即可见同步/离线状态胶囊；重启 Hub 后未同步草稿自动保留且联网后自动续传，不丢失已确认输入 |
| **MT-05** | 并发冲突闭环 | 在断网（Craft）或外部抢先改同一段（Obsidian）制造同段冲突后触发同步 | 自动暂停同步、绝不覆盖任一方；界面出现明确冲突横幅与对比卡；可一键「在原应用中打开」、选择保留/采用/合并，解决后恢复正常同步 |
| **MT-06** | 键盘全流程与防误藏窗 | 在搜索预览和资料库专注模式下进入编辑态：打开段落输入→中文输入法打字→按 `Esc`→按 `Alt+↓` 移动段落→按 `↑/↓/字母`→再按 `Esc` 退出编辑 | 第一次 `Esc` 仅结束段落输入且焦点回段落按钮；移动后按方向键/字母不会切走搜索结果或抢焦点；第二次 `Esc` 退出编辑回到阅读态且焦点回铅笔按钮，**整个过程 Hub 主窗口不被隐藏、专注模式不被误退出** |
| **MT-07** | 双白纸与非目标模块回归 | 在资料库打开双白纸对照，单页修改其中一篇同步完成后核对双白纸；检查桌面闪卡、助手、日志基本打开正常 | 双白纸只读展示且内容随提交刷新；现有 Android/桌面复习与助手源码及核心流程无回归 |
