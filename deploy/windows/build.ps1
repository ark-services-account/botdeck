$ErrorActionPreference = 'Stop'
$root = Resolve-Path "$PSScriptRoot/../.."
$stage = Join-Path $env:TEMP ("botdeck-build-" + [Guid]::NewGuid())
New-Item -ItemType Directory -Path $stage | Out-Null
Copy-Item -Path "$PSScriptRoot/*.cjs","$PSScriptRoot/*.js","$PSScriptRoot/*.html","$PSScriptRoot/package.json","$root/LICENSE" -Destination $stage
Copy-Item "$root/apps/web/public/icon-512x512.png" "$stage/icon.png"
Add-Type -AssemblyName System.Drawing
$panel = [Drawing.Bitmap]::new(164,314,[Drawing.Imaging.PixelFormat]::Format24bppRgb)
$g = [Drawing.Graphics]::FromImage($panel)
$g.SmoothingMode = 'AntiAlias'
$g.Clear([Drawing.ColorTranslator]::FromHtml('#12262b'))
$pen = [Drawing.Pen]::new([Drawing.ColorTranslator]::FromHtml('#295157'),1)
foreach ($radius in 28..48) {
  $r = $radius * 5
  $g.DrawEllipse($pen,164-$r,368-$r,2*$r,2*$r)
}
$icon = [Drawing.Image]::FromFile("$stage/icon.png")
$g.DrawImage($icon,18,28,72,72)
$g.DrawString("BotDeck",[Drawing.Font]::new("Georgia",21),[Drawing.Brushes]::White,16,108)
$g.DrawString("Your bots.`nYour computer.",[Drawing.Font]::new("Segoe UI",10),[Drawing.Brushes]::Wheat,18,154)
$panel.Save("$stage/sidebar.bmp",[Drawing.Imaging.ImageFormat]::Bmp)
$g.Dispose()
$icon.Dispose()
$panel.Dispose()
& "$root/apps/desktop/node_modules/.bin/electron-builder.cmd" --projectDir $stage --win nsis --x64 --publish never
if ($LASTEXITCODE) { throw "Packaging failed in $stage" }
Write-Output "$stage/dist"
