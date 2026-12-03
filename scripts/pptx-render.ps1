param(
    [Parameter(Mandatory)][string]$Path,
    [Parameter(Mandatory)][string]$Out,
    [int]$Width = 0,
    [int]$Height = 0
)

$ErrorActionPreference = 'Stop'
$source = (Resolve-Path -LiteralPath $Path).Path
$output = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Out)
[void][IO.Directory]::CreateDirectory($output)

$before = @(Get-Process POWERPNT -ErrorAction SilentlyContinue)
$app = $null
$presentations = $null
$deck = $null

function Release-Com($Object) {
    if ($null -ne $Object) {
        [void][Runtime.InteropServices.Marshal]::ReleaseComObject($Object)
    }
}

try {
    $app = New-Object -ComObject PowerPoint.Application
    $presentations = $app.Presentations
    # Open a separate read-only copy, so an already open original can stay open.
    $deck = $presentations.Open($source, -1, -1, 0)
    $setup = $deck.PageSetup
    try {
        if (!$Width) { $Width = [Math]::Round($setup.SlideWidth * 96 / 72) }
        if (!$Height) { $Height = [Math]::Round($setup.SlideHeight * 96 / 72) }
    } finally { Release-Com $setup }
    $slides = $deck.Slides
    try {
        for ($i = 1; $i -le $slides.Count; $i++) {
            $slide = $slides.Item($i)
            try { $slide.Export([IO.Path]::Combine($output, "slide-$i.png"), 'PNG', $Width, $Height) }
            finally { Release-Com $slide }
        }
    } finally { Release-Com $slides }
} finally {
    try {
        if ($null -ne $deck) { $deck.Close() }
    } finally {
        Release-Com $deck
        try {
            if ($null -ne $app -and !$before.Count -and $null -ne $presentations -and !$presentations.Count) {
                $app.Quit()
            }
        } finally {
            Release-Com $presentations
            Release-Com $app
        }
    }
    if (!$before.Count) {
        foreach ($process in @(Get-Process POWERPNT -ErrorAction SilentlyContinue)) {
            [void]$process.WaitForExit(10000)
        }
    }
}
