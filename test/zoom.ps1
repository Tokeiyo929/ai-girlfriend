param([string[]]$Names)
Add-Type -AssemblyName System.Drawing
foreach ($n in $Names) {
  $srcPath = "D:\GitHub\ai-girlfriend\ci\output\uitest\$n.png"
  $src = [System.Drawing.Image]::FromFile($srcPath)
  $bmp = New-Object System.Drawing.Bitmap ($src.Width * 3), ($src.Height * 3)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::NearestNeighbor
  $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::Half
  $g.DrawImage($src, 0, 0, $bmp.Width, $bmp.Height)
  $bmp.Save("D:\GitHub\ai-girlfriend\ci\output\uitest\$n-zoom.png")
  $g.Dispose(); $bmp.Dispose(); $src.Dispose()
}
Write-Output 'ZOOM_OK'
