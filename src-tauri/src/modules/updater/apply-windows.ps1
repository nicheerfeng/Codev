param(
  [Parameter(Mandatory=$true)][int]$CurrentPid,
  [Parameter(Mandatory=$true)][string]$Mode,
  [Parameter(Mandatory=$true)][string]$TargetExe,
  [Parameter(Mandatory=$true)][string]$StagedFile,
  [Parameter(Mandatory=$true)][string]$TargetVersion
)

$ErrorActionPreference = 'Stop'
$resultPath = Join-Path $PSScriptRoot 'install-error.txt'

function Invoke-WithRetry([scriptblock]$Action) {
  for ($i = 1; $i -le 20; $i++) {
    try { & $Action; return } catch {
      if ($i -eq 20) { throw }
      Start-Sleep -Milliseconds 250
    }
  }
}

function Install-Portable {
  $backup = "$TargetExe.old"
  $temp = "$TargetExe.new"
  Copy-Item -LiteralPath $StagedFile -Destination $temp -Force
  try {
    Invoke-WithRetry { Move-Item -LiteralPath $TargetExe -Destination $backup -Force }
    try {
      Invoke-WithRetry { Move-Item -LiteralPath $temp -Destination $TargetExe -Force }
    } catch {
      Move-Item -LiteralPath $backup -Destination $TargetExe -Force
      throw
    }
  } finally {
    Remove-Item -LiteralPath $temp -Force -ErrorAction SilentlyContinue
  }
}

function Install-Nsis {
  # NSIS requires /D to be the last argument, without quotes even for spaces.
  $dir = Split-Path -Parent $TargetExe
  $setup = Start-Process -FilePath $StagedFile -ArgumentList "/UPDATE /P /D=$dir" -PassThru
  if (-not $setup.WaitForExit(300000)) {
    throw '安装程序仍未结束。请查看安装窗口，结束前不要重复安装。'
  }
  if ($setup.ExitCode -ne 0) {
    throw "安装已取消或失败（退出码 $($setup.ExitCode)）。"
  }
  $actual = [Diagnostics.FileVersionInfo]::GetVersionInfo($TargetExe).FileVersion
  if ($actual -ne $TargetVersion -and $actual -ne "$TargetVersion.0") {
    throw "安装后版本不符：预期 $TargetVersion，实际 $actual。未自动重启。"
  }
}

$accepted = $false
try {
  # The parent stays open until we hold its process handle and acknowledge readiness.
  $app = [Diagnostics.Process]::GetProcessById($CurrentPid)
  $null = $app.Handle
  if ($app.Path -ne $TargetExe -or -not [IO.File]::Exists($StagedFile)) {
    throw '更新目标或安装包已变化，请重新检查。'
  }
  [Console]::Out.WriteLine('READY')
  if ([Console]::In.ReadLine() -ne 'APPLY') { exit 1 }
  $accepted = $true
  if (-not $app.WaitForExit(30000) -and $Mode -ne 'nsis') {
    throw 'Codev 未能退出，未替换程序文件。请稍后重试。'
  }
  if ($Mode -eq 'nsis') { Install-Nsis } else { Install-Portable }
  Start-Process -FilePath $TargetExe | Out-Null
  Remove-Item -LiteralPath $resultPath, $StagedFile -Force -ErrorAction SilentlyContinue
} catch {
  $reason = $_.Exception.Message
  [IO.File]::WriteAllText($resultPath, $reason)
  if (-not $accepted) { exit 1 } # Parent is still running and reports the failure.
  Add-Type -AssemblyName System.Windows.Forms
  [void][Windows.Forms.MessageBox]::Show($reason, 'Codev 更新未完成')
  exit 1
} finally {
  Remove-Item -LiteralPath $PSCommandPath -Force -ErrorAction SilentlyContinue
}
