param(
    [ValidateSet('read-only', 'workspace-write', 'review')]
    [string]$Mode = 'read-only',

    [string]$Cwd = (Get-Location).Path,

    [string]$Prompt = '',

    [string]$PromptFile = '',

    [string]$OutFile = '',

    [string]$Model = '',

    [ValidateSet('', 'low', 'medium', 'high')]
    [string]$Effort = '',

    [string]$ReviewTarget = 'uncommitted',

    [string]$Resume = '',

    [switch]$Ephemeral,

    [switch]$SkipGitCheck,

    [switch]$PopoutMonitor
)

$ErrorActionPreference = 'Stop'
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
[Console]::OutputEncoding = $utf8NoBom

if (-not (Test-Path -LiteralPath $Cwd)) {
    Write-Error "Working directory does not exist: $Cwd"
    exit 2
}
$resolvedCwd = (Resolve-Path -LiteralPath $Cwd).Path

if (-not (Get-Command codex -ErrorAction SilentlyContinue)) {
    Write-Error "codex CLI not found in PATH."
    exit 127
}

$tmpRoot = Join-Path $env:TEMP 'codex-dispatch'
$runsDir = Join-Path $tmpRoot 'runs'
if (-not (Test-Path -LiteralPath $runsDir)) {
    New-Item -ItemType Directory -Path $runsDir -Force | Out-Null
}

# Best-effort cleanup of temp run metadata/logs older than 24h
try {
    $cutoff = (Get-Date).AddHours(-24)
    Get-ChildItem -LiteralPath $tmpRoot -File -ErrorAction SilentlyContinue |
        Where-Object { $_.Name -ne 'monitor.pid' -and $_.LastWriteTime -lt $cutoff } |
        Remove-Item -Force -ErrorAction SilentlyContinue
    Get-ChildItem -LiteralPath $runsDir -File -ErrorAction SilentlyContinue |
        Where-Object { $_.LastWriteTime -lt $cutoff } |
        Remove-Item -Force -ErrorAction SilentlyContinue
} catch {}

$runId = [Guid]::NewGuid().ToString('N').Substring(0, 8)
$createdPromptFile = $false
$createdOutFile = $false
$isResume = -not [string]::IsNullOrWhiteSpace($Resume)

if ($PromptFile) {
    if (-not (Test-Path -LiteralPath $PromptFile)) {
        Write-Error "PromptFile not found: $PromptFile"
        exit 2
    }
    $effectivePromptFile = (Resolve-Path -LiteralPath $PromptFile).Path
    $promptPreviewText = [System.IO.File]::ReadAllText($effectivePromptFile, $utf8NoBom)
} elseif ($Prompt) {
    $effectivePromptFile = Join-Path $tmpRoot "prompt_$runId.txt"
    [System.IO.File]::WriteAllText($effectivePromptFile, $Prompt, $utf8NoBom)
    $createdPromptFile = $true
    $promptPreviewText = $Prompt
} elseif ($Mode -ne 'review' -or $isResume) {
    Write-Error "Either -Prompt or -PromptFile is required."
    exit 2
} else {
    $effectivePromptFile = ''
    $promptPreviewText = "Code review ($ReviewTarget)"
}

$firstLine = (($promptPreviewText -split "`r?`n" | Where-Object { $_.Trim().Length -gt 0 } | Select-Object -First 1) -replace '\s+', ' ').Trim()
if (-not $firstLine) { $firstLine = if ($isResume) { "Resume $Resume" } else { "Codex $Mode task" } }
if ($firstLine.Length -gt 80) { $firstLine = $firstLine.Substring(0, 79) + '…' }

if ($OutFile) {
    $outParent = Split-Path -Parent $OutFile
    if ($outParent -and -not (Test-Path -LiteralPath $outParent)) {
        New-Item -ItemType Directory -Path $outParent -Force | Out-Null
    }
    $effectiveOutFile = $OutFile
} else {
    $effectiveOutFile = Join-Path $tmpRoot "out_$runId.txt"
    $createdOutFile = $true
}

$logFile = Join-Path $tmpRoot "log_$runId.log"
$runStateFile = Join-Path $runsDir "$runId.json"
$repoName = Split-Path -Leaf $resolvedCwd
if (-not $repoName) { $repoName = $resolvedCwd }

$displayMode = if ($isResume) { 'resume' } else { $Mode }
$runState = [ordered]@{
    id        = $runId
    mode      = $displayMode
    cwd       = $resolvedCwd
    repo      = $repoName
    title     = $firstLine
    status    = 'running'
    exitCode  = $null
    sessionId = if ($isResume -and $Resume -ne 'last') { $Resume } else { $null }
    startTime = [DateTimeOffset]::Now.ToString('o')
    endTime   = $null
    logFile   = $logFile
    runnerPid = $PID
}
[System.IO.File]::WriteAllText($runStateFile, ($runState | ConvertTo-Json -Depth 4), $utf8NoBom)

function Ensure-CodexMonitorWindow {
    if (-not $PopoutMonitor -or -not [Environment]::UserInteractive) { return }
    $monitorScript = Join-Path $PSScriptRoot 'codex-monitor.ps1'
    if (-not (Test-Path -LiteralPath $monitorScript)) { return }

    $pidFile = Join-Path $tmpRoot 'monitor.pid'
    $mutex = $null
    $acquired = $false
    try {
        $mutex = New-Object System.Threading.Mutex($false, 'Local\AntigravityCodexMonitorLaunch')
        try {
            $acquired = $mutex.WaitOne(2000)
        } catch [System.Threading.AbandonedMutexException] {
            $acquired = $true
        }

        if (Test-Path -LiteralPath $pidFile) {
            $existingPidText = [System.IO.File]::ReadAllText($pidFile, $utf8NoBom).Trim()
            $existingPid = 0
            if ([int]::TryParse($existingPidText, [ref]$existingPid) -and $existingPid -gt 0) {
                $proc = Get-Process -Id $existingPid -ErrorAction SilentlyContinue
                if ($proc -and $proc.ProcessName -match 'pwsh|powershell') {
                    return
                }
            }
        }

        $pwshCmd = Get-Command pwsh.exe -ErrorAction SilentlyContinue
        if (-not $pwshCmd) { $pwshCmd = Get-Command powershell.exe -ErrorAction SilentlyContinue }
        if (-not $pwshCmd) { return }
        $pwshExe = $pwshCmd.Source

        $wtCmd = Get-Command wt.exe -ErrorAction SilentlyContinue
        if ($wtCmd) {
            $wtExe = $wtCmd.Source
            $wtArgStr = "-w codex-monitor new-tab --title `"Codex CLI Live Monitor`" `"$pwshExe`" -NoProfile -ExecutionPolicy Bypass -File `"$monitorScript`" -StateRoot `"$tmpRoot`""
            Start-Process -FilePath $wtExe -ArgumentList $wtArgStr | Out-Null
        } else {
            $psArgStr = "-NoProfile -ExecutionPolicy Bypass -File `"$monitorScript`" -StateRoot `"$tmpRoot`""
            Start-Process -FilePath $pwshExe -ArgumentList $psArgStr | Out-Null
        }
        Start-Sleep -Milliseconds 350
    } catch {
        # Never block Codex task execution if launching the monitor window fails
    } finally {
        if ($acquired -and $mutex) { try { $mutex.ReleaseMutex() } catch {} }
        if ($mutex) { $mutex.Dispose() }
    }
}

Ensure-CodexMonitorWindow

# Auto-detect whether Cwd is inside a git repository
$isGitRepo = $false
try {
    $gitCheck = & git -C $resolvedCwd rev-parse --is-inside-work-tree 2>$null
    if ($LASTEXITCODE -eq 0 -and $gitCheck -eq 'true') {
        $isGitRepo = $true
    }
} catch {
    $isGitRepo = $false
}

$argsList = New-Object System.Collections.Generic.List[string]
$argsList.Add('exec')

if ($isResume) {
    $argsList.Add('resume')
    $argsList.Add('-c')
    $argsList.Add('approval_policy="never"')
    if ($Resume -eq 'last') {
        $argsList.Add('--last')
    } else {
        $argsList.Add('--all')
    }
} elseif ($Mode -eq 'review') {
    $argsList.Add('review')
    $argsList.Add('-c')
    $argsList.Add('approval_policy="never"')
    if ($ReviewTarget -eq 'uncommitted') {
        $argsList.Add('--uncommitted')
    } elseif ($ReviewTarget -like 'base:*') {
        $argsList.Add('--base')
        $argsList.Add($ReviewTarget.Substring(5))
    } elseif ($ReviewTarget -like 'commit:*') {
        $argsList.Add('--commit')
        $argsList.Add($ReviewTarget.Substring(7))
    } else {
        Write-Error "Unsupported ReviewTarget '$ReviewTarget'. Use 'uncommitted', 'base:<branch>', or 'commit:<sha>'."
        exit 2
    }
} else {
    $argsList.Add('-s')
    $argsList.Add($Mode)
    $argsList.Add('-c')
    $argsList.Add('approval_policy="never"')
    $argsList.Add('-C')
    $argsList.Add($resolvedCwd)
    $argsList.Add('--color')
    $argsList.Add('never')
}

if ($Ephemeral) {
    $argsList.Add('--ephemeral')
}
if ($SkipGitCheck -or (-not $isGitRepo)) {
    $argsList.Add('--skip-git-repo-check')
}
if ($Model) {
    $argsList.Add('-m')
    $argsList.Add($Model)
}
if ($Effort) {
    $argsList.Add('--effort')
    $argsList.Add($Effort)
}

$argsList.Add('-o')
$argsList.Add($effectiveOutFile)

if ($isResume -and $Resume -ne 'last') {
    $argsList.Add($Resume)
}

if ($effectivePromptFile) {
    $argsList.Add('-')
}

function Quote-CmdArg([string]$s) {
    if ($s -match '[\s"&|<>^()]') {
        return '"' + ($s -replace '"', '\"') + '"'
    }
    return $s
}

$quotedArgs = ($argsList | ForEach-Object { Quote-CmdArg $_ }) -join ' '
if ($effectivePromptFile) {
    $cmdLine = "codex $quotedArgs < `"$effectivePromptFile`" > `"$logFile`" 2>&1"
} else {
    $cmdLine = "codex $quotedArgs > `"$logFile`" 2>&1"
}

function Extract-SessionId([string]$path) {
    if (-not $path -or -not (Test-Path -LiteralPath $path)) { return $null }
    try {
        $head = Get-Content -LiteralPath $path -TotalCount 40 -Encoding UTF8 -ErrorAction SilentlyContinue
        foreach ($ln in $head) {
            if ($ln -match 'session id:\s*([0-9a-fA-F-]{16,})') {
                return $Matches[1]
            }
        }
    } catch {}
    return $null
}

$prevLocation = Get-Location
$exitCode = 1
$detectedSessionId = $null
try {
    if ($Mode -eq 'review' -or $isResume) {
        Set-Location -LiteralPath $resolvedCwd
    }
    cmd /c $cmdLine
    $exitCode = $LASTEXITCODE
} finally {
    Set-Location -LiteralPath $prevLocation.Path
    if ($createdPromptFile -and (Test-Path -LiteralPath $effectivePromptFile)) {
        Remove-Item -LiteralPath $effectivePromptFile -Force -ErrorAction SilentlyContinue
    }
    $detectedSessionId = Extract-SessionId $logFile
    if (-not $detectedSessionId -and $isResume -and $Resume -ne 'last') {
        $detectedSessionId = $Resume
    }
    $runState.sessionId = $detectedSessionId
    $runState.exitCode = $exitCode
    $runState.endTime = [DateTimeOffset]::Now.ToString('o')
    $runState.status = if ($exitCode -eq 0 -and (Test-Path -LiteralPath $effectiveOutFile)) { 'done' } else { 'failed' }
    try {
        [System.IO.File]::WriteAllText($runStateFile, ($runState | ConvertTo-Json -Depth 4), $utf8NoBom)
    } catch {}
}

if ($exitCode -eq 0 -and (Test-Path -LiteralPath $effectiveOutFile)) {
    $resultText = [System.IO.File]::ReadAllText($effectiveOutFile, $utf8NoBom).TrimEnd()
    Write-Output $resultText
    if ($detectedSessionId -and (-not $Ephemeral)) {
        Write-Output "[codex-session] $detectedSessionId"
    }
    if ($createdOutFile) {
        Remove-Item -LiteralPath $effectiveOutFile -Force -ErrorAction SilentlyContinue
    }
    exit 0
} else {
    Write-Output "[codex-dispatch] FAILED (exit=$exitCode)"
    Write-Output "[codex-dispatch] Log: $logFile"
    if (Test-Path -LiteralPath $logFile) {
        Write-Output "--- Last 40 log lines ---"
        Get-Content -LiteralPath $logFile -Tail 40 -Encoding UTF8 -ErrorAction SilentlyContinue
    }
    if ($createdOutFile -and (Test-Path -LiteralPath $effectiveOutFile)) {
        Remove-Item -LiteralPath $effectiveOutFile -Force -ErrorAction SilentlyContinue
    }
    if ($exitCode -eq 0) { exit 1 } else { exit $exitCode }
}
