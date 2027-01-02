# Cases B-P5: what Git Bash, WSL and the hooks do on one machine. Only WSL 1, because the machine has no nested virtual machine.
param([string]$Product, [string]$Scripts)
$env:WSL_UTF8 = '1'
"CASE B-P5 info before: $((wsl --status 2>&1 | Out-String) -replace '\s+', ' ')"
wsl --set-default-version 1 2>&1 | Out-Null
$t = (wsl --install -d Ubuntu-24.04 --no-launch 2>&1 | Out-String) -replace '\s+', ' '
"CASE B-P5 info install exit ${LASTEXITCODE}: $($t.Substring(0, [Math]::Min(300, $t.Length)))"
$u = (wsl -d Ubuntu-24.04 -u root -- uname -a 2>&1 | Out-String).Trim()
"CASE B-P5 info uname exit ${LASTEXITCODE}: $u"
node "$Scripts\wsl.mjs"
