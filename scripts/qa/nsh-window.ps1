param([int]$processId,[string]$file,[int]$serviceId)
$ErrorActionPreference = 'Stop'
$app = Get-Process -Id $processId
if ($app.MainWindowTitle -ne 'POD Studio' -or !$app.Responding) { throw 'NSH window unavailable' }
$service = Get-CimInstance Win32_Process -Filter "ProcessId=$serviceId"
$expected = Join-Path (Split-Path $app.Path) 'nsh/assets/service/node.exe'
if ($service.ParentProcessId -ne $processId -or $service.ExecutablePath -ne [IO.Path]::GetFullPath($expected)) {
  throw 'Unexpected runtime parent or binary'
}
if ($file -ne 'close') {
  Add-Type -AssemblyName System.Drawing
  Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class PodWindow {
 [DllImport("user32.dll")] public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
 [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr w, IntPtr dc, uint flags);
 [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr w, out Rect rect);
 [StructLayout(LayoutKind.Sequential)] public struct Rect { public int x,y,r,b; }
}
"@
  [void][PodWindow]::SetThreadDpiAwarenessContext([IntPtr](-4))
  $win = $app.MainWindowHandle
  $rect = New-Object PodWindow+Rect
  if (![PodWindow]::GetWindowRect($win,[ref]$rect)) { throw 'Missing window' }
  $img = New-Object Drawing.Bitmap ($rect.r-$rect.x),($rect.b-$rect.y)
  $graphics = [Drawing.Graphics]::FromImage($img)
  $dc = $graphics.GetHdc()
  try {
    if (![PodWindow]::PrintWindow($win,$dc,2)) { throw 'Window capture failed' }
    $graphics.ReleaseHdc($dc)
    $img.Save($file,[Drawing.Imaging.ImageFormat]::Png)
  } finally {
    $graphics.Dispose()
    $img.Dispose()
  }
}
if (!$app.CloseMainWindow()) { throw 'NSH close failed' }
