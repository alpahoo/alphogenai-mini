# A lancer une seule fois. Cree la cle qui relie ce PC a AlphoGen, la copie sans l'afficher, et pose l'icone sur le Bureau.
$ErrorActionPreference = "Stop"
$maison = Join-Path $env:USERPROFILE ".alphogen-voix"
$reglages = Join-Path $maison "reglages.json"
$python = if ($env:QWEN_TTS_DIR) { Join-Path $env:QWEN_TTS_DIR "venv\Scripts\python.exe" } else { Join-Path $env:USERPROFILE "qwen-tts\venv\Scripts\python.exe" }
if (-not (Test-Path $python)) { throw "Le moteur Qwen3-TTS n'est pas installe sur ce PC." }

New-Item -ItemType Directory -Force $maison | Out-Null
if (-not (Test-Path $reglages)) {
    $octets = New-Object byte[] 32
    $hasard = [Security.Cryptography.RandomNumberGenerator]::Create(); $hasard.GetBytes($octets); $hasard.Dispose()
    $cle = -join ($octets | ForEach-Object { $_.ToString("x2") })
    $texte = @{ adresse = "https://www.alphogen.com"; cle = $cle } | ConvertTo-Json
    [IO.File]::WriteAllText($reglages, $texte)
    icacls $reglages /inheritance:r /grant:r "$($env:USERNAME):F" | Out-Null
}
Set-Clipboard -Value (Get-Content $reglages -Raw | ConvertFrom-Json).cle

$raccourci = (New-Object -ComObject WScript.Shell).CreateShortcut((Join-Path ([Environment]::GetFolderPath("Desktop")) "Moteur de voix.lnk"))
$raccourci.TargetPath = $python
$raccourci.Arguments = "-u `"$(Join-Path $PSScriptRoot 'relais.py')`""
$raccourci.WorkingDirectory = $PSScriptRoot
$raccourci.Description = "Fabrique les voix corrigees demandees dans AlphoGen"
$raccourci.Save()

Write-Host "C'est pret. La cle est copiee, sans etre affichee."
Write-Host "Dans Vercel, creez la variable VOICE_STUDIO_WORKER_SECRET (Production) et collez-la avec Ctrl+V, puis redeployez."
