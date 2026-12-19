# Called by the per-user installer only if a process with this basename exists.
param(
    [Parameter(Mandatory=$true)][string]$TargetExe,
    [switch]$Confirmed
)

$ErrorActionPreference = 'Stop'
$name = [IO.Path]::GetFileNameWithoutExtension($TargetExe)
$session = [Diagnostics.Process]::GetCurrentProcess().SessionId
foreach ($app in [Diagnostics.Process]::GetProcessesByName($name)) {
    try {
        if ($app.SessionId -ne $session -or $app.Path -ne $TargetExe) { continue }
        # Keep the original process handle across the prompt and wait, never kill by name.
        $null = $app.Handle
        if ($app.HasExited) { continue }
        if (-not $Confirmed) {
            Add-Type -AssemblyName System.Windows.Forms
            $message = "Close Codev to continue? If it does not exit, it will be forced to close. Unsaved changes may be lost and running tasks will stop.`n`n$TargetExe"
            $answer = [Windows.Forms.MessageBox]::Show($message, 'Codev Setup', 'OKCancel', 'Warning', 'Button2')
            if ($answer -ne 'OK') { exit 2 }
        }
        if ($app.HasExited) { continue }
        $null = $app.CloseMainWindow()
        if (-not $app.WaitForExit(5000)) {
            $app.Kill()
            if (-not $app.WaitForExit(5000)) { exit 1 }
        }
    } catch {
        if (-not $app.HasExited) { throw }
    } finally {
        $app.Dispose()
    }
}
exit 0
