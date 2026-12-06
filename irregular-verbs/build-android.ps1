param(
    [string] $Sdk = (Join-Path $PSScriptRoot '../.android-sdk'),
    [string] $Python = 'python'
)
$ErrorActionPreference = 'Stop'
$Sdk = (Resolve-Path -LiteralPath $Sdk).Path
$tools = Join-Path $Sdk 'android-15'
$jar = Join-Path $Sdk 'android-35/android.jar'
$zxing = Join-Path $PSScriptRoot 'vendor/zxing-core-3.5.4.jar'
if ((Get-FileHash -LiteralPath $zxing -Algorithm SHA256).Hash -ne '71DE5D89341B5FCF5DD89DA7F44E84D825D0E084CDF3EC77C9ABE26B0F0CEB13') {
    throw 'Unexpected ZXing library checksum'
}
$jdk = (Get-ChildItem -LiteralPath (Join-Path $Sdk 'jdk') -Directory | Select-Object -First 1).FullName
$env:JAVA_HOME = $jdk
$env:Path = "$(Join-Path $jdk 'bin');$env:Path"
$work = Join-Path $PSScriptRoot '.build/android'
$dist = Join-Path $PSScriptRoot '../dist'
New-Item -ItemType Directory -Force $work, $dist, "$work/classes", "$work/res/drawable" | Out-Null

function Invoke-Tool($Executable, [string[]] $Arguments) {
    & $Executable @Arguments
    if ($LASTEXITCODE -ne 0) { throw "$Executable exited with code $LASTEXITCODE" }
}

Invoke-Tool $Python @("$PSScriptRoot/build_assets.py", "$work/assets")
Get-ChildItem -LiteralPath "$work/assets/lexicon" -File | ForEach-Object {
    Move-Item -LiteralPath $_.FullName -Destination "$work/assets/lexicon-$($_.Name)" -Force
}
Copy-Item -LiteralPath "$PSScriptRoot/../android/res/drawable/listpad_icon.xml" -Destination "$work/res/drawable/listpad_icon.xml" -Force
Copy-Item -LiteralPath "$PSScriptRoot/android/AndroidManifest.xml" -Destination "$work/AndroidManifest.xml" -Force
Copy-Item -LiteralPath $jar -Destination "$work/android.jar" -Force
Push-Location -LiteralPath $work
try {
    Invoke-Tool "$tools/aapt2.exe" @('compile', '--dir', 'res', '-o', 'resources.zip')
    Invoke-Tool "$tools/aapt2.exe" @('link', '-I', 'android.jar', '--manifest', 'AndroidManifest.xml',
        '-A', 'assets', '-o', 'empty.apk', 'resources.zip')
} finally {
    Pop-Location
}

Invoke-Tool "$jdk/bin/javac.exe" @('-encoding', 'UTF-8', '--release', '8', '-classpath', "$jar;$zxing",
    '-d', "$work/classes", "$PSScriptRoot/android/MainActivity.java", "$PSScriptRoot/android/HubActivity.java",
    "$PSScriptRoot/android/QrScanActivity.java", "$PSScriptRoot/android/KindleUsb.java", "$PSScriptRoot/android/ProgressTransfer.java",
    "$PSScriptRoot/../android/MainActivity.java", "$PSScriptRoot/../android/PdfPairing.java")
Invoke-Tool "$jdk/bin/jar.exe" @('--create', '--file', "$work/classes.jar", '-C', "$work/classes", '.')
Invoke-Tool "$tools/d8.bat" @('--min-api', '24', '--lib', $jar, '--output', $work, "$work/classes.jar", $zxing)
Copy-Item -LiteralPath "$work/empty.apk" -Destination "$work/unsigned.apk" -Force
Invoke-Tool "$jdk/bin/jar.exe" @('--update', '--file', "$work/unsigned.apk", '-C', $work, 'classes.dex')
Invoke-Tool "$tools/zipalign.exe" @('-f', '4', "$work/unsigned.apk", "$work/aligned.apk")
if (!$env:MOONPAGE_SIGNING_KEY) {
    Copy-Item -LiteralPath "$work/aligned.apk" -Destination (Join-Path $dist 'Moonpage-Android-2.0.0-unsigned.apk') -Force
    return
}
if (!$env:MOONPAGE_SIGNING_PASSWORD -or !$env:MOONPAGE_SIGNING_ALIAS) { throw 'Set the signing alias and password.' }
$apk = Join-Path $dist 'Moonpage-Android-2.0.0.apk'
Invoke-Tool "$tools/apksigner.bat" @('sign', '--ks', $env:MOONPAGE_SIGNING_KEY, '--ks-pass', 'env:MOONPAGE_SIGNING_PASSWORD',
    '--key-pass', 'env:MOONPAGE_SIGNING_PASSWORD', '--ks-key-alias', $env:MOONPAGE_SIGNING_ALIAS,
    '--v4-signing-enabled', 'false', '--out', $apk, "$work/aligned.apk")
Invoke-Tool "$tools/apksigner.bat" @('verify', '--verbose', $apk)
