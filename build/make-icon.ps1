Add-Type -AssemblyName System.Drawing

$size = 256
$bmp = New-Object System.Drawing.Bitmap $size, $size
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
$g.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::AntiAliasGridFit
$g.Clear([System.Drawing.Color]::Transparent)

function RoundedRect([System.Drawing.Rectangle]$rect, [int]$radius) {
  $path = New-Object System.Drawing.Drawing2D.GraphicsPath
  $d = $radius * 2
  $path.AddArc($rect.X, $rect.Y, $d, $d, 180, 90)
  $path.AddArc($rect.Right - $d, $rect.Y, $d, $d, 270, 90)
  $path.AddArc($rect.Right - $d, $rect.Bottom - $d, $d, $d, 0, 90)
  $path.AddArc($rect.X, $rect.Bottom - $d, $d, $d, 90, 90)
  $path.CloseFigure()
  return $path
}

# Background: dark rounded square matching app theme (#0b0e11) with subtle border
$bgRect = New-Object System.Drawing.Rectangle 8, 8, ($size - 16), ($size - 16)
$bgPath = RoundedRect $bgRect 44
$bgBrush = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(255, 17, 22, 28))
$g.FillPath($bgBrush, $bgPath)
$borderPen = New-Object System.Drawing.Pen ([System.Drawing.Color]::FromArgb(255, 94, 231, 255)), 5
$g.DrawPath($borderPen, $bgPath)

# Centered "A" mark with cyan -> green gradient (app accent colors)
$boldStyle = [System.Drawing.FontStyle]::Bold
$pixelUnit = [System.Drawing.GraphicsUnit]::Pixel
$font = New-Object System.Drawing.Font("Segoe UI", 118, $boldStyle, $pixelUnit)
$text = "A"
$textSize = $g.MeasureString($text, $font)
$textRect = New-Object System.Drawing.RectangleF (([float]$size - $textSize.Width) / 2), (([float]$size - $textSize.Height) / 2 - 6), $textSize.Width, $textSize.Height
$gradBrush = New-Object System.Drawing.Drawing2D.LinearGradientBrush(
  (New-Object System.Drawing.PointF 0, 0),
  (New-Object System.Drawing.PointF 0, $size),
  [System.Drawing.Color]::FromArgb(255, 94, 231, 255),
  [System.Drawing.Color]::FromArgb(255, 124, 255, 176)
)
$g.DrawString($text, $font, $gradBrush, $textRect)

# Small upward export arrow, bottom-right, on a green chip
$chipBrush = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(255, 16, 49, 34))
$chipRect = New-Object System.Drawing.Rectangle 158, 158, 72, 72
$chipPath = RoundedRect $chipRect 18
$g.FillPath($chipBrush, $chipPath)

$arrowBrush = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(255, 124, 255, 176))
$arrowPoints = @(
  (New-Object System.Drawing.Point 194, 172),
  (New-Object System.Drawing.Point 215, 196),
  (New-Object System.Drawing.Point 202, 196),
  (New-Object System.Drawing.Point 202, 214),
  (New-Object System.Drawing.Point 186, 214),
  (New-Object System.Drawing.Point 186, 196),
  (New-Object System.Drawing.Point 173, 196)
)
$g.FillPolygon($arrowBrush, $arrowPoints)

$pngPath = Join-Path $PSScriptRoot "icon.png"
$bmp.Save($pngPath, [System.Drawing.Imaging.ImageFormat]::Png)

# Build a multi-resolution .ico (16/32/48/256) from the source bitmap
$icoPath = Join-Path $PSScriptRoot "icon.ico"
$sizes = @(16, 32, 48, 256)
$ms = New-Object System.IO.MemoryStream
$bw = New-Object System.IO.BinaryWriter $ms

$bw.Write([UInt16]0)
$bw.Write([UInt16]1)
$bw.Write([UInt16]$sizes.Count)

$imageDataList = @()
foreach ($s in $sizes) {
  $resized = New-Object System.Drawing.Bitmap $bmp, $s, $s
  $imgMs = New-Object System.IO.MemoryStream
  $resized.Save($imgMs, [System.Drawing.Imaging.ImageFormat]::Png)
  $imageDataList += ,(@{ Size = $s; Bytes = $imgMs.ToArray() })
  $resized.Dispose()
}

$offset = 6 + (16 * $sizes.Count)
foreach ($img in $imageDataList) {
  $sizeByte = if ($img.Size -ge 256) { 0 } else { $img.Size }
  $bw.Write([Byte]$sizeByte)
  $bw.Write([Byte]$sizeByte)
  $bw.Write([Byte]0)
  $bw.Write([Byte]0)
  $bw.Write([UInt16]1)
  $bw.Write([UInt16]32)
  $bw.Write([UInt32]$img.Bytes.Length)
  $bw.Write([UInt32]$offset)
  $offset += $img.Bytes.Length
}
foreach ($img in $imageDataList) {
  $bw.Write($img.Bytes)
}

[System.IO.File]::WriteAllBytes($icoPath, $ms.ToArray())

$bw.Dispose()
$ms.Dispose()
$g.Dispose()
$bmp.Dispose()

Write-Output "Icon written to $icoPath and $pngPath"
