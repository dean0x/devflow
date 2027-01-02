param([string]$Save = '')
# Prints where PowerShell and .NET put their temporary files.
$lines = @("ENV TMPDIR=[$env:TMPDIR] TEMP=[$env:TEMP] MSYSTEM=[$env:MSYSTEM]")
$file = New-TemporaryFile
$lines += "ROW | New-TemporaryFile | $([IO.Path]::GetTempPath()) | $(if (Test-Path $file) { 'yes' } else { 'NO' }) | $($file.FullName) | "
if ($Save) { $lines | Out-File -Append -Encoding utf8 -FilePath $Save } else { $lines }
