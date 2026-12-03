param([string]$Path, [string]$Out)

$ErrorActionPreference = 'Stop'
$before = @(Get-Process POWERPNT -ErrorAction SilentlyContinue)
$app = New-Object -ComObject PowerPoint.Application
$presentations = $app.Presentations
$sentinel = $null
try {
    # A background-only unsaved presentation owned by this test.
    $sentinel = $presentations.Add(0)
    $name = $sentinel.Name
    $count = $presentations.Count
    $processes = @(Get-Process POWERPNT | Select-Object -ExpandProperty Id | Sort-Object)
    & "$PSScriptRoot/../scripts/pptx-render.ps1" -Path $Path -Out $Out
    $after = @(Get-Process POWERPNT | Select-Object -ExpandProperty Id | Sort-Object)
    if ((Compare-Object $processes $after) -or $presentations.Count -ne $count -or $sentinel.Name -ne $name) {
        throw 'The existing PowerPoint process or its open presentations changed.'
    }
    Write-Output "existing PID $($processes -join ',') and $count open presentation(s) preserved"
} finally {
    if ($null -ne $sentinel) {
        $sentinel.Saved = -1
        $sentinel.Close()
        [void][Runtime.InteropServices.Marshal]::ReleaseComObject($sentinel)
    }
    if (!$before.Count -and !$presentations.Count) { $app.Quit() }
    [void][Runtime.InteropServices.Marshal]::ReleaseComObject($presentations)
    [void][Runtime.InteropServices.Marshal]::ReleaseComObject($app)
}
