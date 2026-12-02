# Axis Editor for Windows

Axis Editor 可以直接打开本地 UTF-8 Markdown 文件，使用和 Axis 预览相同的文档编辑组件。安装后可以从开始菜单启动，或在 `.md`、`.markdown` 文件的「打开方式」中选择 Axis Editor。

使用 `Ctrl+O` 打开文件，使用 `Ctrl+S` 保存。文件被其他程序修改时，可将当前编辑另存为副本，再核对两个版本。

## 在正文中插入附件

将光标放在可编辑段落，粘贴截图、从资源管理器拖入文件，或选择「插入附件」。新建笔记会先提示选择保存位置。PNG、JPEG、GIF 和 WebP 图片在正文显示；点击普通文件可交给系统查看器打开，未知类型会在资源管理器中定位。单个文件最大 32 MiB。

附件保存在笔记同级的 `axis-attachments` 目录，正文使用相对链接。在独立版将笔记另存到不同目录时，软件会一并复制正文仍引用的受管附件。手动移动笔记时，请连同这个目录一起移动。撤销插入会移除正文里的引用；磁盘上的附件保留，其他笔记仍可使用。

从新窗口恢复含附件的草稿时，核对弹窗里的笔记路径并允许读取，即可看图或把草稿连同附件另存。选择「否」后仍可编辑草稿，稍后可点「重试读取附件」。

## 构建 Windows x64 版本

在安装了 WebView2、Visual Studio C++ 构建工具、Rust MSVC 工具链和 Node.js 的 Windows 机器上，从仓库 `desktop` 目录运行以下 PowerShell 命令。

```powershell
npm.cmd ci
& .\axis-editor-native\build.ps1 -SmallInstaller
```

小安装包复用系统已有的 WebView2，缺少运行时时会联网下载。离线安装包可用同一脚本构建，省略 `-SmallInstaller` 即会随包附上运行时。两种安装方式均支持离线编辑。

前端资源输出到 `axis-editor-dist`。独立原生工程的 Release 目录包含可执行文件，`bundle/nsis` 目录包含当前用户安装包。可单独运行 `axis-editor-native/build.ps1 -TestOnly` 检查原生文档读写和 Markdown 格式保留。
