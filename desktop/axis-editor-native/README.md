# Axis Editor for Windows

Axis Editor 可以直接打开本地 UTF-8 Markdown 文件，使用和 Axis 预览相同的文档编辑组件。安装后可以从开始菜单启动，或在 `.md`、`.markdown` 文件的「打开方式」中选择 Axis Editor。

使用 `Ctrl+O` 打开文件，使用 `Ctrl+S` 保存。文件被其他程序修改时，可将当前编辑另存为副本，再核对两个版本。

## 构建 Windows x64 版本

在安装了 WebView2、Visual Studio C++ 构建工具、Rust MSVC 工具链和 Node.js 的 Windows 机器上，从仓库 `desktop` 目录运行以下 PowerShell 命令。

```powershell
npm.cmd ci
& .\axis-editor-native\build.ps1
```

前端资源输出到 `axis-editor-dist`。独立原生工程的 Release 目录包含可执行文件，`bundle/nsis` 目录包含当前用户安装包。可单独运行 `axis-editor-native/build.ps1 -TestOnly` 检查原生文档读写和 Markdown 格式保留。
