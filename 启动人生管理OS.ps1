param([switch]$NoBrowser)

$ErrorActionPreference = 'Stop'
$appUrl = 'http://127.0.0.1:4173/'

function Test-LifeOSService {
    try {
        $state = Invoke-RestMethod -Uri ($appUrl + 'api/state') -TimeoutSec 1
        $fields = $state.data.PSObject.Properties.Name
        return $state.timeZone -eq 'Asia/Shanghai' -and $null -ne $state.revision -and
            $fields -contains 'areas' -and $fields -contains 'tasks' -and $fields -contains 'inbox'
    } catch {
        return $false
    }
}

try {
    # 同一个 Windows 会话内的快捷方式共用一把锁，避免重复占用端口。
    $launchMutex = New-Object -TypeName System.Threading.Mutex -ArgumentList $false, 'Local\LifeOS-4173-Launcher'
    $locked = $false
    try {
        try {
            $locked = $launchMutex.WaitOne([TimeSpan]::FromSeconds(28))
        } catch [System.Threading.AbandonedMutexException] {
            $locked = $true
        }
        if (-not $locked) { throw '另一个启动窗口正在等待服务。请稍后重试。' }

        if (-not (Test-LifeOSService)) {
            $node = Get-Command node.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
            if ($node) {
                $nodePath = $node.Source
            } else {
                $nodePath = Join-Path $env:ProgramFiles 'nodejs\node.exe'
                if (-not (Test-Path -LiteralPath $nodePath -PathType Leaf)) {
                    throw '未找到 Node.js。请安装 Node.js 22 或更高版本，再双击快捷方式。'
                }
            }

            $logDirectory = Join-Path $env:LOCALAPPDATA 'LifeOS'
            New-Item -ItemType Directory -Path $logDirectory -Force | Out-Null
            $serviceLog = Join-Path $logDirectory 'service.log'
            $errorLog = Join-Path $logDirectory 'service-error.log'
            $env:PORT = '4173'
            $serviceOptions = @{
                FilePath = $nodePath
                ArgumentList = 'server/index.mjs'
                WorkingDirectory = $PSScriptRoot
                WindowStyle = 'Hidden'
                PassThru = $true
                RedirectStandardOutput = $serviceLog
                RedirectStandardError = $errorLog
            }
            $process = Start-Process @serviceOptions

            # 接口有响应且返回人生管理OS状态后，再打开浏览器。
            $timer = [System.Diagnostics.Stopwatch]::StartNew()
            while (-not (Test-LifeOSService)) {
                $process.Refresh()
                if ($process.HasExited) {
                    throw "服务启动失败。请查看日志 $errorLog"
                }
                if ($timer.Elapsed.TotalSeconds -ge 24) {
                    throw "等待服务启动超时。请查看日志 $serviceLog"
                }
                Start-Sleep -Milliseconds 250
            }
        }
    } finally {
        if ($locked) { $launchMutex.ReleaseMutex() }
        $launchMutex.Dispose()
    }

    if (-not $NoBrowser) { Start-Process -FilePath $appUrl }
} catch {
    if ($NoBrowser) { throw }
    Add-Type -AssemblyName System.Windows.Forms
    [void][System.Windows.Forms.MessageBox]::Show(
        $_.Exception.Message, '人生管理OS启动失败',
        [System.Windows.Forms.MessageBoxButtons]::OK,
        [System.Windows.Forms.MessageBoxIcon]::Error
    )
    exit 1
}
