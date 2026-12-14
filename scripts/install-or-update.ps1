<#
.SYNOPSIS
    Installs or updates PisarIO Chrome Extension from GitHub Releases (or via git pull).
.DESCRIPTION
    Compatible with Windows PowerShell 5.1+ and PowerShell 7+.
    - If TargetDir is inside an existing Git clone, updates via `git pull --ff-only`.
    - Otherwise downloads the latest `pisario-github-v*.zip` and `SHA256SUMS.txt`
      from GitHub Releases, verifies the SHA-256 checksum (fail-closed), and updates
      `%LOCALAPPDATA%\PisarIO\pisario-extension` without touching Chrome user data.
#>
[CmdletBinding(SupportsShouldProcess = $true)]
param(
    [Parameter()]
    [ValidatePattern('^[A-Za-z0-9_.-]{1,39}/[A-Za-z0-9_.-]{1,100}$')]
    [string]$RepoSlug = 'nosmall/pisario',

    [Parameter()]
    [string]$InstallRoot = (Join-Path $env:LOCALAPPDATA 'PisarIO'),

    [Parameter()]
    [ValidateRange(5, 120)]
    [int]$TimeoutSec = 30
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

function Write-Log {
    param(
        [Parameter(Mandatory = $true)]
        [string]$Message,
        [ValidateSet('INFO', 'WARN', 'ERROR')]
        [string]$Level = 'INFO'
    )
    $ts = Get-Date -Format 'yyyy-MM-dd HH:mm:ss'
    Write-Host "[$ts] [$Level] $Message"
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

try {
    [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

    $scriptGitRoot = $null
    if ($PSScriptRoot) {
        $candidateRoot = Split-Path -Parent $PSScriptRoot
        if (Test-Path -LiteralPath (Join-Path $candidateRoot '.git')) {
            $scriptGitRoot = $candidateRoot
        }
    }

    if ($scriptGitRoot) {
        $gitCmd = Get-Command git -ErrorAction SilentlyContinue
        if (-not $gitCmd) {
            throw 'Git repository detected, but git executable is not in PATH.'
        }
        $extPath = Join-Path $scriptGitRoot 'pisario-extension'
        $beforeVer = Get-LocalManifestVersion -ManifestPath (Join-Path $extPath 'manifest.json')
        Write-Log "Git repository detected at '$scriptGitRoot' (current version: $beforeVer)."

        if ($PSCmdlet.ShouldProcess($scriptGitRoot, 'Run git pull --ff-only')) {
            Push-Location -LiteralPath $scriptGitRoot
            try {
                & git pull --ff-only
                if ($LASTEXITCODE -ne 0) {
                    throw "git pull failed with exit code $LASTEXITCODE."
                }
            } finally {
                Pop-Location
            }
            $afterVer = Get-LocalManifestVersion -ManifestPath (Join-Path $extPath 'manifest.json')
            Write-Log "Repository updated successfully (version: $afterVer)."
            Write-Log "Next step: Open chrome://extensions and click the Reload icon on PisarIO."
        }
        exit 0
    }

    $targetExtDir = Join-Path $InstallRoot 'pisario-extension'
    $currentVer = Get-LocalManifestVersion -ManifestPath (Join-Path $targetExtDir 'manifest.json')
    $apiUrl = "https://api.github.com/repos/$RepoSlug/releases/latest"

    Write-Log "Checking latest GitHub Release from '$apiUrl'..."
    $headers = @{
        'Accept'               = 'application/vnd.github+json'
        'User-Agent'           = 'PisarIO-Updater/1.3'
        'X-GitHub-Api-Version' = '2022-11-28'
    }

    $release = Invoke-RestMethod -Uri $apiUrl -Headers $headers -Method Get -TimeoutSec $TimeoutSec
    if ($release.draft -or $release.prerelease) {
        throw 'Latest release is marked as draft or prerelease. Aborting.'
    }

    $latestTag = ([string]$release.tag_name).TrimStart('v', 'V')
    if ($currentVer -and ($currentVer -eq $latestTag)) {
        Write-Log "PisarIO is already up to date (v$currentVer) at '$targetExtDir'."
        exit 0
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
        throw "No GitHub Release ZIP asset found in release '$($release.tag_name)'."
    }
    if (-not $sumAsset) {
        throw "SHA256SUMS.txt is missing in release '$($release.tag_name)'. Refusing unverified update."
    }

    $actionLabel = if ($currentVer) { "Update v$currentVer -> v$latestTag" } else { "Install v$latestTag" }
    if (-not $PSCmdlet.ShouldProcess($targetExtDir, $actionLabel)) {
        exit 0
    }

    $tempDir = Join-Path ([IO.Path]::GetTempPath()) ("pisario-upd-" + [Guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Path $tempDir -Force | Out-Null

    try {
        $zipFile = Join-Path $tempDir $zipAsset.name
        $sumFile = Join-Path $tempDir 'SHA256SUMS.txt'

        Write-Log "Downloading '$($zipAsset.name)'..."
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
            throw "No SHA-256 entry found for '$($zipAsset.name)' in SHA256SUMS.txt."
        }

        $actualHash = (Get-FileHash -LiteralPath $zipFile -Algorithm SHA256).Hash.ToLowerInvariant()
        if ($actualHash -ne $expectedHash) {
            throw "SHA-256 verification FAILED! Expected $expectedHash, got $actualHash."
        }
        Write-Log "SHA-256 checksum verified ($actualHash)."

        $extractDir = Join-Path $tempDir 'extracted'
        Expand-Archive -LiteralPath $zipFile -DestinationPath $extractDir -Force

        $unpackedSource = Join-Path $extractDir 'pisario-extension'
        if (-not (Test-Path -LiteralPath (Join-Path $unpackedSource 'manifest.json'))) {
            if (Test-Path -LiteralPath (Join-Path $extractDir 'manifest.json')) {
                $unpackedSource = $extractDir
            } else {
                throw 'Extracted archive does not contain a valid manifest.json.'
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

        try {
            Set-Clipboard -Value $targetExtDir
            Write-Log "Extension folder path copied to clipboard: $targetExtDir"
        } catch {
            Write-Log "Extension folder path: $targetExtDir"
        }

        if ($currentVer) {
            Write-Log "SUCCESS: PisarIO updated from v$currentVer to v$latestTag."
            Write-Log "Open chrome://extensions and click the Reload button on the PisarIO card."
        } else {
            Write-Log "SUCCESS: PisarIO v$latestTag installed to '$targetExtDir'."
            Write-Log "1. Open chrome://extensions and enable Developer mode."
            Write-Log "2. Click 'Load unpacked' and paste the path from clipboard ($targetExtDir)."
        }
    } finally {
        if (Test-Path -LiteralPath $tempDir) {
            Remove-Item -LiteralPath $tempDir -Recurse -Force -ErrorAction SilentlyContinue
        }
    }
    exit 0
} catch {
    Write-Log -Level 'ERROR' -Message $_.Exception.Message
    exit 1
}
