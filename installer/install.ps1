# Install, update or uninstall the Doculizer plugin for ChatGPT Desktop (Windows x64).
#
#   install.cmd, or install.ps1   From an extracted release zip: installs the
#                                 doculizer-win32-x64 folder beside this script.
#                                 Run elsewhere (or through irm | iex), it downloads
#                                 the latest release and verifies it against SHA256SUMS.
#   install.ps1 -Version 0.15.0   Download and install that release.
#   install.ps1 -Uninstall        Remove the plugin; your settings and files stay.
#
# A release zip holds Doculizer's own files. Its third-party components (a Node.js
# runtime, Typst, WordCraft, VectorCraft, qpdf, the Visual C++ runtime, fonts and
# OCR data) are downloaded from their publishers, each verified by the SHA-256
# that the zip's dependencies.txt or its scripts\install-dependencies.mjs pins.
# The plugin goes to %USERPROFILE%\.codex\plugins\doculizer and is listed in the
# personal marketplace %USERPROFILE%\.agents\plugins\marketplace.json (other entries
# are kept; the previous file is saved as marketplace.json.bak), then registered
# with `codex plugin add`. Works in Windows PowerShell 5.1 and PowerShell 7.
param([string]$Version, [switch]$Uninstall)

# Everything runs in a child scope, so `irm ... | iex` leaves no functions or
# preferences behind; exit is called only when run as a file (it would close an
# interactive window).
& {
  $ErrorActionPreference = 'Stop'
  $ProgressPreference = 'SilentlyContinue'
  $Repo = 'OWNER/REPO'
  $Releases = "https://github.com/$Repo/releases"
  $Target = 'win32-x64'
  $UserHome = $env:USERPROFILE
  $PluginsDir = Join-Path $UserHome '.codex\plugins'
  $Dest = Join-Path $PluginsDir 'doculizer'
  $Market = Join-Path $UserHome '.agents\plugins\marketplace.json'
  $state = @{ Work = $null }

  # Run with the plugin's bundled Node.js: `check|add|remove <marketplace.json>`
  # validates the marketplace and adds or removes only the doculizer entry (backup
  # first, UTF-8 without BOM), printing the status, the marketplace name and its
  # display name. Node.js avoids Windows PowerShell 5.1's JSON writer pitfalls.
  $HelperJs = @'
const fs = require('fs'), path = require('path');
const action = process.argv[1], file = process.argv[2];
function fail(message) { console.error('Error: ' + message); process.exit(1); }
function read(name) {
  try { return fs.readFileSync(name, 'utf8').replace(/^\uFEFF/, ''); }
  catch (e) { if (e.code === 'ENOENT') return null; fail('Cannot read ' + name + ': ' + e.message); }
}
const entry = { name: 'doculizer', source: { source: 'local', path: './.codex/plugins/doculizer' },
  policy: { installation: 'AVAILABLE', authentication: 'ON_INSTALL' }, category: 'Productivity' };
const text = read(file);
let market = { name: 'local-dev', interface: { displayName: 'Local dev' }, plugins: [] };
if (text !== null) {
  try { market = JSON.parse(text); }
  catch (e) { fail(file + ' is not valid JSON (' + e.message + '). Fix or move it, then run the installer again; nothing was changed.'); }
  const list = market && market.plugins;
  if (!market || typeof market !== 'object' || Array.isArray(market) || typeof market.name !== 'string' || !market.name
      || (list !== undefined && (!Array.isArray(list) || list.some((p) => !p || typeof p !== 'object'))))
    fail(file + ' is not a plugin marketplace (an object with a name and a list of plugins). Fix or move it, then run the installer again; nothing was changed.');
}
const plugins = market.plugins || [];
let next = null;
if (action === 'add') {
  next = [];
  for (const p of plugins) if (p.name !== 'doculizer') next.push(p); else if (!next.includes(entry)) next.push(entry);
  if (!next.includes(entry)) next.push(entry);
} else if (action === 'remove' && text !== null) next = plugins.filter((p) => p.name !== 'doculizer');
let status = 'unchanged';
if (next && (text === null || JSON.stringify(next) !== JSON.stringify(market.plugins))) {
  market.plugins = next;
  if (text === null) fs.mkdirSync(path.dirname(file), { recursive: true });
  else fs.copyFileSync(file, file + '.bak');
  fs.writeFileSync(file + '.tmp', JSON.stringify(market, null, 2) + '\n');
  fs.renameSync(file + '.tmp', file);
  status = text === null ? 'created' : 'updated';
}
const label = market.interface && typeof market.interface.displayName === 'string' ? market.interface.displayName : market.name;
console.log(status + '\n' + market.name + '\n' + label);
'@

  # A Doculizer plugin folder's version, or $null when the folder is not one.
  function Get-PluginVersion([string]$Dir) {
    try { $manifest = [IO.File]::ReadAllText((Join-Path $Dir '.codex-plugin\plugin.json')) | ConvertFrom-Json } catch { return $null }
    if ($manifest.name -ceq 'doculizer') { return [string]$manifest.version }
    return $null
  }

  # Text of native output merged with 2>&1 (Windows PowerShell wraps stderr lines in ErrorRecords).
  filter ConvertTo-Line { if ($_ -is [Management.Automation.ErrorRecord]) { $_.Exception.Message } else { "$_" } }

  # Returns the helper's three output lines; its error message becomes the exception.
  function Invoke-Helper([string]$Node, [string]$Action) {
    $ErrorActionPreference = 'Continue'
    $out = @(& $Node -e $HelperJs $Action $Market 2>&1 | ConvertTo-Line)
    if ($LASTEXITCODE -ne 0) { throw (($out -join "`n") -replace '^Error: ', '') }
    return $out
  }

  # codex on PATH, else the CLI ChatGPT Desktop (MSIX package OpenAI.Codex) runs,
  # else the newest copy Desktop keeps in %LOCALAPPDATA%\OpenAI\Codex\bin.
  function Find-Codex {
    $command = Get-Command codex -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($command) { return $command.Path }
    try {
      $package = Get-AppxPackage -Name OpenAI.Codex -ErrorAction Stop | Sort-Object { [version]$_.Version } -Descending | Select-Object -First 1
      if ($package) {
        $exe = Join-Path $package.InstallLocation 'app\resources\codex.exe'
        if (Test-Path -LiteralPath $exe) { return $exe }
      }
    } catch { }
    $exe = Get-ChildItem -Path (Join-Path $env:LOCALAPPDATA 'OpenAI\Codex\bin\*\codex.exe') -ErrorAction SilentlyContinue |
      Sort-Object LastWriteTime -Descending | Select-Object -First 1
    if ($exe) { return $exe.FullName }
    return $null
  }

  # Whether ChatGPT Desktop runs Doculizer's servers from Codex's copy, which Codex then cannot replace or remove.
  function Test-DoculizerRunning {
    $pattern = Join-Path $PluginsDir 'cache\*\doculizer\*'
    return @(Get-Process -Name node -ErrorAction SilentlyContinue | Where-Object { $_.Path -like $pattern }).Count -gt 0
  }

  # Run `codex plugin <add|remove> doculizer@<marketplace>`; $false when Codex is missing or fails.
  function Invoke-Codex([string]$Verb, [string]$MarketName) {
    $codex = Find-Codex
    if (-not $codex) { Write-Host 'The Codex CLI was not found (neither codex on PATH nor the one ChatGPT Desktop ships).'; return $false }
    Write-Host "Running: codex plugin $Verb doculizer@$MarketName"
    $ErrorActionPreference = 'Continue'
    & $codex plugin $Verb "doculizer@$MarketName" 2>&1 | ConvertTo-Line | ForEach-Object { Write-Host "  $_" }
    if ($LASTEXITCODE -ne 0) { Write-Host "codex plugin $Verb failed (exit code $LASTEXITCODE)."; return $false }
    return $true
  }

  function Save-Url([string]$Url, [string]$File) {
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
    Write-Host "Downloading $Url"
    try { Invoke-WebRequest -Uri $Url -OutFile $File -UseBasicParsing }
    catch { throw "Could not download ${Url}: $($_.Exception.Message)" }
  }

  # Download the release zip named in SHA256SUMS, verify it and unpack it in $Work.
  function Get-Release([string]$Work) {
    $sumsUrl = if ($Version) { "$Releases/download/v$Version/SHA256SUMS" } else { "$Releases/latest/download/SHA256SUMS" }
    $sums = Join-Path $Work 'SHA256SUMS'
    Save-Url $sumsUrl $sums
    $pattern = '^([0-9a-fA-F]{64}) [ *](doculizer-([0-9A-Za-z.+-]+)-' + $Target + '\.zip)$'
    $found = @([IO.File]::ReadAllLines($sums) | ForEach-Object { [regex]::Match($_.TrimEnd(), $pattern) } | Where-Object { $_.Success })
    if ($found.Count -eq 0) { throw "$sumsUrl lists no doculizer $Target archive." }
    if ($found.Count -gt 1) { throw "$sumsUrl lists more than one doculizer $Target archive." }
    $expected = $found[0].Groups[1].Value.ToLowerInvariant()
    $asset = $found[0].Groups[2].Value
    $zip = Join-Path $Work $asset
    Save-Url "$Releases/download/v$($found[0].Groups[3].Value)/$asset" $zip
    $actual = (Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($actual -ne $expected) { throw "Checksum mismatch for $asset (expected $expected, got $actual). Nothing was installed." }
    Write-Host "Verified $asset (SHA-256)"
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    [IO.Compression.ZipFile]::ExtractToDirectory($zip, $Work)
    Remove-Item -LiteralPath $zip, $sums
    $src = Join-Path $Work "doculizer-$Target"
    if (-not (Test-Path -LiteralPath (Join-Path $src '.codex-plugin\plugin.json'))) { throw "$asset does not contain doculizer-$Target." }
    return $src
  }

  # Download the Node.js runtime $Src\dependencies.txt pins, verify it and unpack
  # only its executable into $Work, to run the plugin's dependency installer.
  function Get-BootstrapNode([string]$Src, [string]$Work) {
    $pattern = '^node ([0-9a-f]{64}) (\S+/(node-v[0-9A-Za-z.+-]+-win-x64)\.zip)$'
    $pin = @([IO.File]::ReadAllLines((Join-Path $Src 'dependencies.txt')) | ForEach-Object { [regex]::Match($_.Trim(), $pattern) } | Where-Object { $_.Success })
    if ($pin.Count -ne 1) { throw "$Src\dependencies.txt pins no Node.js runtime for $Target." }
    $name = $pin[0].Groups[3].Value
    $downloads = Join-Path $Work 'downloads'
    $null = New-Item -ItemType Directory -Force -Path $downloads
    $zip = Join-Path $downloads "$name.zip"
    Save-Url $pin[0].Groups[2].Value $zip
    $actual = (Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($actual -ne $pin[0].Groups[1].Value) { throw "Checksum mismatch for $name.zip (expected $($pin[0].Groups[1].Value), got $actual). Nothing was installed." }
    Write-Host "Verified $name.zip (SHA-256)"
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $node = Join-Path $Work 'bootstrap\node.exe'
    $null = New-Item -ItemType Directory -Force -Path (Split-Path $node)
    $archive = [IO.Compression.ZipFile]::OpenRead($zip)
    try {
      $entry = $archive.GetEntry("$name/node.exe")
      if (-not $entry) { throw "$name.zip holds no node.exe." }
      [IO.Compression.ZipFileExtensions]::ExtractToFile($entry, $node)
    } finally { $archive.Dispose() }
    return $node
  }

  # Run the plugin's dependency installer on the staged copy, showing its progress.
  function Install-Components([string]$Node, [string]$Plugin) {
    Write-Host "Downloading Doculizer's components from their publishers"
    $ErrorActionPreference = 'Continue'
    & $Node --use-system-ca (Join-Path $Plugin 'scripts\install-dependencies.mjs') $Plugin (Join-Path $state.Work 'downloads') 2>&1 | ConvertTo-Line | ForEach-Object { Write-Host "  $_" }
    if ($LASTEXITCODE -ne 0) { throw "Downloading Doculizer's components failed (see above); nothing was changed." }
  }

  function New-Work {
    $null = New-Item -ItemType Directory -Force -Path $PluginsDir
    $state.Work = Join-Path $PluginsDir ('.doculizer-install-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
    $null = New-Item -ItemType Directory -Path $state.Work
  }

  # Rename a folder, retrying while antivirus or indexing briefly holds it.
  function Move-Folder([string]$From, [string]$To) {
    for ($attempt = 1; ; $attempt++) {
      try { [IO.Directory]::Move($From, $To); return }
      catch {
        if ($attempt -ge 10) { throw "Could not move $From to $To ($($_.Exception.GetBaseException().Message)). Close programs using it, then run the installer again." }
        Start-Sleep -Milliseconds 500
      }
    }
  }

  # Delete a folder; a junction or symbolic link is removed without touching its target.
  function Remove-Folder([string]$Path) {
    $item = Get-Item -LiteralPath $Path -Force -ErrorAction SilentlyContinue
    if (-not $item) { return }
    if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { $item.Delete(); return }
    for ($attempt = 1; ; $attempt++) {
      try { Remove-Item -LiteralPath $Path -Recurse -Force; return }
      catch { if ($attempt -ge 5) { throw }; Start-Sleep -Milliseconds 500 }
    }
  }

  function Install-Doculizer {
    if (-not $Version -and $PSScriptRoot -and (Test-Path -LiteralPath (Join-Path $PSScriptRoot "doculizer-$Target\.codex-plugin\plugin.json"))) {
      $src = Join-Path $PSScriptRoot "doculizer-$Target"
      Write-Host "Installing from $src"
    } else {
      New-Work
      $src = Get-Release $state.Work
    }
    $newVersion = Get-PluginVersion $src
    if ($null -eq $newVersion) { throw "$src is not a Doculizer plugin folder." }
    # A release zip lacks the components; a folder built with npm run package has them.
    $node = Join-Path $src 'runtime\node.exe'
    if (-not (Test-Path -LiteralPath $node)) {
      if (-not (Test-Path -LiteralPath (Join-Path $src 'dependencies.txt'))) { throw "$src has neither runtime\node.exe nor dependencies.txt. Extract the whole zip, then run the installer again." }
      if (-not $state.Work) { New-Work }
      $node = Get-BootstrapNode $src $state.Work
    }
    if ((Test-Path -LiteralPath $Dest) -and $null -eq (Get-PluginVersion $Dest)) {
      throw "$Dest exists but is not a Doculizer plugin folder. Move it away and run the installer again; nothing was changed."
    }
    $null = Invoke-Helper $node 'check'

    # Stage a full copy beside the target, then swap it in, so a failure never leaves a partial plugin.
    if (-not $state.Work) { New-Work }
    $staged = Join-Path $state.Work "doculizer-$Target"
    if ($src -ne $staged) {
      $log = robocopy $src $staged /E /R:2 /W:1 /NP /NFL /NDL /NJH /NJS
      if ($LASTEXITCODE -ge 8) { throw "Copying the plugin failed; nothing was changed.`n$($log -join "`n")" }
    }
    if (-not (Test-Path -LiteralPath (Join-Path $staged 'runtime\node.exe'))) { Install-Components $node $staged }
    # Files extracted from a downloaded zip carry the mark of the web; installed files should not.
    Get-ChildItem -LiteralPath $staged -Recurse -File -Force | Unblock-File
    if (Test-Path -LiteralPath $Dest) { Move-Folder $Dest (Join-Path $state.Work 'previous') }
    Move-Folder $staged $Dest
    Write-Host "Installed Doculizer $newVersion in $Dest"

    $status, $marketName, $label = Invoke-Helper (Join-Path $Dest 'runtime\node.exe') 'add'
    switch ($status) {
      'created' { Write-Host "Created the marketplace $Market" }
      'updated' { Write-Host "Listed Doculizer in $Market (previous file saved as marketplace.json.bak)" }
      default { Write-Host "$Market already lists Doculizer" }
    }

    $registered = Invoke-Codex 'add' $marketName
    Write-Host ''
    if ($registered) {
      Write-Host "Done. Restart ChatGPT Desktop (quit it fully, then open it again) to load Doculizer $newVersion."
    } elseif (Test-DoculizerRunning) {
      Write-Host 'ChatGPT Desktop is running Doculizer, so Codex could not replace its copy. Quit ChatGPT Desktop'
      Write-Host 'fully (also from the notification area), run this installer again, then open ChatGPT Desktop.'
    } else {
      Write-Host 'Doculizer is installed but not registered with Codex. To finish:'
      Write-Host '  1. Restart ChatGPT Desktop (quit it fully, then open it again).'
      Write-Host "  2. Open Plugins and choose '$label' in the source menu."
      Write-Host '  3. Install Doculizer, then run its setup.'
    }
    Write-Host 'Doculizer works only in threads that run locally.'
  }

  function Uninstall-Doculizer {
    if (Test-DoculizerRunning) {
      throw 'ChatGPT Desktop is running Doculizer. Quit ChatGPT Desktop fully (also from the notification area), then run the uninstaller again; nothing was changed.'
    }
    $ours = $null
    if (Test-Path -LiteralPath $Dest) { $ours = $null -ne (Get-PluginVersion $Dest) }
    $node = $null
    if ($ours) { $node = Join-Path $Dest 'runtime\node.exe' }
    if (-not $node -or -not (Test-Path -LiteralPath $node)) {
      $node = Get-ChildItem -Path (Join-Path $PluginsDir 'cache\*\doculizer\*\runtime\node.exe') -ErrorAction SilentlyContinue |
        Sort-Object LastWriteTime -Descending | Select-Object -First 1 -ExpandProperty FullName
    }
    if (-not $node) { $node = Get-Command node -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty Path }

    $marketName = 'local-dev'
    if (Test-Path -LiteralPath $Market) {
      if ($node) {
        $status, $marketName, $label = Invoke-Helper $node 'remove'
        if ($status -eq 'updated') { Write-Host "Removed Doculizer from $Market (previous file saved as marketplace.json.bak)" }
      } elseif ([IO.File]::ReadAllText($Market) -match '"doculizer"') {
        Write-Host "No Node.js found to edit ${Market}: remove its 'doculizer' entry by hand."
      }
    }

    if (-not (Invoke-Codex 'remove' $marketName)) {
      Write-Host "If ChatGPT Desktop still lists Doculizer, uninstall it on its Plugins page."
    }

    if ($ours) { Remove-Folder $Dest; Write-Host "Removed $Dest" }
    elseif ($null -ne $ours) { Write-Host "$Dest is not a Doculizer plugin folder; left it alone." }
    Write-Host ''
    Write-Host 'Doculizer is uninstalled. Your settings and designs remain in'
    Write-Host "  $(Join-Path $env:LOCALAPPDATA 'Doculizer')"
    Write-Host 'and saved documents where they were saved (by default Documents\Doculizer).'
    Write-Host 'Restart ChatGPT Desktop to finish.'
  }

  $failed = $false
  try {
    if ($Version) {
      $Version = $Version -replace '^v', ''
      if ($Version -notmatch '^[0-9A-Za-z.+-]+$') { throw "Not a release number: $Version" }
    }
    if (-not [Environment]::Is64BitOperatingSystem) { throw 'Doculizer needs 64-bit Windows.' }
    if ($Uninstall) { Uninstall-Doculizer } else { Install-Doculizer }
  } catch {
    Write-Host "Error: $($_.Exception.Message)" -ForegroundColor Red
    $failed = $true
  } finally {
    if ($state.Work) {
      $previous = Join-Path $state.Work 'previous'
      if ((Test-Path -LiteralPath $previous) -and -not (Test-Path -LiteralPath $Dest)) { Move-Folder $previous $Dest }
      try { Remove-Folder $previous; Remove-Folder $state.Work }
      catch { Write-Host "Could not remove $($state.Work); delete it yourself." }
    }
  }
  if ($failed -and $PSScriptRoot) { exit 1 }
}
