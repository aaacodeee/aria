# A.R.I.A. - installazione per Windows
#   Free:  irm https://acode.it/aria/install.ps1 | iex
#   Pro:   irm https://acode.it/aria/install-pro.ps1 | iex
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$Site = if ($env:ARIA_SITE) { $env:ARIA_SITE } else { 'https://acode.it/aria' }
$GitHub = 'https://github.com/aaacodeee/aria/releases/latest/download'
$ProPath = 'pro-aaxbwpldayw1'
if (-not $Edition) { $Edition = if ($env:ARIA_EDITION) { $env:ARIA_EDITION } else { 'free' } }
$Edition = $Edition.ToLower()
$Dest = Join-Path $env:LOCALAPPDATA 'ARIA'

function Say($t) { Write-Host $t -ForegroundColor Cyan }
function Ok($t) { Write-Host "OK  $t" -ForegroundColor Green }

Say "A.R.I.A. - Advanced Responsive Intelligence Assistant ($Edition)"

# 1. Python 3.9+ (attenzione all'alias di Microsoft Store che non e' Python vero)
function Find-Python {
  foreach ($c in @(@('py', '-3'), @('python'))) {
    try {
      $v = & $c[0] $c[1..9] -c "import sys; print(sys.version_info >= (3, 9))" 2>$null
      if ($v -eq 'True') { return ,$c }
    } catch {}
  }
  return $null
}
$py = Find-Python
if (-not $py) {
  Say 'Python 3 non trovato.'
  if (Get-Command winget -ErrorAction SilentlyContinue) {
    $r = Read-Host 'Lo installo adesso con winget (Python 3.12, solo per il tuo utente)? [S/n]'
    if ($r -eq '' -or $r -match '^[sSyY]') {
      winget install -e --id Python.Python.3.12 --scope user --accept-package-agreements --accept-source-agreements
      $env:Path = [Environment]::GetEnvironmentVariable('Path', 'User') + ';' + [Environment]::GetEnvironmentVariable('Path', 'Machine')
      $py = Find-Python
    }
  }
  if (-not $py) { throw 'Installa Python 3 da https://www.python.org/downloads/ (spunta "Add python.exe to PATH") e rilancia il comando.' }
}
Ok ("Python: " + (& $py[0] $py[1..9] --version))

# 2. Scarica
$zipName = if ($Edition -eq 'pro') { 'ARIA-Pro.zip' } else { 'ARIA-Free.zip' }
$urls = if ($Edition -eq 'pro') { @("$Site/$ProPath/$zipName") } else { @("$Site/download/$zipName", "$GitHub/$zipName") }
$tmp = Join-Path $env:TEMP ("aria-" + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $tmp | Out-Null
$zip = Join-Path $tmp $zipName
$got = $false
foreach ($u in $urls) {
  try { Say "Scarico $u"; Invoke-WebRequest -Uri $u -OutFile $zip -UseBasicParsing; $got = $true; break } catch { Write-Host "  non disponibile" }
}
if (-not $got) { throw "Download non riuscito. Scarica lo zip da $Site" }

# 3. Chiude un'eventuale A.R.I.A. accesa ed estrae (i dati dell'utente stanno in %APPDATA%\ARIA e non vengono toccati)
try { Invoke-RestMethod -Method Post -Uri 'http://127.0.0.1:7777/api/quit' -Headers @{ 'X-Aria' = '1' } -TimeoutSec 2 | Out-Null; Start-Sleep 2 } catch {}
Expand-Archive -Path $zip -DestinationPath $tmp -Force
$inner = Get-ChildItem $tmp -Directory | Select-Object -First 1
New-Item -ItemType Directory -Path $Dest -Force | Out-Null
if ($Edition -ne 'pro') {
  foreach ($f in @('aria_pro.py', 'web\hands.js', 'web\vision.js', 'web\vendor\vision_bundle.mjs')) { Remove-Item (Join-Path $Dest $f) -Force -ErrorAction SilentlyContinue }
  foreach ($d in @('web\vendor\models', 'web\vendor\wasm')) { Remove-Item (Join-Path $Dest $d) -Recurse -Force -ErrorAction SilentlyContinue }
}
Copy-Item -Path (Join-Path $inner.FullName '*') -Destination $Dest -Recurse -Force
Remove-Item $tmp -Recurse -Force
Ok "Installata in $Dest"

# 4. Collegamenti sul Desktop e nel menu Start
$pyw = if ($py[0] -eq 'py') { (Get-Command pyw -ErrorAction SilentlyContinue).Source } else { (Join-Path (Split-Path (Get-Command python).Source) 'pythonw.exe') }
if (-not $pyw -or -not (Test-Path $pyw)) { $pyw = (Get-Command $py[0]).Source }
$sh = New-Object -ComObject WScript.Shell
foreach ($dir in @([Environment]::GetFolderPath('Desktop'), (Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs'))) {
  $l = $sh.CreateShortcut((Join-Path $dir 'A.R.I.A.lnk'))
  $l.TargetPath = $pyw
  $l.Arguments = $(if ($py[0] -eq 'py') { '-3 "' + (Join-Path $Dest 'aria.py') + '"' } else { '"' + (Join-Path $Dest 'aria.py') + '"' })
  $l.WorkingDirectory = $Dest
  $l.IconLocation = (Join-Path $Dest 'aria.ico')
  $l.Description = 'A.R.I.A. - Advanced Responsive Intelligence Assistant'
  $l.Save()
}
Ok 'Icona A.R.I.A. creata sul Desktop e nel menu Start'

# 5. Avvio
Say 'Avvio A.R.I.A.'
Start-Process -FilePath $pyw -ArgumentList $(if ($py[0] -eq 'py') { @('-3', "`"$Dest\aria.py`"") } else { @("`"$Dest\aria.py`"") }) -WorkingDirectory $Dest
Ok 'Fatto. Al primo avvio si apre la guida.'
