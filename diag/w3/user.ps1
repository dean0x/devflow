# Makes a user with no administrator right and starts user-cases.mjs as this user with a scheduled task.
param([string]$Product, [string]$Scripts)
New-Item -ItemType Directory C:\w3 -Force | Out-Null
node "$Scripts\user-cases.mjs" control
$bytes = [byte[]]::new(18); [Security.Cryptography.RandomNumberGenerator]::Fill($bytes)
$word = 'Aa1!' + [Convert]::ToBase64String($bytes)
$safe = ConvertTo-SecureString $word -AsPlainText -Force
New-LocalUser -Name dftest -Password $safe -ErrorAction Stop | Out-Null
Add-LocalGroupMember -SID 'S-1-5-32-545' -Member dftest -ErrorAction SilentlyContinue
# A task of this kind needs the right to log on as a batch job.
secedit /export /cfg C:\w3\sec.inf /areas USER_RIGHTS > $null
$sid = (Get-LocalUser dftest).SID.Value
$text = Get-Content C:\w3\sec.inf
if ($text -match '^SeBatchLogonRight') { $text = $text -replace '^(SeBatchLogonRight.*)$', "`$1,*$sid" } else { $text = $text -replace '^\[Privilege Rights\]$', "[Privilege Rights]`r`nSeBatchLogonRight = *$sid" }
Set-Content C:\w3\sec.inf $text -Encoding Unicode
secedit /configure /db C:\w3\sec.sdb /cfg C:\w3\sec.inf /areas USER_RIGHTS > $null
New-Item -ItemType Directory C:\w3\nu -Force | Out-Null
icacls C:\w3\nu /grant '*S-1-1-0:(OI)(CI)F' > $null
icacls $Product /grant '*S-1-5-32-545:(OI)(CI)RX' /T /Q > $null
icacls $Scripts /grant '*S-1-5-32-545:(OI)(CI)RX' /T /Q > $null
$node = (Get-Command node).Source
@"
set W3_CLI=$Product\dist\cli.js
set PATH=$(Split-Path $node);C:\Program Files\Git\cmd;C:\Windows\System32;C:\Windows
cd /d C:\w3\nu
"$node" "$Scripts\user-cases.mjs" normal-user > C:\w3\nu\out.txt 2>&1
echo end >> C:\w3\nu\out.txt
"@ | Set-Content C:\w3\nu\go.cmd -Encoding ascii
$action = New-ScheduledTaskAction -Execute 'C:\Windows\System32\cmd.exe' -Argument '/c C:\w3\nu\go.cmd'
Register-ScheduledTask -TaskName w3 -Action $action -User "$env:COMPUTERNAME\dftest" -Password $word -ErrorAction Stop | Out-Null
Start-ScheduledTask -TaskName w3
foreach ($i in 1..60) { Start-Sleep 5; if ((Test-Path C:\w3\nu\out.txt) -and (Select-String -Quiet -Path C:\w3\nu\out.txt -Pattern '^end')) { break } }
if (Test-Path C:\w3\nu\out.txt) { Get-Content C:\w3\nu\out.txt -Encoding utf8 } else { "CASE B-P1-normal-user unclear the task wrote nothing, last result $((Get-ScheduledTaskInfo w3).LastTaskResult)" }
