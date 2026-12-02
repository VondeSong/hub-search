# Axis Editor 长笔记输入实测

2026-12-02，Windows x64 独立 Axis Editor 的可见 WebView2（Edge 158）。同一组本地 Markdown 原件分别复制到系统临时目录。表内时间从编辑器收到输入事件算起，单位为毫秒，顺序为 **中位数 / p95**。逐样本呈现时间、事务及草稿分项见[采样数据](./axis-editor-input-20261202.json)。

| 真实样本 | 文件规模 | 正文块 / 只读块 | 普通键，优化前 → 整合后 | CDP 中文组字，优化前 → 整合后 | 整合后粘图随即输入 |
| --- | ---: | ---: | --- | --- | --- |
| OS 日记，SHA-256 前 12 位 `8ccf04781dd7` | 68,904 B | 430 / 14 | 11.5 / 12.9 → 6.1 / 10.0 | 10.5 / 15.2 → 6.6 / 8.9 | 5.5 / 15.0 |
| OS 长笔记，`48952ef0d9e6` | 105,860 B | 368 / 60 | 38.8 / 53.1 → 9.3 / 11.6 | 41.7 / 55.9 → 11.4 / 12.9 | 8.2 / 18.7 |
| Sources 长文章，`db23f528610d` | 294,922 B | 1,528 / 737 | 202.3 / 219.0 → 16.4 / 20.0 | 174.1 / 226.4 → 23.5 / 29.8 | 15.5 / 22.4 |

三份笔记各采 32 次普通键、8 轮共 40 次 CDP 组字更新和提交。整合后各采 16 次粘图后的按键。Windows 原生输入法另外在日记上实测，优化前 **19.3 / 43.9**，整合后 **15.5 / 40.1**。两次均有 60 次可见更新、8 对组字开始与结束、16 个汉字提交。整合后原生输入位置在新插的图片之后。原生输入法从最近的键盘事件到 `beforeinput` 的 p95 两次都是 34.2 毫秒。

## 计时和定位

- 普通键通过 CDP 的键盘接口进入 Chromium。起点为捕获的 `keydown.timeStamp`。CDP 组字用 `Input.imeSetComposition` 更新候选，`Input.insertText` 提交，起点为 `beforeinput.timeStamp`。原生组字用 Windows `SendInput` 发送拼音和空格，交给机器上已启用的中文输入法，起点为最近的原生键盘事件。原生注入逐键核对前台 PID。
- CDP 普通键在上一键响应后间隔 35–56 毫秒发出，组字各步间隔 45 毫秒；这组统计衡量逐次服务时间。原生输入每 90 毫秒发送一键。三份文档均选可编辑普通段落列表中部的一段，在段尾开始输入。
- 在 `input` 中检查目标文字已经出现在选区所在文本节点。下一次 `requestAnimationFrame` 中投递 `MessageChannel`，用消息任务执行时刻近似该次更新的呈现机会。采样核对每个文本事件，以及测量开始和结束时的页面可见性。此指标不含物理键盘扫描、显示器扫描输出，也不测输入法候选窗的像素呈现。分位数采用 nearest rank。
- 在最大样本仅复用未变的只读 Markdown portal，保留原来的装饰及逐键草稿写入，普通键降至 **14.6 / 18.3**，CDP 组字降至 **19.9 / 25.7**。这次单独变更将只读块解析从宿主逐键重绘中移出。整合版本还将行内文字替换映射到已有拖柄和复选框，涉及行结构或格式的事务重建装饰。最大样本普通键的原装饰计算 p95 为 2.0 毫秒，整合后的映射 p95 为 0.1 毫秒。最大样本的整合版帧时间比仅复用 portal 的那次略高，各次运行的整帧差异不能单独归因给装饰。
- 最大样本普通键的段落数组全篇遍历 p95 为 0.3 毫秒，保护检查 p95 为 0.8 毫秒，此轮沿用现有逻辑。独立宿主草稿的 IndexedDB `put` 同步复制在整合版最大样本普通键中为 **4.6 / 5.4**。在整合日记样本，strict 写事务一度同时有 7 个尚未完成。异步事务的提交耗时和同步按键延迟分别记录；本组二进制保留了逐键写草稿的实现。
- 粘图使用浏览器 `ClipboardEvent` 传入含 4×4 PNG 的 `DataTransfer`，走产品捕获、原生落盘、真实节点插入与 WebView 解码。事件返回即开始发键，最后校验图片已解码，紧随图片的行保留 16 个字符，光标仍在其尾部。系统剪贴板未参与这项测量。日记副本还核对了实际 Ctrl+S 落盘、已写入的相对图片引用、该窗口的恢复草稿随保存清除，以及继续输入后 Ctrl+Z 恢复“已保存”。另两份副本关闭时放弃更改。原件复核 SHA-256 后，三个临时笔记目录均已清理。

Windows 实窗加载的前端资源分别为 `axis-editor-YjTduJS_.js`（基线）、`axis-editor-BGEtFpMI.js`（仅复用只读预览）和 `axis-editor-oo1rBYKt.js`（含附件与装饰映射）。原程序和整合程序的 SHA-256 分别为 `f2c81b6d5a94304d2b9d16a3516c756652778d47cd0272a06475901ea6bdbf7a` 和 `3b88b73995caaed1efe021398dcd0fbef10c44383adae5a0ae976c59a8735209`。

## 在本机复跑

使用对应版本的独立编辑器 exe、Node 22+ 和现有真实笔记。在项目根目录执行下面的 PowerShell，将 `$exe` 和 `$source` 填为实际文件路径。原生组字需要当前 Windows 输入法处于中文拼音模式。每轮使用一个新的临时副本，并保持测试窗口可见。独立编辑器使用自己的 WebView2 进程组，启动前正常关闭正在使用的同款编辑器可确保其采用指定的调试端口。

```powershell
$exe = (Resolve-Path '<独立编辑器 exe>').Path
$source = (Resolve-Path '<真实笔记 .md>').Path
$caseDir = New-Item -ItemType Directory -Path (Join-Path $env:TEMP ('axis-input-perf-' + [guid]::NewGuid().ToString('N')))
$sample = Join-Path $caseDir.FullName 'sample.md'
Copy-Item -LiteralPath $source -Destination $sample
$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = '--remote-debugging-port=19874'
$window = Start-Process -FilePath $exe -ArgumentList ('"' + $sample + '"') -PassThru
# 等编辑器显示“已保存”后执行
node desktop/scripts/axis-editor-input-probe.mjs 19874 "$env:TEMP/axis-input-result.json" --image --native-ime $window.Id --check-save
```

基线版本尚无附件入口，复跑时省略 `--image`。省略 `--native-ime PID` 只采程序可复现的 Chromium 输入。只有 `--check-save` 会保存测试副本。探针只接受系统临时目录直属 `axis-input-perf-*` 下的 `sample.md`，结果仅输出时间、数量及校验结果。结束后正常关闭该窗口，按需要放弃测试输入并清理本次临时目录。
