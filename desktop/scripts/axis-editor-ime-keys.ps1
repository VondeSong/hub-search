# Send physical-key equivalents to the specified test window, allowing the
# installed Windows IME to compose and choose its own candidates.
param([Parameter(Mandatory)][int]$WindowProcessId)
$ErrorActionPreference = 'Stop'
$window = Get-Process -Id $WindowProcessId
if ($window.MainWindowTitle -notmatch '^\*? ?sample\.md .+ Axis Editor$') { throw 'Unexpected window title' }
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class AxisTestKeys {
  [StructLayout(LayoutKind.Explicit, Size=40)]
  public struct Input {
    [FieldOffset(0)] public uint type;
    [FieldOffset(8)] public ushort key;
    [FieldOffset(12)] public uint flags;
  }
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
  [DllImport("user32.dll")] public static extern uint SendInput(uint count, Input[] input, int size);
  public static void Press(int pid, char key) {
    uint active;
    GetWindowThreadProcessId(GetForegroundWindow(), out active);
    if (active != pid) throw new InvalidOperationException("Test window lost foreground focus");
    var inputs = new[] { new Input { type=1, key=key }, new Input { type=1, key=key, flags=2 } };
    if (SendInput(2, inputs, 40) != 2) throw new InvalidOperationException("SendInput failed");
  }
}
'@
if (-not [Environment]::Is64BitProcess) { throw 'Requires x64 PowerShell' }
$shell = New-Object -ComObject WScript.Shell
if (-not $shell.AppActivate($WindowProcessId)) { throw 'Cannot activate the sample window' }
Start-Sleep -Milliseconds 200
foreach ($word in @('ZHONGWEN', 'SHURU') * 4) {
    foreach ($key in ($word + ' ').ToCharArray()) {
        [AxisTestKeys]::Press($WindowProcessId, $key)
        Start-Sleep -Milliseconds 90
    }
}
