# Puts Claude Code 2.1.358 into C:\dfcc. Nothing signs in.
npm install --prefix C:\dfcc '@anthropic-ai/claude-code@2.1.358' > $null
Copy-Item (Get-ChildItem C:\dfcc\node_modules\@anthropic-ai -Recurse -Filter 'claude*.exe' | Sort-Object Length -Descending | Select-Object -First 1) C:\dfcc\claude.exe
if (-not (Test-Path C:\dfcc\claude.exe)) { exit 1 }
