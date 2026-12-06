# 毎日 5:10 (この PC の時刻 = JST) に run-daily.cmd を起動するタスクを登録する。サイトの 1 日は日本時間 5:00 で区切られるので、その後に起動する。もう一度実行すると上書きする。
#   登録:  powershell -NoProfile -ExecutionPolicy Bypass -File scripts\register-task.ps1
#   削除:  powershell -NoProfile -ExecutionPolicy Bypass -File scripts\register-task.ps1 -Remove
param([switch]$Remove, [string]$At = '05:10')

$ErrorActionPreference = 'Stop'
$name = 'javholic-daily'

if ($Remove) {
	Unregister-ScheduledTask -TaskName $name -Confirm:$false
	Write-Host "タスク $name を削除しました"
	exit 0
}

if ((Get-TimeZone).Id -ne 'Tokyo Standard Time') {
	Write-Warning "この PC の時刻帯は $((Get-TimeZone).Id) です。$At はこの時刻帯で動きます"
}

$cmd = Join-Path $PSScriptRoot 'run-daily.cmd'
$action = New-ScheduledTaskAction -Execute 'cmd.exe' -Argument "/c `"$cmd`"" -WorkingDirectory (Split-Path $PSScriptRoot -Parent)
$trigger = New-ScheduledTaskTrigger -Daily -At $At
# スリープ中なら起こして実行し、起動の時刻に PC が止まっていたら次に起動したときに実行する。前の実行が続いていれば新しいものは起こさない。
# 1 回の実行は 20 時間で打ち切る (次の日の実行と重ならないため)
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -MultipleInstances IgnoreNew `
	-ExecutionTimeLimit (New-TimeSpan -Hours 20) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -WakeToRun
$principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType Interactive -RunLevel Limited

Register-ScheduledTask -TaskName $name -Action $action -Trigger $trigger -Settings $settings -Principal $principal -Force | Out-Null
$info = Get-ScheduledTaskInfo -TaskName $name
Write-Host "タスク $name を登録しました。次の実行: $($info.NextRunTime)"
