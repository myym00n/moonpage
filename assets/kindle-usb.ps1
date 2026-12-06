param(
    [Parameter(Mandatory)] [string] $Destination,
    [string] $Previous = 'none',
    [ValidateSet('vocabulary', 'notebook')] [string] $Kind = 'vocabulary'
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)

function Find-Child($Folder, [string] $Name) {
    if ($null -eq $Folder) { return $null }
    try {
        $direct = $Folder.ParseName($Name)
        if ($null -ne $direct) { return $direct }
        foreach ($item in $Folder.Items()) {
            if ($item.Name -ieq $Name -or $item.ExtendedProperty('System.FileName') -ieq $Name) {
                return $item
            }
        }
    } catch {}
    return $null
}

function Find-Vocabulary($Folder) {
    $system = Find-Child $Folder 'system'
    if ($null -eq $system) { return $null }
    $vocabulary = Find-Child ($system.GetFolder) 'vocabulary'
    if ($null -ne $vocabulary) { return $vocabulary.GetFolder }
    return $null
}

function Find-StorageVocabulary($Folder) {
    $vocabulary = Find-Vocabulary $Folder
    if ($null -ne $vocabulary) { return $vocabulary }
    $documents = Find-Child $Folder 'documents'
    if ($null -ne $documents) { return Find-Vocabulary ($documents.GetFolder) }
    return $null
}

function Find-Clippings($Folder) {
    $documents = Find-Child $Folder 'documents'
    if ($null -ne $documents) {
        $file = Find-Child ($documents.GetFolder) 'My Clippings.txt'
        if ($null -ne $file) { return $file }
    }
    return (Find-Child $Folder 'My Clippings.txt')
}

function Copy-ToComputer($Item, [string] $FileName) {
    $size = [long] $Item.ExtendedProperty('System.Size')
    if ($size -gt 32MB) { throw 'Database too large' }
    $localFolder.CopyHere($Item, 4 + 16 + 1024 + 8192)
    $path = Join-Path $Destination $FileName
    for ($i = 0; $i -lt 28; $i++) {
        try {
            $stream = [IO.File]::Open($path, 'Open', 'Read', 'None')
            try {
                if ($stream.Length -gt 32MB) { throw 'Database too large' }
                if ($stream.Length -gt 0 -and ($size -le 0 -or $stream.Length -eq $size)) { return }
            } finally { $stream.Dispose() }
        } catch [IO.IOException] {}
        Start-Sleep -Milliseconds 225
    }
    throw 'The Windows Shell did not complete copying the file'
}

$shell = New-Object -ComObject Shell.Application
$localFolder = $shell.NameSpace($Destination)
$computer = $shell.NameSpace(17)
$status = 'absent'
foreach ($device in $computer.Items()) {
    if ($device.Name -notmatch 'Kindle' -and $device.Path -notmatch 'VID_1949') { continue }
    $status = 'missing'
    try {
        $root = $device.GetFolder
        if ($Kind -eq 'notebook') {
            $clippings = Find-Clippings $root
            if ($null -eq $clippings) {
                foreach ($storage in $root.Items()) {
                    if (!$storage.IsFolder) { continue }
                    $clippings = Find-Clippings ($storage.GetFolder)
                    if ($null -ne $clippings) { break }
                }
            }
            if ($null -eq $clippings) { continue }
            Copy-ToComputer $clippings 'My Clippings.txt'
            @{status='copied'} | ConvertTo-Json -Compress
            exit 0
        }
        $vocabulary = Find-StorageVocabulary $root
        if ($null -eq $vocabulary) {
            foreach ($storage in $root.Items()) {
                if (!$storage.IsFolder) { continue }
                $vocabulary = Find-StorageVocabulary ($storage.GetFolder)
                if ($null -ne $vocabulary) { break }
            }
        }
        if ($null -eq $vocabulary) { continue }
        $database = Find-Child $vocabulary 'vocab.db'
        if ($null -eq $database) { continue }
        $wal = Find-Child $vocabulary 'vocab.db-wal'
        $identity = "$($device.Path)|$($database.ExtendedProperty('System.Size'))|$($database.ModifyDate)"
        if ($null -ne $wal) { $identity += "|$($wal.ExtendedProperty('System.Size'))|$($wal.ModifyDate)" }
        $digest = [Security.Cryptography.SHA256]::Create()
        try {
            $fingerprint = [BitConverter]::ToString($digest.ComputeHash([Text.Encoding]::UTF8.GetBytes($identity))).Replace('-', '')
        } finally { $digest.Dispose() }
        if ($fingerprint -eq $Previous) {
            @{status='unchanged'; fingerprint=$fingerprint} | ConvertTo-Json -Compress
            exit 0
        }
        Copy-ToComputer $database 'vocab.db'
        if ($null -ne $wal -and [long] $wal.ExtendedProperty('System.Size') -gt 0) {
            Copy-ToComputer $wal 'vocab.db-wal'
        }
        @{status='copied'; fingerprint=$fingerprint} | ConvertTo-Json -Compress
        exit 0
    } catch { $status = 'unavailable' }
}
@{status=$status} | ConvertTo-Json -Compress
