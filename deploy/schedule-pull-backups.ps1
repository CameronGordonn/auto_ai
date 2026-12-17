# Windows: schedule deploy/pull-backups.sh (inside WSL) every 6 hours, at logon and on unlock.
# StartWhenAvailable makes a missed run (laptop asleep or off) happen as soon as Windows is back.
# Run from WSL:  powershell.exe -NoProfile -ExecutionPolicy Bypass -File "$(wslpath -w deploy/schedule-pull-backups.ps1)" -Distro Ubuntu -User <your-linux-user> -Script /home/<your-linux-user>/<path-to>/auto_ai/deploy/pull-backups.sh -Remote hamlet@SERVER_IP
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
# Daily, repeating every 6 hours, so a day spent asleep or hibernating still gets a pull once the computer is on.
$daily = New-ScheduledTaskTrigger -Daily -At $DailyAt
$daily.Repetition = (New-ScheduledTaskTrigger -Once -At $DailyAt -RepetitionInterval (New-TimeSpan -Hours 6) -RepetitionDuration (New-TimeSpan -Hours 24)).Repetition
# Waking from sleep or hibernation isn't a logon, but it does unlock the screen (StateChange 8 = SessionUnlock).
$unlockClass = Get-CimClass -Namespace ROOT\Microsoft\Windows\TaskScheduler -ClassName MSFT_TaskSessionStateChangeTrigger
$unlock = New-CimInstance -CimClass $unlockClass -ClientOnly -Property @{ StateChange = [uint32]8; UserId = "$env:USERDOMAIN\$env:USERNAME" }
$triggers = @(
  $daily,
  (New-ScheduledTaskTrigger -AtLogOn -User "$env:USERDOMAIN\$env:USERNAME"),
  $unlock
)
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -RunOnlyIfNetworkAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Minutes 10) -MultipleInstances IgnoreNew
Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $triggers -Settings $settings -Description 'Copies Murmel''s nightly server backups to this computer (deploy/pull-backups.sh).' -Force | Out-Null
Get-ScheduledTask -TaskName $TaskName | Select-Object TaskName, State
