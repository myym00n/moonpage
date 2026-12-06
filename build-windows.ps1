param([string] $Python = (Join-Path $PSScriptRoot '.venv/Scripts/python.exe'))
$ErrorActionPreference = 'Stop'
Push-Location -LiteralPath $PSScriptRoot
try {
    & $Python 'irregular-verbs/build_assets.py' '.build/desktop-learn'
    if ($LASTEXITCODE -ne 0) { throw "Failed to build learning assets" }
    & $Python -m PyInstaller --noconfirm --clean --onefile --windowed --name Moonpage-2.0.0 --icon "${PSScriptRoot}/assets/moonpage.ico" --hidden-import pystray._win32 --add-data "${PSScriptRoot}/assets/moonpage.ico:assets" --add-data "${PSScriptRoot}/assets/kindle-usb.ps1:assets" --add-data "${PSScriptRoot}/web:web" --add-data "${PSScriptRoot}/.build/desktop-learn:learning_web" --workpath '.build/windows' --specpath '.build' --distpath 'dist' 'app.py'
    if ($LASTEXITCODE -ne 0) { throw "PyInstaller exited with code $LASTEXITCODE" }
} finally {
    Pop-Location
}
