param([string] $Python = (Join-Path $PSScriptRoot '.venv/Scripts/python.exe'))
$ErrorActionPreference = 'Stop'
Push-Location -LiteralPath $PSScriptRoot
try {
    & $Python 'irregular-verbs/build_assets.py' '.build/release-learning'
    if ($LASTEXITCODE -ne 0) { throw "Failed to build learning assets" }
    $webFiles = @('study.html', 'study.js', 'kindle.html', 'kindle.js', 'kindle.css', 'icon.svg', 'theme.js')
    $webArgs = foreach ($file in $webFiles) { '--add-data'; "${PSScriptRoot}/web/${file}:web" }
    & $Python -m PyInstaller --noconfirm --clean --onefile --windowed --name Moonpage-2.6.0 --icon "${PSScriptRoot}/assets/moonpage.ico" --hidden-import pystray._win32 --add-data "${PSScriptRoot}/assets/moonpage.ico:assets" --add-data "${PSScriptRoot}/assets/kindle-usb.ps1:assets" @webArgs --add-data "${PSScriptRoot}/.build/release-learning:learning_web" --workpath '.build/windows' --specpath '.build' --distpath 'dist' 'app.py'
    if ($LASTEXITCODE -ne 0) { throw "PyInstaller exited with code $LASTEXITCODE" }
} finally {
    Pop-Location
}
