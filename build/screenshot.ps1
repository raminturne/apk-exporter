Add-Type -AssemblyName System.Drawing
Add-Type -Namespace Native -Name Win32 -MemberDefinition @'
[DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);
[DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
[DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
'@

$projectDir = (Resolve-Path "$PSScriptRoot\..").Path
$exe = Join-Path $projectDir "node_modules\electron\dist\electron.exe"
$scriptDir = $PSScriptRoot

function Capture-Tab([string]$tab, [string]$outPath) {
  $psi = New-Object System.Diagnostics.ProcessStartInfo
  $psi.FileName = $exe
  $psi.Arguments = ". --tab=$tab"
  $psi.WorkingDirectory = $projectDir
  $psi.UseShellExecute = $false
  $psi.EnvironmentVariables.Remove("ELECTRON_RUN_AS_NODE")

  $proc = [System.Diagnostics.Process]::Start($psi)
  Start-Sleep -Seconds 3

  $target = $null
  for ($i = 0; $i -lt 10; $i++) {
    $procs = Get-Process -Name "electron" -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle -ne "" }
    if ($procs) { $target = $procs | Select-Object -First 1; break }
    Start-Sleep -Milliseconds 500
  }

  if (-not $target) {
    Write-Output "NO_WINDOW_FOUND for tab=$tab"
    if (-not $proc.HasExited) { Stop-Process -Id $proc.Id -Force }
    return $false
  }

  $hwnd = $target.MainWindowHandle
  [Native.Win32]::ShowWindow($hwnd, 9) | Out-Null
  [Native.Win32]::SetForegroundWindow($hwnd) | Out-Null
  Start-Sleep -Milliseconds 800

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

  Write-Output "Saved: $outPath"

  try { Stop-Process -Id $target.Id -Force -ErrorAction Stop } catch {}
  try { if (-not $proc.HasExited) { Stop-Process -Id $proc.Id -Force } } catch {}
  return $true
}

$ok1 = Capture-Tab -tab "project" -outPath (Join-Path $scriptDir "screenshot-project.png")
Start-Sleep -Seconds 1
$ok2 = Capture-Tab -tab "website"  -outPath (Join-Path $scriptDir "screenshot-website.png")

# Remove the legacy single-screenshot file so the README never references it again.
$legacy = Join-Path $scriptDir "screenshot-main.png"
if (Test-Path -LiteralPath $legacy) { Remove-Item -LiteralPath $legacy -Force }

if ($ok1 -and $ok2) { exit 0 } else { exit 1 }