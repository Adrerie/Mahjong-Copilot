# Read-only diagnostics by default. -Install explicitly opts into adb install -r.
# No uninstall, no data clear, no automatic log upload, no permissions changed.
param(
  [string]$Apk = "android/app/build/outputs/apk/debug/app-debug.apk",
  [switch]$Install,
  [switch]$Launch,
  [switch]$Logs,
  [ValidateNotNullOrEmpty()][string]$Serial
)
$ErrorActionPreference = "Stop"
$package = "com.karislin.mahjong"
$root = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
if (-not (Get-Command adb -ErrorAction SilentlyContinue)) {
  throw "adb 未安装或不在 PATH。请安装 Android SDK Platform-Tools，并开启 USB 调试。"
}
$devices = & adb devices -l
if ($LASTEXITCODE -ne 0) { throw "无法获取 ADB 设备列表。" }
$online = @($devices | ForEach-Object {
  if ($_ -match '^(\S+)\s+device(?:\s|$)') { $Matches[1] }
})
if ($PSBoundParameters.ContainsKey('Serial')) {
  if ($online -cnotcontains $Serial) { throw "设备 $Serial 未连接或未处于已授权的 device 状态。" }
} elseif ($online.Count -eq 1) {
  $Serial = $online[0]
} else {
  $devices
  throw "当前有 $($online.Count) 台已授权在线设备。请连接并授权一台设备，多台时用 -Serial 指定目标。"
}
Write-Host "=== Device $Serial ==="
& adb -s $Serial shell getprop ro.product.manufacturer
& adb -s $Serial shell getprop ro.product.model
Write-Host "Android API:"
& adb -s $Serial shell getprop ro.build.version.sdk
& adb -s $Serial shell wm size
& adb -s $Serial shell wm density

$apkPath = if ([System.IO.Path]::IsPathRooted($Apk)) { $Apk } else { Join-Path $root $Apk }
if (Test-Path -LiteralPath $apkPath -PathType Leaf) {
  $apkPath = (Resolve-Path -LiteralPath $apkPath).Path
  Write-Host "=== Local APK ==="
  $info = Get-Item -LiteralPath $apkPath
  Write-Host ("Path: " + $apkPath)
  Write-Host ("Size: " + [math]::Round($info.Length / 1MB, 2) + " MiB")
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  $archive = [System.IO.Compression.ZipFile]::OpenRead($apkPath)
  try {
    $paths = @($archive.Entries | ForEach-Object { $_.FullName })
    $model = $paths -contains "assets/mahjong_detector.onnx"
    $manifest = $paths -contains "assets/mahjong_detector.json"
    Write-Host "Contains local ONNX: $model ; model manifest: $manifest"
    if (-not ($model -and $manifest)) {
      Write-Warning "该 APK 未包含完整本地 YOLO 资源；手动录牌仍可正常使用。"
    }
  } finally { $archive.Dispose() }
  if ($Install) {
    Write-Host "=== adb install -r (保留现有应用数据) ==="
    & adb -s $Serial install -r $apkPath
    if ($LASTEXITCODE -ne 0) {
      throw "覆盖安装失败。若为 INSTALL_FAILED_UPDATE_INCOMPATIBLE，请核对签名；不要为了安装直接卸载旧版。"
    }
  }
} else {
  if ($Install) { throw "未找到 APK：$apkPath；请先构建。" }
  Write-Warning "本地未找到 APK：$apkPath，仅收集设备信息。"
}
Write-Host "=== Installed app (if present) ==="
$pkg = @(& adb -s $Serial shell dumpsys package $package)
$pkg | Select-String -Pattern "versionCode=|versionName=" | Select-Object -First 4
if ($Install -or $Launch) {
  Write-Host "=== Start Mahjong Copilot ==="
  & adb -s $Serial shell monkey -p $package -c android.intent.category.LAUNCHER 1
}
Write-Host "=== Human device checks (NOT automated/passed) ==="
Write-Host "启动应用 → 手动13/14张出牌建议 → 游戏截图纠错/撤销 → 相册 YOLO 状态和图片 → 离线重启/旋转/切模式。"
Write-Host "请手动授权 MediaProjection 屏幕共享，检查悬浮球识牌、暂停、恢复与退出。脚本不会自动测试这些功能。"
if ($Logs) {
  Write-Host "=== Recent AndroidRuntime/Capacitor logs (may contain private information; review before sharing) ==="
  & adb -s $Serial logcat -d -t 100 -s AndroidRuntime:E Capacitor:D
}
