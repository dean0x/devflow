param([string]$File, [string]$Share, [int]$Ms)
$f = [IO.File]::Open($File, 'Open', 'Read', $Share)
[Console]::Out.WriteLine('held')
Start-Sleep -Milliseconds $Ms
$f.Close()
