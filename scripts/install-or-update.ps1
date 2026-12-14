<#
.SYNOPSIS
    Guided installer and updater for PisarIO Chrome/Chromium Extension.
.DESCRIPTION
    Works both via one-liner (`irm ... | iex`) and as a local script (`.\install-or-update.ps1`).
    Compatible with Windows PowerShell 5.1+ and PowerShell 7+.
    - Downloads the latest verified release from GitHub Releases (or runs `git pull --ff-only` inside a Git clone).
    - Verifies SHA-256 integrity against `SHA256SUMS.txt` before extracting.
    - Copies the extension folder path to the clipboard, creates a one-click `Aktualizovat-PisarIO.cmd` shortcut,
      prints clear step-by-step instructions in Czech, and optionally opens Explorer + Chrome for the user.
#>
param(
    [Parameter()]
    [string]$RepoSlug = 'nosmall/pisario',

    [Parameter()]
    [string]$InstallRoot = (Join-Path $env:LOCALAPPDATA 'PisarIO'),

    [Parameter()]
    [int]$TimeoutSec = 30,

    [Parameter()]
    [switch]$Force,

    [Parameter()]
    [switch]$NoPrompt,

    [Parameter()]
    [switch]$WhatIf
)

function Invoke-PisarInstaller {
    [CmdletBinding(SupportsShouldProcess = $true)]
    param(
        [Parameter()]
        [ValidatePattern('^[A-Za-z0-9_.-]{1,39}/[A-Za-z0-9_.-]{1,100}$')]
        [string]$RepoSlug = 'nosmall/pisario',

        [Parameter()]
        [string]$InstallRoot = (Join-Path $env:LOCALAPPDATA 'PisarIO'),

        [Parameter()]
        [ValidateRange(5, 120)]
        [int]$TimeoutSec = 30,

        [Parameter()]
        [switch]$Force,

        [Parameter()]
        [switch]$NoPrompt,

        [Parameter()]
        [string]$CallerScriptRoot = ''
    )

    Set-StrictMode -Version Latest
    $ErrorActionPreference = 'Stop'

    function Write-Step {
        param([string]$Step, [string]$Text)
        Write-Host ""
        Write-Host "[$Step] $Text" -ForegroundColor Cyan
    }

    function Write-Log {
        param(
            [Parameter(Mandatory = $true)]
            [string]$Message,
            [ValidateSet('INFO', 'OK', 'WARN', 'ERROR')]
            [string]$Level = 'INFO'
        )
        $ts = Get-Date -Format 'yyyy-MM-dd HH:mm:ss'
        $color = 'Gray'
        if ($Level -eq 'OK') { $color = 'Green' }
        elseif ($Level -eq 'WARN') { $color = 'Yellow' }
        elseif ($Level -eq 'ERROR') { $color = 'Red' }
        Write-Host "[$ts] [$Level] $Message" -ForegroundColor $color
    }

    function Get-LocalManifestVersion {
        param([string]$ManifestPath)
        if (-not (Test-Path -LiteralPath $ManifestPath)) {
            return $null
        }
        try {
            $raw = Get-Content -LiteralPath $ManifestPath -Raw -Encoding UTF8 | ConvertFrom-Json
            return [string]$raw.version
        } catch {
            return $null
        }
    }

    function Find-InstalledChromiumBrowser {
        $candidates = @()
        $roots = @($env:ProgramFiles, ${env:ProgramFiles(x86)}, $env:LOCALAPPDATA) | Where-Object { $_ }
        foreach ($r in $roots) {
            $candidates += [PSCustomObject]@{ Name = 'Google Chrome'; Exe = (Join-Path $r 'Google\Chrome\Application\chrome.exe'); Url = 'chrome://extensions' }
            $candidates += [PSCustomObject]@{ Name = 'Brave';         Exe = (Join-Path $r 'BraveSoftware\Brave-Browser\Application\brave.exe'); Url = 'brave://extensions' }
            $candidates += [PSCustomObject]@{ Name = 'Microsoft Edge'; Exe = (Join-Path $r 'Microsoft\Edge\Application\msedge.exe'); Url = 'edge://extensions' }
            $candidates += [PSCustomObject]@{ Name = 'Vivaldi';       Exe = (Join-Path $r 'Vivaldi\Application\vivaldi.exe'); Url = 'vivaldi://extensions' }
        }
        foreach ($item in $candidates) {
            if (Test-Path -LiteralPath $item.Exe) {
                return $item
            }
        }
        return $null
    }

    function Test-InteractivePromptAllowed {
        if ($NoPrompt) { return $false }
        if (-not [Environment]::UserInteractive) { return $false }
        try {
            if ($Host.Name -ne 'ConsoleHost') { return $false }
            if ([Console]::IsInputRedirected -or [Console]::IsOutputRedirected) { return $false }
            $cmdLine = [Environment]::CommandLine
            if ($cmdLine -match '(?i)-NonInteractive') { return $false }
            return $true
        } catch {
            return $false
        }
    }

    function Copy-PathToClipboard {
        param([string]$PathValue)
        try {
            Set-Clipboard -Value $PathValue
            return $true
        } catch {
            return $false
        }
    }

    function Show-GuidedInstructions {
        param(
            [string]$ExtensionDir,
            [string]$Version,
            [ValidateSet('FirstInstall', 'Updated', 'AlreadyCurrent')]
            [string]$Mode
        )
        $copied = Copy-PathToClipboard -PathValue $ExtensionDir
        $browser = Find-InstalledChromiumBrowser
        $extUrl = if ($browser) { $browser.Url } else { 'chrome://extensions' }
        $browserName = if ($browser) { $browser.Name } else { 'Google Chrome' }

        Write-Host ""
        Write-Host "======================================================================" -ForegroundColor Green
        if ($Mode -eq 'FirstInstall') {
            Write-Host "  HOTOVO! PisarIO v$Version je pripraveno na disku." -ForegroundColor Green
        } elseif ($Mode -eq 'Updated') {
            Write-Host "  AKTUALIZOVANO! Soubory PisarIO byly povyseny na v$Version." -ForegroundColor Green
        } else {
            Write-Host "  PisarIO v$Version uz mas na disku v nejnovejsi verzi." -ForegroundColor Green
        }
        Write-Host "======================================================================" -ForegroundColor Green
        Write-Host "  Slozka rozsireni: $ExtensionDir" -ForegroundColor White
        if ($copied) {
            Write-Host "  [OK] Tato cesta je NYNI ZKOPIROVANA VE TVE SCHRANCE (Ctrl+V)!" -ForegroundColor Yellow
        }
        Write-Host "----------------------------------------------------------------------" -ForegroundColor DarkGray

        if ($Mode -eq 'Updated') {
            Write-Host "  JAK DOKONCIT AKTUALIZACI V PROHLIZECI ($browserName):" -ForegroundColor Cyan
            Write-Host "    1. Otevri v prohlizeci kartu:  $extUrl" -ForegroundColor White
            Write-Host "    2. Na karte PisarIO klikni dole na kulatou sipku Obnovit (Reload)." -ForegroundColor White
            Write-Host "       (Vsechny tve sablony, zkratky i API klice zustanou zachovany.)" -ForegroundColor Gray
        } else {
            Write-Host "  JAK DOKONCIT INSTALACI V PROHLIZECI ($browserName) - 3 KROKY:" -ForegroundColor Cyan
            Write-Host "    KROK 1: Otevri v prohlizeci novou kartu a do adresy napis:" -ForegroundColor White
            Write-Host "            $extUrl" -ForegroundColor Yellow
            Write-Host "            (nebo menu vpravo nahore -> Rozsireni -> Spravovat rozsireni)" -ForegroundColor Gray
            Write-Host ""
            Write-Host "    KROK 2: Vpravo nahore zapni prepinac:" -ForegroundColor White
            Write-Host "            Rezim pro vyvojare  (Developer mode)" -ForegroundColor Yellow
            Write-Host ""
            Write-Host "    KROK 3: Vlevo nahore klikni na tlacitko:" -ForegroundColor White
            Write-Host "            Nacist rozbalene  (Load unpacked)" -ForegroundColor Yellow
            Write-Host "            -> V okne vyberu slozky klikni nahore do adresniho radku," -ForegroundColor Gray
            Write-Host "               stiskni Ctrl+V (vlozi se cesta k pisario-extension)," -ForegroundColor Gray
            Write-Host "               stiskni Enter a potvrd tlacitkem 'Vybrat slozku'." -ForegroundColor Gray
            Write-Host ""
            Write-Host "    TIP: Hned po nacteni se sam otevre Pruvodce nastavenim PisarIO," -ForegroundColor Green
            Write-Host "         kde muzes zapnout synchronizaci nebo nahrat zalohu z jineho PC." -ForegroundColor Green
        }
        Write-Host "======================================================================" -ForegroundColor Green

        if (Test-InteractivePromptAllowed) {
            Write-Host ""
            $answer = Read-Host "Chces ted otevrit slozku rozsireni v Pruzkumniku a spustit $browserName? [Enter = Ano / N = Ne]"
            if ([string]::IsNullOrWhiteSpace($answer) -or ($answer.Trim() -match '^(?i)(a|ano|y|yes)$')) {
                try {
                    Start-Process -FilePath 'explorer.exe' -ArgumentList "/select,`"$ExtensionDir`"" | Out-Null
                    Write-Log -Level 'OK' -Message "Otevren Pruzkumnik Windows se slozkou pisario-extension."
                } catch {
                    Write-Log -Level 'WARN' -Message "Nepodarilo se automaticky otevrit Pruzkumnik."
                }
                if ($browser) {
                    try {
                        Start-Process -FilePath $browser.Exe | Out-Null
                        [void](Copy-PathToClipboard -PathValue $ExtensionDir)
                        Write-Log -Level 'OK' -Message "Spusten $browserName. V prohlizeci otevri '$extUrl' a pri vyberu slozky stiskni Ctrl+V."
                    } catch {
                        Write-Log -Level 'WARN' -Message "Nepodarilo se spustit $browserName automaticky."
                    }
                }
            }
        }
    }

    Write-Host ""
    Write-Host "======================================================================" -ForegroundColor Cyan
    Write-Host "  PisarIO - Pruvodce instalaci a aktualizaci (GitHub: $RepoSlug)" -ForegroundColor Cyan
    Write-Host "======================================================================" -ForegroundColor Cyan

    [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

    # 1) Pokud je skript spusten primo z lokalniho Git klonu repozitare
    $scriptGitRoot = $null
    if (-not [string]::IsNullOrWhiteSpace($CallerScriptRoot)) {
        $candidateRoot = Split-Path -Parent $CallerScriptRoot
        if (Test-Path -LiteralPath (Join-Path $candidateRoot '.git')) {
            $scriptGitRoot = $candidateRoot
        }
    }

    if ($scriptGitRoot) {
        $gitCmd = Get-Command git -ErrorAction SilentlyContinue
        if (-not $gitCmd) {
            throw 'Byl detekovan Git repozitar, ale nastroj git neni v PATH.'
        }
        $extPath = Join-Path $scriptGitRoot 'pisario-extension'
        $beforeVer = Get-LocalManifestVersion -ManifestPath (Join-Path $extPath 'manifest.json')
        Write-Step '1/2' "Detekovan vyvojarsky Git klon v '$scriptGitRoot' (aktualni verze: v$beforeVer)."

        if ($PSCmdlet.ShouldProcess($scriptGitRoot, 'Run git pull --ff-only')) {
            Push-Location -LiteralPath $scriptGitRoot
            try {
                & git pull --ff-only
                if ($LASTEXITCODE -ne 0) {
                    throw "git pull skoncil s chybovym kodem $LASTEXITCODE."
                }
            } finally {
                Pop-Location
            }
            $afterVer = Get-LocalManifestVersion -ManifestPath (Join-Path $extPath 'manifest.json')
            $mode = if ($beforeVer -ne $afterVer) { 'Updated' } else { 'AlreadyCurrent' }
            Show-GuidedInstructions -ExtensionDir $extPath -Version $afterVer -Mode $mode
        }
        return $true
    }

    # 2) Standardni uzivatelska instalace / aktualizace z GitHub Releases
    $targetExtDir = Join-Path $InstallRoot 'pisario-extension'
    $currentVer = Get-LocalManifestVersion -ManifestPath (Join-Path $targetExtDir 'manifest.json')
    $apiUrl = "https://api.github.com/repos/$RepoSlug/releases/latest"

    Write-Step '1/4' "Kontroluji nejnovejsi verzi na GitHubu ($RepoSlug)..."
    $headers = @{
        'Accept'               = 'application/vnd.github+json'
        'User-Agent'           = 'PisarIO-Updater/1.3'
        'X-GitHub-Api-Version' = '2022-11-28'
    }

    $release = Invoke-RestMethod -Uri $apiUrl -Headers $headers -Method Get -TimeoutSec $TimeoutSec
    if ($release.draft -or $release.prerelease) {
        throw 'Nejnovejsi vydani na GitHubu je oznaceno jako draft/prerelease. Instalace prerusena.'
    }

    $latestTag = ([string]$release.tag_name).TrimStart('v', 'V')
    if ($currentVer) {
        Write-Log "Nalezena lokalni verze: v$currentVer | Nejnovejsi verze na GitHubu: v$latestTag"
    } else {
        Write-Log "Cista instalace | Nejnovejsi verze na GitHubu: v$latestTag"
    }

    if ($currentVer -and ($currentVer -eq $latestTag) -and (-not $Force)) {
        Show-GuidedInstructions -ExtensionDir $targetExtDir -Version $currentVer -Mode 'AlreadyCurrent'
        return $true
    }

    $zipAsset = $null
    $sumAsset = $null
    foreach ($asset in $release.assets) {
        $aName = [string]$asset.name
        if (-not $zipAsset -and $aName.EndsWith('.zip') -and ($aName -notmatch 'webstore')) {
            $zipAsset = $asset
        }
        if (-not $sumAsset -and ($aName -ieq 'SHA256SUMS.txt')) {
            $sumAsset = $asset
        }
    }

    if (-not $zipAsset) {
        throw "Ve vydani '$($release.tag_name)' nebyl nalezen instalacni ZIP balicek."
    }
    if (-not $sumAsset) {
        throw "Ve vydani '$($release.tag_name)' chybi soubor SHA256SUMS.txt pro overeni integrity."
    }

    $actionLabel = if ($currentVer) { "Update PisarIO v$currentVer -> v$latestTag" } else { "Install PisarIO v$latestTag" }
    if (-not $PSCmdlet.ShouldProcess($targetExtDir, $actionLabel)) {
        return $true
    }

    $tempDir = Join-Path ([IO.Path]::GetTempPath()) ("pisario-upd-" + [Guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Path $tempDir -Force | Out-Null

    try {
        $zipFile = Join-Path $tempDir $zipAsset.name
        $sumFile = Join-Path $tempDir 'SHA256SUMS.txt'

        Write-Step '2/4' "Stahuji '$($zipAsset.name)' a overuji kontrolni soucet SHA-256..."
        Invoke-WebRequest -Uri $zipAsset.browser_download_url -OutFile $zipFile -UseBasicParsing -TimeoutSec $TimeoutSec
        Invoke-WebRequest -Uri $sumAsset.browser_download_url -OutFile $sumFile -UseBasicParsing -TimeoutSec $TimeoutSec

        $expectedHash = $null
        foreach ($line in (Get-Content -LiteralPath $sumFile -Encoding UTF8)) {
            if ($line -match '^([0-9a-fA-F]{64})\s+\*?(.+)$') {
                if ($Matches[2].Trim() -eq $zipAsset.name) {
                    $expectedHash = $Matches[1].ToLowerInvariant()
                    break
                }
            }
        }

        if (-not $expectedHash) {
            throw "V souboru SHA256SUMS.txt nebyl nalezen otisk pro '$($zipAsset.name)'."
        }

        $actualHash = (Get-FileHash -LiteralPath $zipFile -Algorithm SHA256).Hash.ToLowerInvariant()
        if ($actualHash -ne $expectedHash) {
            throw "Kontrola SHA-256 SELHALA! Ocekavano $expectedHash, ale stazeno $actualHash."
        }
        Write-Log -Level 'OK' -Message "SHA-256 kontrolni soucet souhlasi ($actualHash)."

        Write-Step '3/4' "Rozbaluji rozsireni do '$targetExtDir'..."
        $extractDir = Join-Path $tempDir 'extracted'
        Expand-Archive -LiteralPath $zipFile -DestinationPath $extractDir -Force

        $unpackedSource = Join-Path $extractDir 'pisario-extension'
        if (-not (Test-Path -LiteralPath (Join-Path $unpackedSource 'manifest.json'))) {
            if (Test-Path -LiteralPath (Join-Path $extractDir 'manifest.json')) {
                $unpackedSource = $extractDir
            } else {
                throw 'Stazeny archiv neobsahuje platny manifest.json.'
            }
        }

        if (-not (Test-Path -LiteralPath $InstallRoot)) {
            New-Item -ItemType Directory -Path $InstallRoot -Force | Out-Null
        }

        $stagingDir = Join-Path $InstallRoot 'pisario-extension.new'
        $backupDir = Join-Path $InstallRoot 'pisario-extension.old'
        if (Test-Path -LiteralPath $stagingDir) { Remove-Item -LiteralPath $stagingDir -Recurse -Force }
        if (Test-Path -LiteralPath $backupDir) { Remove-Item -LiteralPath $backupDir -Recurse -Force }

        Copy-Item -LiteralPath $unpackedSource -Destination $stagingDir -Recurse -Force

        if (Test-Path -LiteralPath $targetExtDir) {
            Move-Item -LiteralPath $targetExtDir -Destination $backupDir -Force
        }
        Move-Item -LiteralPath $stagingDir -Destination $targetExtDir -Force
        if (Test-Path -LiteralPath $backupDir) {
            Remove-Item -LiteralPath $backupDir -Recurse -Force -ErrorAction SilentlyContinue
        }

        # Vytvor prakticky 1-klikovy aktualizacni zastupce primo ve slozce PisarIO
        $shortcutCmdPath = Join-Path $InstallRoot 'Aktualizovat-PisarIO.cmd'
        $shortcutLines = @(
            '@echo off',
            'setlocal',
            'echo Kontrola a aktualizace PisarIO z GitHub Releases...',
            "powershell.exe -NoProfile -ExecutionPolicy Bypass -Command `"irm https://raw.githubusercontent.com/$RepoSlug/HEAD/scripts/install-or-update.ps1 | iex`"",
            'echo.',
            'pause'
        )
        Set-Content -LiteralPath $shortcutCmdPath -Value ($shortcutLines -join "`r`n") -Encoding ASCII
        Write-Log -Level 'OK' -Message "Vytvoren zjednoduseny spoustec pro budouci aktualizace: $shortcutCmdPath"

        Write-Step '4/4' "Pripravuji instrukce pro nacteni do prohlizece..."
        $installMode = if ($currentVer) { 'Updated' } else { 'FirstInstall' }
        Show-GuidedInstructions -ExtensionDir $targetExtDir -Version $latestTag -Mode $installMode
        return $true
    } finally {
        if (Test-Path -LiteralPath $tempDir) {
            Remove-Item -LiteralPath $tempDir -Recurse -Force -ErrorAction SilentlyContinue
        }
    }
}

$pisarLaunchedFromFile = -not [string]::IsNullOrEmpty($PSCommandPath)
$pisarCallerDir = if ($pisarLaunchedFromFile) { Split-Path -Parent $PSCommandPath } else { '' }

try {
    [void](Invoke-PisarInstaller `
        -RepoSlug $RepoSlug `
        -InstallRoot $InstallRoot `
        -TimeoutSec $TimeoutSec `
        -Force:$Force `
        -NoPrompt:$NoPrompt `
        -CallerScriptRoot $pisarCallerDir `
        -WhatIf:$WhatIf)
    if ($pisarLaunchedFromFile) {
        exit 0
    }
} catch {
    $errTs = Get-Date -Format 'yyyy-MM-dd HH:mm:ss'
    Write-Host "[$errTs] [ERROR] $($_.Exception.Message)" -ForegroundColor Red
    if ($pisarLaunchedFromFile) {
        exit 1
    }
}
