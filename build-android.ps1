param(
    [string] $Sdk = (Join-Path $PSScriptRoot '.android-sdk'),
    [string] $Python = 'python'
)
& (Join-Path $PSScriptRoot 'irregular-verbs/build-android.ps1') -Sdk $Sdk -Python $Python
