Add-Type -AssemblyName System.Drawing
Add-Type -Namespace Native -Name Win32 -MemberDefinition @'
[DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);
[DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
[DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
[DllImport("user32.dll")] public static extern bool MoveWindow(IntPtr hWnd, int X, int Y, int nWidth, int nHeight, bool bRepaint);
[DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
[DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
[DllImport("user32.dll")] public static extern bool IsZoomed(IntPtr hWnd);
[DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
[DllImport("user32.dll")] public static extern int GetWindowText(IntPtr hWnd, System.Text.StringBuilder lpString, int nMaxCount);
[DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);
[DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc enumProc, IntPtr lParam);
public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
'@

$projectDir = (Resolve-Path "$PSScriptRoot\..").Path
$exe = Join-Path $projectDir "node_modules\electron\dist\electron.exe"
$scriptDir = $PSScriptRoot

$titlePattern = 'APK Exporter'

function Find-AppWindow {
  param([int]$timeoutSec = 15)
  $deadline = (Get-Date).AddSeconds($timeoutSec)
  while ((Get-Date) -lt $deadline) {
    $procs = Get-Process -Name "electron" -ErrorAction SilentlyContinue |
      Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle -like "*$titlePattern*" }
    if ($procs) { return ($procs | Select-Object -First 1) }
    Start-Sleep -Milliseconds 400
  }
  return $null
}

# Walk every top-level window on the desktop. Return handles that:
#   - are visible
#   - are not minimized
#   - do NOT belong to our electron process
#   - are not our own screenshot/PowerShell helper
function Get-OtherTopWindows([uint32]$ownProcessId) {
  $results = New-Object System.Collections.ArrayList
  $callback = {
    param([IntPtr]$hWnd, [IntPtr]$lParam)
    if (-not [Native.Win32]::IsWindowVisible($hWnd)) { return $true }
    if ([Native.Win32]::IsIconic($hWnd)) { return $true }
    $procId = 0
    [Native.Win32]::GetWindowThreadProcessId($hWnd, [ref]$procId) | Out-Null
    if ($procId -eq $ownProcessId) { return $true }
    # Skip windows with empty titles (utility windows, hidden helpers)
    $sb = New-Object System.Text.StringBuilder 256
    [Native.Win32]::GetWindowText($hWnd, $sb, $sb.Capacity) | Out-Null
    $title = $sb.ToString()
    if ([string]::IsNullOrWhiteSpace($title)) { return $true }
    [void]$results.Add(@{ Hwnd = $hWnd; Title = $title })
    return $true
  }
  $delegate = [Native.Win32+EnumWindowsProc]$callback
  [Native.Win32]::EnumWindows($delegate, [IntPtr]::Zero) | Out-Null
  return $results
}

function Minimize-Windows($windows) {
  foreach ($w in $windows) { [Native.Win32]::ShowWindow($w.Hwnd, 6) | Out-Null } # SW_MINIMIZE
}
function Restore-Windows($windows) {
  foreach ($w in $windows) { [Native.Win32]::ShowWindow($w.Hwnd, 9) | Out-Null } # SW_RESTORE
}

function Capture-Tab([string]$tab, [string]$outPath) {
  $psi = New-Object System.Diagnostics.ProcessStartInfo
  $psi.FileName = $exe
  $psi.Arguments = ". --tab=$tab"
  $psi.WorkingDirectory = $projectDir
  $psi.UseShellExecute = $false
  $psi.EnvironmentVariables.Remove("ELECTRON_RUN_AS_NODE")

  $proc = [System.Diagnostics.Process]::Start($psi)

  $target = Find-AppWindow
  if (-not $target) {
    Write-Output "NO_WINDOW_FOUND for tab=$tab"
    if (-not $proc.HasExited) { Stop-Process -Id $proc.Id -Force }
    return $false
  }

  $hwnd = $target.MainWindowHandle
  $ownProcessId = [uint32]$target.Id

  # Restore the window if it was minimised, then pin it to a known location
  # so the screenshot is reproducible regardless of where the desktop put it.
  if ([Native.Win32]::IsIconic($hwnd)) {
    [Native.Win32]::ShowWindow($hwnd, 9) | Out-Null
  }
  [Native.Win32]::MoveWindow($hwnd, 80, 40, 1040, 860, $true) | Out-Null
  Start-Sleep -Milliseconds 400

  # Briefly hide every other visible window so they don't cover our app.
  # We restore them all immediately after the screenshot.
  $others = Get-OtherTopWindows -ownProcessId $ownProcessId
  Minimize-Windows -windows $others

  try {
    # Bring the APK Exporter window to the front and capture it.
    [Native.Win32]::SetForegroundWindow($hwnd) | Out-Null
    Start-Sleep -Milliseconds 400

    $rect = New-Object Native.Win32+RECT
    [Native.Win32]::GetWindowRect($hwnd, [ref]$rect) | Out-Null
    $width = $rect.Right - $rect.Left
    $height = $rect.Bottom - $rect.Top

    $bmp = New-Object System.Drawing.Bitmap $width, $height
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.CopyFromScreen($rect.Left, $rect.Top, 0, 0, (New-Object System.Drawing.Size $width, $height))
    $bmp.Save($outPath, [System.Drawing.Imaging.ImageFormat]::Png)
    $g.Dispose()
    $bmp.Dispose()

    Write-Output "Saved: $outPath ($width x $height, $($others.Count) other windows minimized)"
  } finally {
    Restore-Windows -windows $others
  }

  try { Stop-Process -Id $target.Id -Force -ErrorAction Stop } catch {}
  try { if (-not $proc.HasExited) { Stop-Process -Id $proc.Id -Force } } catch {}
  return $true
}

$ok1 = Capture-Tab -tab "project" -outPath (Join-Path $scriptDir "screenshot-project.png")
Start-Sleep -Seconds 1
$ok2 = Capture-Tab -tab "website"  -outPath (Join-Path $scriptDir "screenshot-website.png")

$legacy = Join-Path $scriptDir "screenshot-main.png"
if (Test-Path -LiteralPath $legacy) { Remove-Item -LiteralPath $legacy -Force }

if ($ok1 -and $ok2) { exit 0 } else { exit 1 }