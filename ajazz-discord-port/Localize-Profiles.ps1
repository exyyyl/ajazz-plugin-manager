param(
    [Parameter(Mandatory = $true)][string]$PluginPath,
    [Parameter(Mandatory = $true)][string]$ProfileRoot,
    [Parameter(Mandatory = $true)][string]$BackupRoot
)
$ErrorActionPreference = 'Stop'
if (!(Test-Path -LiteralPath $ProfileRoot)) { return }
$english = Get-Content -LiteralPath "$PluginPath\en.json" -Raw -Encoding UTF8 | ConvertFrom-Json
$russian = Get-Content -LiteralPath "$PluginPath\ru.json" -Raw -Encoding UTF8 | ConvertFrom-Json
$manifest = Get-Content -LiteralPath "$PluginPath\manifest.json" -Raw -Encoding UTF8 | ConvertFrom-Json
$audioActionId = 'com.elgato.discord.setaudiodevice'
$audioAction = $manifest.Actions | Where-Object UUID -eq $audioActionId
$streamActionId = 'com.elgato.discord.streamtoggle'
$streamAction = $manifest.Actions | Where-Object UUID -eq $streamActionId
$removedActions = @('com.elgato.discord.serverstats', 'com.elgato.discord.pushtotalktoggle')
function Update-DiscordActions($value) {
    if ($value -is [Array]) { foreach ($item in $value) { Update-DiscordActions $item }; return }
    if ($value -isnot [PSCustomObject]) { return }
    $id = $value.UUID
    if ($id -and $id.StartsWith('com.elgato.discord.') -and $value.Name -eq $english.$id.Name -and $russian.$id.Name) {
        $value.Name = $russian.$id.Name
        $script:changed = $true
    }
    if ($id -eq $audioActionId -and $value.States -is [Array] -and $value.States.Count -eq 1 -and $audioAction.States.Count -eq 2) {
        $value.States = @($value.States[0], $audioAction.States[1])
        $script:changed = $true
    }
    if ($id -eq $streamActionId -and $value.States -is [Array] -and $value.States.Count -eq 2 -and $streamAction.States.Count -eq 2) {
        for ($state = 0; $state -lt 2; $state++) {
            $image = $value.States[$state].Image
            $defaultImage = $streamAction.States[$state].Image
            if ($image -match '^images[/\\]actions[/\\]stream_(0_off|0|1)(\.svg)?$' -and $image -ne $defaultImage) {
                $value.States[$state].Image = $defaultImage
                $script:changed = $true
            }
        }
    }
    foreach ($property in $value.PSObject.Properties) { Update-DiscordActions $property.Value }
}
$root = [IO.Path]::GetFullPath($ProfileRoot).TrimEnd('\') + '\'
foreach ($file in Get-ChildItem -LiteralPath $ProfileRoot -Filter manifest.json -Recurse -File) {
    $profile = Get-Content -LiteralPath $file.FullName -Raw -Encoding UTF8 | ConvertFrom-Json
    $script:changed = $false
    $removedKeys = $profile.Actions.PSObject.Properties | Where-Object { $_.Value.UUID -in $removedActions }
    foreach ($key in $removedKeys) {
        $profile.Actions.PSObject.Properties.Remove($key.Name)
        $script:changed = $true
    }
    Update-DiscordActions $profile
    if (!$script:changed) { continue }
    $relative = $file.FullName.Substring($root.Length)
    $backupFile = Join-Path $BackupRoot $relative
    New-Item -ItemType Directory -Path (Split-Path $backupFile) -Force | Out-Null
    Copy-Item -LiteralPath $file.FullName -Destination $backupFile
    $profile | ConvertTo-Json -Depth 100 | Set-Content -LiteralPath $file.FullName -Encoding UTF8
    Write-Output "Updated Discord actions: $relative"
}
