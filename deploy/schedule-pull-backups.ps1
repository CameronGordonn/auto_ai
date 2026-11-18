# Windows: schedule deploy/pull-backups.sh (inside WSL) daily and at logon.
# StartWhenAvailable makes a missed run (laptop asleep or off) happen as soon as Windows is back.
# Run from WSL:  powershell.exe -NoProfile -ExecutionPolicy Bypass -File "$(wslpath -w deploy/schedule-pull-backups.ps1)" -Distro Ubuntu -User cameron -Script /home/cameron/repos/auto_ai/deploy/pull-backups.sh -Remote hamlet@SERVER_IP
param(
  [Parameter(Mandatory)] [string]$Distro,
  [Parameter(Mandatory)] [string]$User,
  [Parameter(Mandatory)] [string]$Script,
  [Parameter(Mandatory)] [string]$Remote,
  [string]$TaskName = 'Murmel backup pull',
  [string]$DailyAt = '12:30'
)
$wsl = "wsl.exe -d $Distro -u $User -- bash $Script $Remote"
# A hidden PowerShell window launches WSL, so nothing pops up on screen.
$action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-NoProfile -NonInteractive -WindowStyle Hidden -Command `"$wsl`""
$triggers = @(
  (New-ScheduledTaskTrigger -Daily -At $DailyAt),
  (New-ScheduledTaskTrigger -AtLogOn -User "$env:USERDOMAIN\$env:USERNAME")
)
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -RunOnlyIfNetworkAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Minutes 10) -MultipleInstances IgnoreNew
Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $triggers -Settings $settings -Description 'Copies Murmel''s nightly server backups to this computer (deploy/pull-backups.sh).' -Force | Out-Null
Get-ScheduledTask -TaskName $TaskName | Select-Object TaskName, State
