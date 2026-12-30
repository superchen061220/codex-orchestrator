param(
    [string]$StateRoot = (Join-Path $env:TEMP 'codex-dispatch')
)

$ErrorActionPreference = 'SilentlyContinue'
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
[Console]::OutputEncoding = $utf8NoBom

$runsDir = Join-Path $StateRoot 'runs'
if (-not (Test-Path -LiteralPath $runsDir)) {
    New-Item -ItemType Directory -Path $runsDir -Force | Out-Null
}

$pidFile = Join-Path $StateRoot 'monitor.pid'
[System.IO.File]::WriteAllText($pidFile, "$PID", $utf8NoBom)

$esc = [char]27
$cReset  = "$esc[0m"
$cBold   = "$esc[1m"
$cDim    = "$esc[2m"
$cCyan   = "$esc[36m"
$cYellow = "$esc[33m"
$cGreen  = "$esc[32m"
$cRed    = "$esc[31m"
$cWhite  = "$esc[97m"

$spinner = @('|', '/', '-', '\')
$tick = 0

function Read-TailLines([string]$path, [int]$maxLines = 18) {
    if (-not $path -or -not (Test-Path -LiteralPath $path)) { return @() }
    try {
        $fs = [System.IO.FileStream]::new(
            $path,
            [System.IO.FileMode]::Open,
            [System.IO.FileAccess]::Read,
            [System.IO.FileShare]::ReadWrite -bor [System.IO.FileShare]::Delete
        )
        try {
            $sr = [System.IO.StreamReader]::new($fs, $utf8NoBom, $true)
            $all = $sr.ReadToEnd()
            $sr.Dispose()
        } finally {
            $fs.Dispose()
        }
        if ([string]::IsNullOrEmpty($all)) { return @() }
        $lines = $all -split "`r?`n" | Where-Object { $_.Trim().Length -gt 0 }
        if ($lines.Count -le $maxLines) { return $lines }
        return $lines[($lines.Count - $maxLines)..($lines.Count - 1)]
    } catch {
        return @()
    }
}

function Truncate-Text([string]$text, [int]$maxLen) {
    if (-not $text) { return '' }
    $clean = ($text -replace '[\r\n\t]+', ' ').Trim()
    if ($clean.Length -le $maxLen) { return $clean }
    return $clean.Substring(0, [Math]::Max(1, $maxLen - 1)) + '…'
}

function Format-Elapsed($startStr, $endStr) {
    try {
        $s = [DateTimeOffset]::Parse($startStr)
        $e = if ($endStr) { [DateTimeOffset]::Parse($endStr) } else { [DateTimeOffset]::Now }
        $span = $e - $s
        if ($span.TotalSeconds -lt 0) { return '0s' }
        if ($span.TotalMinutes -ge 1) {
            return ('{0}m{1:00}s' -f [int][Math]::Floor($span.TotalMinutes), $span.Seconds)
        }
        return ('{0}s' -f [int][Math]::Floor($span.TotalSeconds))
    } catch {
        return '-'
    }
}

[Console]::Write("$esc[2J$esc[H$esc[?25l")
try {
    while ($true) {
        $tick++
        $spin = $spinner[$tick % $spinner.Length]

        $runs = @()
        $files = Get-ChildItem -LiteralPath $runsDir -Filter '*.json' -File -ErrorAction SilentlyContinue |
            Sort-Object LastWriteTime -Descending |
            Select-Object -First 12

        foreach ($f in $files) {
            try {
                $raw = [System.IO.File]::ReadAllText($f.FullName, $utf8NoBom)
                $obj = $raw | ConvertFrom-Json
                if ($obj.status -eq 'running' -and $obj.runnerPid) {
                    $alive = Get-Process -Id ([int]$obj.runnerPid) -ErrorAction SilentlyContinue
                    if (-not $alive) {
                        $obj.status = 'stopped'
                        $obj.endTime = [DateTimeOffset]::Now.ToString('o')
                        [System.IO.File]::WriteAllText($f.FullName, ($obj | ConvertTo-Json -Depth 4), $utf8NoBom)
                    }
                }
                $runs += $obj
            } catch {}
        }

        $runningRuns = @($runs | Where-Object { $_.status -eq 'running' })
        $doneCount   = @($runs | Where-Object { $_.status -eq 'done' }).Count
        $failCount   = @($runs | Where-Object { $_.status -eq 'failed' -or $_.status -eq 'stopped' }).Count

        if ($runningRuns.Count -gt 0) {
            $Host.UI.RawUI.WindowTitle = "Codex CLI Live Monitor [$($runningRuns.Count) running]"
        } else {
            $Host.UI.RawUI.WindowTitle = "Codex CLI Live Monitor [Idle - $doneCount done]"
        }

        $width = 100
        try { $width = [Math]::Max(72, $Host.UI.RawUI.WindowSize.Width - 2) } catch {}

        $sb = New-Object System.Text.StringBuilder
        [void]$sb.Append("$esc[H")

        $summaryBadge = if ($runningRuns.Count -gt 0) {
            "${cYellow}${cBold}${spin} RUNNING: $($runningRuns.Count)${cReset}  ${cGreen}DONE: ${doneCount}${cReset}  ${cRed}FAIL: ${failCount}${cReset}"
        } else {
            "${cGreen}${cBold}● IDLE${cReset}  ${cGreen}DONE: ${doneCount}${cReset}  ${cRed}FAIL: ${failCount}${cReset}"
        }

        [void]$sb.AppendLine("${cCyan}${cBold}=== Codex CLI Live Monitor (GPT 工作状态面板) ===${cReset}  ${summaryBadge}${esc}[K")
        [void]$sb.AppendLine("${cDim}更新时间: $(Get-Date -Format 'HH:mm:ss')   说明: 仅展示实时状态，不消耗 Antigravity Token；关闭窗口不影响任务，下次调度自动重开${cReset}${esc}[K")
        [void]$sb.AppendLine(('-' * [Math]::Min($width, 110)) + "${esc}[K")

        if ($runs.Count -eq 0) {
            [void]$sb.AppendLine("${cDim}暂无 Codex CLI 任务记录，等待 Antigravity 派发...${cReset}${esc}[K")
        } else {
            $displayRuns = @($runningRuns) + @($runs | Where-Object { $_.status -ne 'running' } | Select-Object -First 6)
            foreach ($r in $displayRuns) {
                $badge = switch ($r.status) {
                    'running' { "${cYellow}${cBold}[${spin} RUN ]${cReset}" }
                    'done'    { "${cGreen}[✓ DONE]${cReset}" }
                    'failed'  { "${cRed}[✗ FAIL]${cReset}" }
                    default   { "${cDim}[■ STOP]${cReset}" }
                }
                $elapsed = (Format-Elapsed $r.startTime $r.endTime).PadLeft(6)
                $modeStr = ($r.mode).PadRight(15)
                $repoStr = (Truncate-Text $r.repo 18).PadRight(18)
                $titleMax = [Math]::Max(20, $width - 58)
                $titleStr = Truncate-Text $r.title $titleMax
                [void]$sb.AppendLine("${badge} ${cCyan}$($r.id)${cReset}  ${elapsed}  ${cDim}${modeStr}${cReset} ${cWhite}${repoStr}${cReset} ${titleStr}${esc}[K")
            }
        }

        [void]$sb.AppendLine(('-' * [Math]::Min($width, 110)) + "${esc}[K")

        $focusRuns = if ($runningRuns.Count -gt 0) {
            $runningRuns | Select-Object -First 2
        } else {
            $runs | Select-Object -First 1
        }

        $perWorkerLines = if ($focusRuns.Count -gt 1) { 9 } else { 18 }
        foreach ($fr in $focusRuns) {
            $stateTag = if ($fr.status -eq 'running') { "${cYellow} LIVE ${cReset}" } elseif ($fr.status -eq 'done') { "${cGreen} LAST DONE ${cReset}" } else { "${cRed} LAST FAIL ${cReset}" }
            [void]$sb.AppendLine("${cBold}▶ [$($fr.id)]${cReset} ${stateTag} ${cWhite}$($fr.repo)${cReset} ($($fr.mode)) — $(Truncate-Text $fr.title 60)${esc}[K")
            $lines = Read-TailLines $fr.logFile $perWorkerLines
            if ($lines.Count -eq 0) {
                [void]$sb.AppendLine("  ${cDim}(等待 Codex CLI 输出...)${cReset}${esc}[K")
            } else {
                foreach ($ln in $lines) {
                    $cleanLn = Truncate-Text $ln ($width - 2)
                    if ($cleanLn -match 'ERROR|FAIL|Exception') {
                        [void]$sb.AppendLine("  ${cRed}${cleanLn}${cReset}${esc}[K")
                    } elseif ($cleanLn -match '^(codex|exec|user|tokens used|workdir:|model:|sandbox:|session id:)') {
                        [void]$sb.AppendLine("  ${cCyan}${cleanLn}${cReset}${esc}[K")
                    } else {
                        [void]$sb.AppendLine("  ${cleanLn}${esc}[K")
                    }
                }
            }
        }

        [void]$sb.Append("${esc}[J")
        [Console]::Write($sb.ToString())
        Start-Sleep -Milliseconds 500
    }
} finally {
    [Console]::Write("$esc[?25h$cReset")
    if (Test-Path -LiteralPath $pidFile) {
        $cur = [System.IO.File]::ReadAllText($pidFile, $utf8NoBom).Trim()
        if ($cur -eq "$PID") {
            Remove-Item -LiteralPath $pidFile -Force -ErrorAction SilentlyContinue
        }
    }
}
