param(
  [ValidateSet("antigravity", "claude", "cursor", "all")]
  [string]$Target = "antigravity",
  [switch]$NoAutoUpdate,
  [switch]$Quiet
)

$ErrorActionPreference = "Stop"

function Say([string]$msg, [string]$color = "Cyan") {
  if (-not $Quiet) {
    Write-Host $msg -ForegroundColor $color
  }
}

Say "===================================================" "Magenta"
Say "  RILAPTRA DEV SUITE (rpatch + native + rship)     " "Magenta"
Say "===================================================" "Magenta"

# 1. Ensure Bun is installed
$bunBin = Join-Path $env:USERPROFILE ".bun\bin"
if (Test-Path $bunBin) {
  if ($env:PATH -notlike "*$bunBin*") {
    $env:PATH = "$bunBin;$env:PATH"
  }
}
if (-not (Get-Command bun -ErrorAction SilentlyContinue)) {
  Say "[*] Installing Bun runtime..." "Cyan"
  irm bun.sh/install.ps1 | iex
  if (Test-Path $bunBin) {
    $env:PATH = "$bunBin;$env:PATH"
  }
}
Say "[+] Bun ready: $(bun --version)" "Green"

# 2. Install / update global CLIs (@rilaptra/patch + @rilaptra/ship)
Say "[*] Installing/updating @rilaptra/patch & @rilaptra/ship..." "Cyan"
bun add -g @rilaptra/patch@latest @rilaptra/ship@latest | Out-Null
Say "[+] Global CLIs updated (rpatch + rship)." "Green"

# 3. Install / update native Rust MCP binary (rpatch-native.exe)
$nativeRoot = Join-Path $env:LOCALAPPDATA "rpatch-native"
$nativeBinDir = Join-Path $nativeRoot "bin"
$nativeExe = Join-Path $nativeBinDir "rpatch-native.exe"
$versionFile = Join-Path $nativeRoot ".version"
New-Item -ItemType Directory -Path $nativeBinDir -Force | Out-Null

Get-ChildItem -Path $nativeBinDir -Filter "rpatch-native.old*.exe" -ErrorAction SilentlyContinue | ForEach-Object {
  try { Remove-Item $_.FullName -Force -ErrorAction Stop } catch {}
}

$nativeStatus = "skipped"
try {
  $release = Invoke-RestMethod -Uri "https://api.github.com/repos/Rilaptra/patch/releases/latest" -Headers @{ "User-Agent" = "rilaptra-dev-suite-installer" } -TimeoutSec 15
  $latestTag = $release.tag_name
  $asset = $release.assets | Where-Object { $_.name -eq "rpatch-native-windows-x64.exe" } | Select-Object -First 1
  if (-not $asset) {
    Say "[!] Asset rpatch-native-windows-x64.exe not yet published on $latestTag (skipping binary download)." "Yellow"
    $nativeStatus = "asset-pending"
  } else {
    $currentTag = if (Test-Path $versionFile) { (Get-Content $versionFile -Raw).Trim() } else { "" }
    if ((Test-Path $nativeExe) -and ($currentTag -eq $latestTag)) {
      Say "[+] rpatch-native already up to date ($latestTag)." "Green"
      $nativeStatus = "up-to-date ($latestTag)"
    } else {
      Say "[*] Downloading rpatch-native $latestTag..." "Cyan"
      $tmpExe = Join-Path $nativeBinDir "rpatch-native.tmp.exe"
      Invoke-WebRequest -Uri $asset.browser_download_url -OutFile $tmpExe -UseBasicParsing
      if (Test-Path $nativeExe) {
        try {
          Remove-Item $nativeExe -Force -ErrorAction Stop
        } catch {
          $oldExe = Join-Path $nativeBinDir ("rpatch-native.old." + [DateTimeOffset]::UtcNow.ToUnixTimeSeconds() + ".exe")
          Move-Item $nativeExe $oldExe -Force
        }
      }
      Move-Item $tmpExe $nativeExe -Force
      Set-Content -Path $versionFile -Value $latestTag -Encoding ascii -NoNewline
      Say "[+] rpatch-native updated to $latestTag." "Green"
      $nativeStatus = "updated ($latestTag)"
    }
  }
} catch {
  Say "[!] Could not check/download rpatch-native release: $($_.Exception.Message)" "Yellow"
  $nativeStatus = "offline-or-error"
}

$userPath = [Environment]::GetEnvironmentVariable("Path", "User")
if (-not $userPath) { $userPath = "" }
$pathParts = $userPath -split ";" | Where-Object { $_ -and $_.Trim() -ne "" }
if ($pathParts -notcontains $nativeBinDir) {
  $newUserPath = (@($nativeBinDir) + $pathParts) -join ";"
  [Environment]::SetEnvironmentVariable("Path", $newUserPath, "User")
  Say "[+] Added $nativeBinDir to User PATH." "Green"
}
if ($env:PATH -notlike "*$nativeBinDir*") {
  $env:PATH = "$nativeBinDir;$env:PATH"
}

# 4. Configure AI Agent plugin (MCP + hooks.json + rules + skills)
if (Get-Command rpatch -ErrorAction SilentlyContinue) {
  Say "[*] Running: rpatch setup $Target" "Cyan"
  rpatch setup $Target
  Say "[+] Agent plugin configured for target: $Target" "Green"
} else {
  Say "[!] rpatch command not found on PATH; restart terminal and run: rpatch setup $Target" "Yellow"
}

# 5. Optional background auto-updater (GitHub Raw, independent of Vercel)
$autoUpdateStatus = "disabled"
if (-not $NoAutoUpdate) {
  try {
    $updaterScript = Join-Path $nativeRoot "auto-update.ps1"
    $updaterBody = "try { `$s = irm 'https://raw.githubusercontent.com/Rilaptra/patch/main/install.ps1'; & ([scriptblock]::Create(`$s)) -Target '$Target' -NoAutoUpdate -Quiet } catch {}"
    Set-Content -Path $updaterScript -Value $updaterBody -Encoding UTF8 -Force

    $taskName = "RilaptraDevSuiteAutoUpdate"
    $action = New-ScheduledTaskAction -Execute "powershell.exe" -Argument "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$updaterScript`""
    $tLogon = New-ScheduledTaskTrigger -AtLogOn
    $tWeekly = New-ScheduledTaskTrigger -Weekly -DaysOfWeek Sunday -At "10:00"
    $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable
    Register-ScheduledTask -TaskName $taskName -Action $action -Trigger @($tLogon, $tWeekly) -Settings $settings -Description "Auto-updates @rilaptra/patch, rpatch-native, and @rilaptra/ship" -Force | Out-Null
    Say "[+] Auto-updater task registered: $taskName (AtLogOn + Weekly)." "Green"
    $autoUpdateStatus = "registered ($taskName)"
  } catch {
    Say "[!] Auto-updater task skipped: $($_.Exception.Message)" "Yellow"
    $autoUpdateStatus = "skipped"
  }
}

Say "" "White"
Say "---------------------------------------------------" "DarkGray"
Say " rpatch + rship : updated via bun add -g" "Green"
Say " rpatch-native  : $nativeStatus" "Cyan"
Say " plugin target  : $Target" "Cyan"
Say " auto-update    : $autoUpdateStatus" "Cyan"
Say "---------------------------------------------------" "DarkGray"
Say "[i] Reload/restart Antigravity or your IDE to load updated MCP servers & hooks." "Yellow"
