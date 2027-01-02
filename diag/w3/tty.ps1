# Case B9: does Node see the window of Git Bash as a terminal?
New-Item -ItemType Directory C:\w3\tty -Force | Out-Null
'console.log(JSON.stringify([!!process.stdin.isTTY, !!process.stdout.isTTY])); require("fs").writeFileSync(process.argv[2], JSON.stringify([!!process.stdin.isTTY, !!process.stdout.isTTY]));' | Set-Content C:\w3\tty\t.cjs
$got = @{}
foreach ($m in 'default', 'disable_pcon', 'enable_pcon') {
  if ($m -eq 'default') { Remove-Item Env:MSYS -ErrorAction Ignore } else { $env:MSYS = $m }
  $p = Start-Process 'C:\Program Files\Git\usr\bin\mintty.exe' -ArgumentList '-w', 'hide', '-e', '/usr/bin/bash', '-lc', "`"node C:/w3/tty/t.cjs C:/w3/tty/$m.txt`"" -PassThru
  foreach ($i in 1..20) { Start-Sleep 1; if (Test-Path "C:\w3\tty\$m.txt") { break } }
  $got[$m] = if (Test-Path "C:\w3\tty\$m.txt") { Get-Content "C:\w3\tty\$m.txt" } else { 'no file' }
  if (-not $p.HasExited) { Stop-Process -Id $p.Id }
}
Remove-Item Env:MSYS -ErrorAction Ignore
$conf = if (Test-Path 'C:\Program Files\Git\etc\git-bash.config') { (Get-Content 'C:\Program Files\Git\etc\git-bash.config') -join ' ' } else { 'not there' }
$g = Start-Process 'C:\Program Files\Git\git-bash.exe' -ArgumentList '-c', "`"node C:/w3/tty/t.cjs C:/w3/tty/launcher.txt`"" -PassThru
foreach ($i in 1..20) { Start-Sleep 1; if (Test-Path C:\w3\tty\launcher.txt) { break } }
"CASE B9 info started with git-bash.exe: $(if (Test-Path C:\w3\tty\launcher.txt) { Get-Content C:\w3\tty\launcher.txt } else { 'no file' }); git-bash.config: $conf"
$state = if ($got['default'] -eq 'no file') { 'unclear' } elseif ($got['default'] -eq '[false,false]') { 'true' } else { 'false' }
"CASE B9 $state node sees [stdin, stdout] as a terminal: default $($got['default']), MSYS=disable_pcon $($got['disable_pcon']), MSYS=enable_pcon $($got['enable_pcon'])"
