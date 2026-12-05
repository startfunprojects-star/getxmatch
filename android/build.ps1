# Builds getxmatch.apk with the Android SDK command-line tools (no Gradle needed).
# Requirements: Android SDK (build-tools + a platform) and a JDK 17+.
#   powershell -ExecutionPolicy Bypass -File android\build.ps1
# Optional: -Install  installs the APK on a phone connected by USB (USB debugging on).
param([switch]$Install)

$ErrorActionPreference = 'Stop'
$here = $PSScriptRoot

# ---- App version: bump both before shipping an update ---------------------------
$versionCode = 1
$versionName = '1.0'
$minSdk = 24
$targetSdk = 36

# ---- Locate tools ---------------------------------------------------------------
$sdk = $env:ANDROID_HOME
if (-not $sdk) { $sdk = $env:ANDROID_SDK_ROOT }
if (-not $sdk) { $sdk = Join-Path $env:LOCALAPPDATA 'Android\Sdk' }
if (-not (Test-Path $sdk)) { throw "Android SDK not found. Set ANDROID_HOME." }

$bt = Get-ChildItem (Join-Path $sdk 'build-tools') -Directory |
      Sort-Object { [version]($_.Name -replace '[^0-9.].*$', '') } | Select-Object -Last 1
$platform = Get-ChildItem (Join-Path $sdk 'platforms') -Directory |
      Sort-Object { [version]((($_.Name -replace '^android-', '') -replace '[^0-9.].*$', '') + '.0') } | Select-Object -Last 1
$androidJar = Join-Path $platform.FullName 'android.jar'

$jdk = $env:JAVA_HOME
$localJdk = Get-ChildItem (Join-Path $here '.jdk') -Directory -ErrorAction SilentlyContinue | Select-Object -First 1
if ($localJdk) { $jdk = $localJdk.FullName }
if (-not $jdk -or -not (Test-Path (Join-Path $jdk 'bin\javac.exe'))) { throw "JDK not found. Install JDK 17+ and set JAVA_HOME." }
$env:JAVA_HOME = $jdk
$env:PATH = (Join-Path $jdk 'bin') + ';' + $env:PATH

$aapt2 = Join-Path $bt.FullName 'aapt2.exe'
$aapt = Join-Path $bt.FullName 'aapt.exe'
$d8 = Join-Path $bt.FullName 'd8.bat'
$zipalign = Join-Path $bt.FullName 'zipalign.exe'
$apksigner = Join-Path $bt.FullName 'apksigner.bat'

Write-Host "Build tools: $($bt.Name)   Platform: $($platform.Name)   JDK: $jdk"

function Invoke-Tool { param([string]$exe, [string[]]$toolArgs)
    & $exe @toolArgs
    if ($LASTEXITCODE -ne 0) { throw "$([IO.Path]::GetFileName($exe)) failed (exit $LASTEXITCODE)" }
}

# ---- Clean ----------------------------------------------------------------------
$build = Join-Path $here 'build'
if (Test-Path $build) { Remove-Item -Recurse -Force $build }
New-Item -ItemType Directory -Force $build, "$build\gen", "$build\classes", "$build\dex" | Out-Null

# ---- 1. Resources ---------------------------------------------------------------
Invoke-Tool $aapt2 @('compile', '--dir', "$here\res", '-o', "$build\res.zip")
Invoke-Tool $aapt2 @('link', '-I', $androidJar, '--manifest', "$here\AndroidManifest.xml",
    '--min-sdk-version', "$minSdk", '--target-sdk-version', "$targetSdk",
    '--version-code', "$versionCode", '--version-name', $versionName,
    '--java', "$build\gen", '-o', "$build\unsigned.apk", "$build\res.zip")

# ---- 2. Compile Java ------------------------------------------------------------
$sources = @(Get-ChildItem "$here\src", "$build\gen" -Recurse -Filter *.java | ForEach-Object FullName)
Invoke-Tool 'javac' (@('--release', '11', '-Xlint:-options', '-encoding', 'UTF-8',
    '-classpath', $androidJar, '-d', "$build\classes") + $sources)

# ---- 3. Dex ---------------------------------------------------------------------
$classes = @(Get-ChildItem "$build\classes" -Recurse -Filter *.class | ForEach-Object FullName)
Invoke-Tool $d8 (@('--release', '--lib', $androidJar, '--min-api', "$minSdk", '--output', "$build\dex") + $classes)

# ---- 4. Package, align, sign ----------------------------------------------------
Push-Location "$build\dex"
try { Invoke-Tool $aapt @('add', "$build\unsigned.apk", 'classes.dex') | Out-Null } finally { Pop-Location }
Invoke-Tool $zipalign @('-p', '-f', '4', "$build\unsigned.apk", "$build\aligned.apk")

# Signing key: created once, then reused. Every update MUST be signed with the same key,
# or phones will refuse to install it over the old version. Back these two files up.
$keystore = Join-Path $here 'getxmatch-release.jks'
$keyProps = Join-Path $here 'keystore.properties'
if (-not (Test-Path $keystore)) {
    $pw = -join ((48..57) + (65..90) + (97..122) | Get-Random -Count 24 | ForEach-Object { [char]$_ })
    Invoke-Tool 'keytool' @('-genkeypair', '-keystore', $keystore, '-alias', 'getxmatch', '-keyalg', 'RSA',
        '-keysize', '2048', '-validity', '10000', '-storepass', $pw, '-keypass', $pw,
        '-dname', 'CN=getxmatch, O=getxmatch, C=IN')
    "storePassword=$pw" | Out-File -Encoding ascii $keyProps
    Write-Host "Created signing key $keystore (password in keystore.properties). Back both up!"
}
$pw = ((Get-Content $keyProps | Where-Object { $_ -like 'storePassword=*' }) -split '=', 2)[1]

$apk = Join-Path $here 'getxmatch.apk'
Invoke-Tool $apksigner @('sign', '--ks', $keystore, '--ks-key-alias', 'getxmatch',
    '--ks-pass', "pass:$pw", '--key-pass', "pass:$pw", '--out', $apk, "$build\aligned.apk")
Invoke-Tool $apksigner @('verify', $apk)
Remove-Item "$apk.idsig" -ErrorAction SilentlyContinue

Write-Host ""
Write-Host "Built $apk  ($([math]::Round((Get-Item $apk).Length / 1KB)) KB, version $versionName)" -ForegroundColor Green

if ($Install) {
    $adb = Join-Path $sdk 'platform-tools\adb.exe'
    Invoke-Tool $adb @('install', '-r', $apk)
    Invoke-Tool $adb @('shell', 'am', 'start', '-n', 'com.getxmatch.app/.MainActivity')
}
