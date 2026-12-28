# What the Laicut helper installs on Windows, and exactly which files.
# Every download is checked against the SHA-256 written here; a mismatch stops the installation.
$HelperVersion = '0.1.0'

# Node.js: the official node.exe from nodejs.org, signed by the OpenJS Foundation.
# The sum is the one nodejs.org publishes in SHASUMS256.txt for this version (win-x64/node.exe).
$NodeVersion = '24.24.0'
$NodeUrl = 'https://nodejs.org/dist/v24.24.0/win-x64/node.exe'
$NodeSha = '48d1892809ac34d21aed7b21b3fbf6d6a4273b34a6637215e02f2d8fcefcb38e'
$NodeMb = 91

# FFmpeg and ffprobe: the "release essentials" build by Gyan Doshi (gyan.dev), the Windows
# build that ffmpeg.org links to. GPL version 3 (includes x264). The publisher does not sign it.
# Taken from the publisher's own release archive on GitHub, where old releases stay;
# gyan.dev itself keeps only the newest two. The sum is the one gyan.dev publishes for this
# file (ffmpeg-9.1-essentials_build.zip.sha256); both places serve the same bytes.
$FfmpegVersion = '9.1'
$FfmpegUrl = 'https://github.com/GyanD/codexffmpeg/releases/download/9.1/ffmpeg-9.1-essentials_build.zip'
$FfmpegSha = 'b9bbbb3acece000cbeec994f856649354e52c773807841e78908374b24d658fd'
$FfmpegMb = 119

# SHA-256 of the two programs inside that package. A program in .laicut\bin that already
# has the right sum is left alone and not downloaded again.
$FfmpegExeSha = 'ed8f66cb877087a96f5bbb40a2944f0e764f2ad8870d5cb647360d912e62bc07'
$FfprobeExeSha = 'df0199f606faa88e9ad192732a7c3987acfb647663534c297772e17730611a08'
# What the three programs take on disk, in the megabytes File Explorer shows (1 MB = 1,048,576 bytes).
# NodeMb and FfmpegMb above are download sizes in millions of bytes, as browsers show them.
$InstalledMb = 298

# The media.mjs (and its FORMAT.md) this script installs when they lie next to it (see below).
$MediaSha = 'e41a42f352437461ab19ff6a44fc7193f9fddfe3cf9a53f07fd5632267b55433'
$FormatSha = '56e9eeeca22ff4205a25c3579b31f6549fc0f558bd6c80f435fdf9e47a38582b'

# ---------------------------------------------------------------------------
# Laicut helper for Windows. Puts three tools where the Laicut plugin looks
# for them, for the current user only:
#
#   %USERPROFILE%\.laicut\bin\node.exe  ffmpeg.exe  ffprobe.exe
#   %USERPROFILE%\.laicut\bin\helper.json      (what is installed)
#   %USERPROFILE%\.laicut\helper\              (licence notices and this script)
#
# If the file media.mjs lies next to this script, and is the one this script
# expects, it is installed too, with a command that runs it:
#   %USERPROFILE%\.laicut\bin\laicut-media.cmd  ->  node.exe ..\helper\media.mjs
#
# It needs no administrator rights. It does not change PATH or any Windows
# setting, starts nothing in the background, and sends nothing: its only
# network use is downloading the files named above. It never reads, changes
# or removes .laicut\login.
#
# Run it with Windows PowerShell, which every Windows 10 and 11 has:
#   powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File install-tools.ps1 install
#   ... install-tools.ps1 status
#   ... install-tools.ps1 uninstall
# "RemoteSigned" applies to that one run only and changes no setting. A rule
# set by the organisation that manages the PC still wins.
#
# Plain ASCII on purpose: Windows PowerShell misreads other characters in a
# script file that has no byte-order mark.
# ---------------------------------------------------------------------------

# On a PC where App Control (or AppLocker) decides which scripts may run, an
# unapproved script gets a cut-down language and would fail halfway with an
# error nobody can read. Say it plainly and stop before doing anything.
if ($ExecutionContext.SessionState.LanguageMode -ne 'FullLanguage') {
    Write-Output 'Laicut helper: this PC only lets approved scripts do what this script needs (App Control or AppLocker is switched on). Nothing was installed. This script cannot be used on this PC as it is set up.'
    exit 1
}

Set-StrictMode -Version 2
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

# The four lines below are replaced by the test-suite that runs on Linux
# (tests/test-windows.sh). On Windows they are used exactly as written.
function Get-Platform { @{ Windows = ($env:OS -eq 'Windows_NT'); Major = [Environment]::OSVersion.Version.Major; Processor = $(if ($env:PROCESSOR_ARCHITEW6432) { $env:PROCESSOR_ARCHITEW6432 } else { $env:PROCESSOR_ARCHITECTURE }) } }
function Start-Tool($File, $Arguments) { & $File @Arguments 2>&1 | ForEach-Object { "$_" } }
function Use-Acl { $true }
function Test-BusyCode($Code) { $Code -eq 32 -or $Code -eq 33 } # Windows: sharing violation, lock violation
function Move-Into($From, $To) { Move-Item -LiteralPath $From -Destination $To }
function Get-FreeMb($Folder) { [int]((New-Object IO.DriveInfo ([IO.Path]::GetPathRoot($Folder))).AvailableFreeSpace / 1048576) }

$HomeDir = [Environment]::GetFolderPath('UserProfile')
$Root = Join-Path $HomeDir '.laicut'
$Bin = Join-Path $Root 'bin'
$Helper = Join-Path $Root 'helper'
$Downloads = Join-Path $Root '.helper-downloads'
$Tools = @('node.exe', 'ffmpeg.exe', 'ffprobe.exe')
$UninstallKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\LaicutHelper'
$UninstallCommand = 'powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File "%USERPROFILE%\.laicut\helper\laicut-helper.ps1" uninstall'
$script:Work = $null
$script:Lock = $null
$script:Placed = @()
if (-not (Test-Path Variable:MediaSha)) { $MediaSha = '' }
if (-not (Test-Path Variable:FormatSha)) { $FormatSha = '' }

function Stop-Helper($Message) { throw "Laicut helper: $Message" }

# Paths are shown with %USERPROFILE% in place of the user folder: the name of
# that folder may have letters the program reading this output cannot show.
function Show-Path($Path) {
    if ($Path.StartsWith($HomeDir)) { return '%USERPROFILE%' + $Path.Substring($HomeDir.Length) }
    return $Path
}

function Get-Sha($Path) {
    $stream = [IO.File]::OpenRead($Path)
    try {
        $sha = [Security.Cryptography.SHA256]::Create()
        try { return ([BitConverter]::ToString($sha.ComputeHash($stream)) -replace '-', '').ToLowerInvariant() }
        finally { $sha.Dispose() }
    }
    finally { $stream.Dispose() }
}

function Test-File($Path) { return (Test-Path -LiteralPath $Path -PathType Leaf) -and -not (Test-Link $Path) }

function Assert-Platform {
    $p = Get-Platform
    if (-not $p.Windows) { Stop-Helper 'this script is for Windows.' }
    if ($p.Major -lt 10) { Stop-Helper 'the tools need Windows 10 or later. Nothing was installed.' }
    if ($p.Processor -ne 'AMD64' -and $p.Processor -ne 'ARM64') {
        Stop-Helper "the tools need 64-bit Windows (this is $($p.Processor)). Nothing was installed."
    }
    if (-not $HomeDir -or -not (Test-Path -LiteralPath $HomeDir -PathType Container)) { Stop-Helper 'no user profile folder found.' }
    if ($p.Processor -eq 'ARM64') { Write-Output 'This is Windows on ARM: the tools are x64 programs and run through Windows emulation.' }
}

function Test-Link($Path) {
    $item = Get-Item -LiteralPath $Path -Force
    return [bool]($item.Attributes -band [IO.FileAttributes]::ReparsePoint)
}

# Who owns a folder and who may open it, read from Windows itself (no other
# program is started). "Others" are accounts that are not the current user,
# SYSTEM or the Administrators group.
# Windows PowerShell has these as methods of the folder object; PowerShell 7
# has them in a class of their own. Either way it is Windows that answers.
function Get-Rules($Path) {
    $item = Get-Item -LiteralPath $Path -Force
    if ($item.PSObject.Methods['GetAccessControl']) { return $item.GetAccessControl('Access, Owner') }
    return [IO.FileSystemAclExtensions]::GetAccessControl($item, 'Access, Owner')
}

function Set-Rules($Path, $Rules) {
    $item = Get-Item -LiteralPath $Path -Force
    if ($item.PSObject.Methods['SetAccessControl']) { $item.SetAccessControl($Rules) }
    else { [IO.FileSystemAclExtensions]::SetAccessControl($item, $Rules) }
}

function Get-Access($Path) {
    $me = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
    $known = @($me, 'S-1-5-18', 'S-1-5-32-544')
    $acl = Get-Rules $Path
    $owner = $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value
    $rules = $acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])
    $others = @($rules | Where-Object { $_.AccessControlType -eq 'Allow' -and $known -notcontains $_.IdentityReference.Value } |
            ForEach-Object { $_.IdentityReference.Value } | Select-Object -Unique)
    return @{ Me = $me; OwnerKnown = ($known -contains $owner); Inherits = (-not $acl.AreAccessRulesProtected); Others = $others }
}

# A folder only its owner can open (plus SYSTEM and Administrators, who can
# open any file on the computer anyway). An existing folder is kept with all
# it holds. Access is only ever taken away, never given: a folder that is
# already closed to others is left exactly as it is.
function Protect-Folder($Path) {
    if (Test-Path -LiteralPath $Path) {
        if (-not (Test-Path -LiteralPath $Path -PathType Container)) { Stop-Helper "$(Show-Path $Path) exists and is not a folder. Nothing was changed." }
        if (Test-Link $Path) { Stop-Helper "$(Show-Path $Path) is a link, not a folder. Nothing was changed." }
    }
    else {
        [void](New-Item -ItemType Directory -Path $Path)
    }
    if (-not (Use-Acl)) { return }
    $state = Get-Access $Path
    if (-not $state.OwnerKnown) { Stop-Helper "$(Show-Path $Path) belongs to another account. Nothing was changed." }
    if (-not $state.Inherits -and $state.Others.Count -eq 0) { return }
    # Exactly three rules, and none taken over from the user folder above.
    $rules = New-Object Security.AccessControl.DirectorySecurity
    $rules.SetSecurityDescriptorSddlForm("D:P(A;OICI;FA;;;$($state.Me))(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)", 'Access')
    try { Set-Rules $Path $rules }
    catch { Stop-Helper "could not close $(Show-Path $Path) to other users ($($_.Exception.Message)). Nothing was installed." }
    $state = Get-Access $Path
    if ($state.Inherits -or $state.Others.Count -ne 0) { Stop-Helper "$(Show-Path $Path) is still open to other users. Nothing was installed." }
}

# Only one copy of this script works in .laicut at a time. The lock is an open
# file; Windows releases it by itself if the script is killed.
function Enter-Lock {
    Protect-Folder $Root
    # The installer (LaicutHelper-...exe) takes the same lock.
    $lockFile = Join-Path $Root '.helper-lock'
    try { $script:Lock = [IO.File]::Open($lockFile, 'OpenOrCreate', 'ReadWrite', 'None') }
    catch {
        # Only "somebody has it open" (sharing violation, 32) means another copy.
        $code = 0
        if ($_.Exception.InnerException) { $code = $_.Exception.InnerException.HResult -band 0xFFFF }
        if ($code -eq 0) { $code = $_.Exception.HResult -band 0xFFFF }
        if ((Test-BusyCode $code) -and (Test-Path -LiteralPath $lockFile -PathType Leaf)) {
            Stop-Helper 'another copy of the Laicut helper is working right now. Let it finish, then run this again. Nothing was changed.'
        }
        Stop-Helper "cannot write in $(Show-Path $Root) (it may be read-only, or an antivirus program may be blocking it). Nothing was changed."
    }
}

function Exit-Lock {
    if ($script:Lock) {
        $script:Lock.Dispose(); $script:Lock = $null
        Remove-Item -LiteralPath (Join-Path $Root '.helper-lock') -Force -ErrorAction SilentlyContinue
    }
}

function Assert-Space($NeedMb) {
    $free = $null
    try { $free = Get-FreeMb $Root } catch { return } # cannot tell: go on, later steps still fail cleanly
    if ($free -lt $NeedMb) {
        Stop-Helper "not enough free disk space: this needs about $NeedMb MB and the disk has $free MB free. Nothing was installed."
    }
}

# Receive-File URL FILE: downloads to FILE, continuing it if part of it is
# already there. Gives up on a server that stops answering for 30 seconds.
# Answers 'complete', 'gone' (404), 'short' (the connection ended before the announced
# length was there: Windows PowerShell 5.1 reports that as a normal end) or
# 'cannot-continue' (the server has no such part of the file: status 416).
# Any other failure is thrown. FILE is never removed here.
function Receive-File($Url, $File) {
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
    $have = 0
    if (Test-Path -LiteralPath $File -PathType Leaf) { $have = (Get-Item -LiteralPath $File -Force).Length }
    $request = [Net.WebRequest]::Create($Url)
    $http = $request -is [Net.HttpWebRequest]
    if ($http) {
        $request.Timeout = 30000
        $request.ReadWriteTimeout = 30000
        $request.UserAgent = 'laicut-helper'
        if ($have -gt 0) { $request.AddRange([long]$have) }
    }
    try { $response = $request.GetResponse() }
    catch [Net.WebException] {
        if ($have -gt 0 -and $_.Exception.Response -and [int]$_.Exception.Response.StatusCode -eq 416) { return 'cannot-continue' }
        if ($_.Exception.Response -and [int]$_.Exception.Response.StatusCode -eq 404) { return 'gone' }
        throw
    }
    try {
        $mode = [IO.FileMode]::Create
        if ($http -and $have -gt 0 -and [int]$response.StatusCode -eq 206) { $mode = [IO.FileMode]::Append }
        $announced = [long]$response.ContentLength
        $received = [long]0
        $in = $response.GetResponseStream()
        try { $out = New-Object IO.FileStream ($File, $mode, [IO.FileAccess]::Write, [IO.FileShare]::None) }
        catch {
            $code = 0
            if ($_.Exception.InnerException) { $code = $_.Exception.InnerException.HResult -band 0xFFFF }
            if ($code -eq 0) { $code = $_.Exception.HResult -band 0xFFFF }
            if (Test-BusyCode $code) { throw 'another program is still writing this download; if you closed the Laicut installer a moment ago, wait a minute' }
            throw
        }
        try {
            $buffer = New-Object byte[] 1048576
            while (($n = $in.Read($buffer, 0, $buffer.Length)) -gt 0) { $out.Write($buffer, 0, $n); $received += $n }
        }
        finally { $out.Dispose() }
        if ($announced -gt 0 -and $received -lt $announced) { return 'short' }
        return 'complete'
    }
    finally { $response.Dispose() }
}

# Get-Pinned URL SHA256: leaves the checked file at .helper-downloads\SHA256.
# A file already downloaded that still checks out is used again; a download
# that was cut off is continued. Either way the SHA-256 decides.
# What was downloaded is thrown away in two cases only: the server says it
# cannot continue it, or the COMPLETE file has the wrong SHA-256. A network
# failure, however often it happens, keeps it.
function Get-Pinned($Url, $Sha) {
    $file = Join-Path $Downloads $Sha
    $part = "$file.part"
    if (Test-Path -LiteralPath $file -PathType Leaf) {
        if ((Get-Sha $file) -eq $Sha) { Write-Output "  already downloaded, checksum matches: $Url"; return }
        Remove-Item -LiteralPath $file -Force
    }
    $continued = $false
    if (Test-Path -LiteralPath $part -PathType Leaf) {
        # Is somebody else still writing it (an installer that was closed a moment ago and left its download running)?
        try { $probe = [IO.File]::Open($part, 'Open', 'ReadWrite', 'None'); $probe.Dispose() }
        catch { Stop-Helper "another program is still writing this download ($Url). If you closed the Laicut installer a moment ago, wait a minute, then run this again. Nothing was installed." }
    }
    if ((Test-Path -LiteralPath $part -PathType Leaf) -and (Get-Item -LiteralPath $part -Force).Length -gt 0) {
        if ((Get-Sha $part) -eq $Sha) { Move-Item -LiteralPath $part -Destination $file -Force; Write-Output "  already downloaded, checksum matches: $Url"; return }
        $continued = $true
        Write-Output "  continuing the download of $Url"
    }
    else { Write-Output "  downloading $Url" }
    while ($true) {
        $failed = $null
        $how = $null
        try { $how = Receive-File $Url $part } catch { $failed = $_.Exception.Message }
        if ($how -eq 'short') { $failed = 'the connection was closed before the file was complete' }
        if ($how -eq 'cannot-continue' -and $continued) {
            Write-Output '  the server cannot continue it; downloading it from the start'
            Remove-Item -LiteralPath $part -Force -ErrorAction SilentlyContinue
            $continued = $false
            continue
        }
        if ($how -eq 'gone') {
            Stop-Helper "the file is no longer at $Url (the server answered 404, not found). Nothing was installed. Running this again will not help: a newer Laicut helper is needed."
        }
        if ($failed -or $how -ne 'complete') {
            if (-not $failed) { $failed = 'the server refused' }
            $kept = ''
            if ((Test-Path -LiteralPath $part -PathType Leaf) -and (Get-Item -LiteralPath $part -Force).Length -gt 0) { $kept = ' What was downloaded so far is kept: run this again to continue.' }
            Stop-Helper "could not download $Url ($failed). Nothing was installed.$kept"
        }
        $got = Get-Sha $part
        if ($got -eq $Sha) { break }
        if ($continued) {
            # The whole file is there and it is not the right one: what was kept was no good.
            Write-Output '  the continued file does not check out; downloading it from the start'
            Remove-Item -LiteralPath $part -Force -ErrorAction SilentlyContinue
            $continued = $false
            continue
        }
        Remove-Item -LiteralPath $part -Force -ErrorAction SilentlyContinue
        throw ("Laicut helper: a downloaded file is not the one this script expects. Nothing was installed.`n" +
            "  file:             $Url`n  expected SHA-256: $Sha`n  received SHA-256: $got")
    }
    Move-Item -LiteralPath $part -Destination $file -Force
    Write-Output '  checksum matches'
}

# Needs the lock: with it, any work folder still lying around belongs to nobody.
# One that holds a program that is still running cannot be removed yet; it is
# left for the next run. One that holds earlier files which could not be put
# back (KEPT.txt) is never removed here.
function Clear-Leftovers {
    Get-ChildItem -LiteralPath $Root -Force -Directory -Filter '.helper-tmp.*' | ForEach-Object {
        if (-not ($_.Attributes -band [IO.FileAttributes]::ReparsePoint) -and -not (Test-Path -LiteralPath (Join-Path $_.FullName 'KEPT.txt'))) {
            Remove-Item -LiteralPath $_.FullName -Recurse -Force -ErrorAction SilentlyContinue
        }
    }
}

function New-Work {
    Clear-Leftovers
    $script:Work = Join-Path $Root ('.helper-tmp.' + [IO.Path]::GetRandomFileName())
    foreach ($name in @('', 'new', 'old', 'new\licenses')) { [void](New-Item -ItemType Directory -Path (Join-Path $script:Work $name)) }
}

function Remove-Work {
    if ($script:Work -and (Test-Path -LiteralPath $script:Work)) {
        Remove-Item -LiteralPath $script:Work -Recurse -Force -ErrorAction SilentlyContinue
    }
    $script:Work = $null
}

function Expand-Entry($Zip, $Suffix, $Destination) {
    $entry = @($Zip.Entries | Where-Object { $_.FullName -eq $Suffix -or $_.FullName.EndsWith('/' + $Suffix) })
    if ($entry.Count -ne 1) { Stop-Helper "expected exactly one $Suffix in the FFmpeg package. Nothing was installed." }
    try { [IO.Compression.ZipFileExtensions]::ExtractToFile($entry[0], $Destination, $true) }
    catch { Stop-Helper "could not unpack $Suffix (is the disk full?). Nothing was installed." }
}

# The file a tool will be run from: the freshly unpacked one, or, when the one
# already installed was the right one, that.
function Get-ToolFile($Tool) {
    $new = Join-Path (Join-Path $script:Work 'new') $Tool
    if (Test-Path -LiteralPath $new -PathType Leaf) { return $new }
    return (Join-Path $Bin $Tool)
}

# Run each tool once before anything is replaced.
function Test-Tools {
    $says = @{}
    foreach ($tool in $Tools) {
        $arguments = @('-hide_banner', '-version')
        if ($tool -eq 'node.exe') { $arguments = @('--version') }
        try { $says[$tool] = [string](@(Start-Tool (Get-ToolFile $tool) $arguments) | Select-Object -First 1) }
        catch { $says[$tool] = "(did not start) $($_.Exception.Message)" }
    }
    $ok = ($says['node.exe'] -eq "v$NodeVersion") -and
          $says['ffmpeg.exe'].StartsWith("ffmpeg version $FfmpegVersion") -and
          $says['ffprobe.exe'].StartsWith("ffprobe version $FfmpegVersion")
    if (-not $ok) {
        foreach ($tool in $Tools) { Write-Output "  ${tool}: $($says[$tool])" }
        Write-Output '  If Windows or an antivirus program stopped a tool, this script does not work around that.'
        # Downloading the same files again would not help, so they are not kept.
        Remove-Item -LiteralPath $Downloads -Recurse -Force -ErrorAction SilentlyContinue
        Stop-Helper 'the downloaded tools did not start on this computer. Nothing was installed.'
    }
    # What the Laicut scripts rely on: reading an already open file, and the preview encoder.
    $ffmpeg = Get-ToolFile 'ffmpeg.exe'
    if (-not (@(Start-Tool $ffmpeg @('-hide_banner', '-protocols')) -match '^\s*fd\s*$')) { Stop-Helper 'this FFmpeg cannot read an open file (no fd protocol). Nothing was installed.' }
    if (-not (@(Start-Tool $ffmpeg @('-hide_banner', '-encoders')) -match '\slibx264\s')) { Stop-Helper 'this FFmpeg has no libx264 encoder. Nothing was installed.' }
}

function Get-Place($Name) {
    if (@('node.exe', 'ffmpeg.exe', 'ffprobe.exe', 'helper.json', 'laicut-media.cmd') -contains $Name) { return (Join-Path $Bin $Name) }
    return (Join-Path $Helper $Name)
}

# All or nothing. Each old file is first renamed aside, then the new one moved
# in; if any step fails, everything done so far is put back. Windows allows a
# program that is running to be renamed, so this works while Laicut is using
# the old node.exe.
function Set-Placed($Name) {
    $place = Get-Place $Name
    $new = Join-Path (Join-Path $script:Work 'new') $Name
    $old = Join-Path (Join-Path $script:Work 'old') $Name
    try {
        if (Test-Path -LiteralPath $place) { Move-Into $place $old }
        $script:Placed = @($Name) + $script:Placed
        Move-Into $new $place
    }
    catch { Undo-Placed $Name $_.Exception.Message }
}

function Undo-Placed($Failed, $Why) {
    $lost = $false
    foreach ($name in $script:Placed) {
        $place = Get-Place $name
        $old = Join-Path (Join-Path $script:Work 'old') $name
        try {
            if (Test-Path -LiteralPath $place) { Remove-Item -LiteralPath $place -Recurse -Force }
            if (Test-Path -LiteralPath $old) { Move-Into $old $place }
        }
        catch { $lost = $true }
    }
    $script:Placed = @()
    if ($lost) {
        # The earlier files are not thrown away: the work folder stays, and says what it is.
        $keep = $script:Work
        $script:Work = $null
        try { [IO.File]::WriteAllText((Join-Path $keep 'KEPT.txt'), "Earlier Laicut helper files that could not be put back. Safe to delete once the helper works again.`r`n") } catch { }
        Remove-Item -LiteralPath (Join-Path $keep 'new') -Recurse -Force -ErrorAction SilentlyContinue
        Stop-Helper "could not put $Failed in place ($Why), and could not put everything back as it was. The earlier files are kept in $(Show-Path (Join-Path $keep 'old')). Run this again to install afresh."
    }
    Stop-Helper "could not put $Failed in place ($Why). Everything is back as it was before. Nothing was changed."
}

function Publish-New($Names) {
    Protect-Folder $Bin
    Protect-Folder $Helper
    $new = Join-Path $script:Work 'new'
    $all = @($Names) + @('licenses')
    if ($PSCommandPath -and (Test-Path -LiteralPath $PSCommandPath -PathType Leaf)) {
        Copy-Item -LiteralPath $PSCommandPath -Destination (Join-Path $new 'laicut-helper.ps1') -Force
        $all += 'laicut-helper.ps1'
    }
    $wanted = '{"name":"laicut-helper","version":"' + $HelperVersion + '","ffmpeg":"' + $FfmpegVersion + '","node":"' + $NodeVersion + '"}'
    [IO.File]::WriteAllText((Join-Path $new 'helper.json'), $wanted + "`n", (New-Object Text.UTF8Encoding $false))
    $all += 'helper.json' # last: it changes only when everything else is in place
    # Every place is checked before the first file moves.
    foreach ($name in @($Tools) + @('helper.json', 'laicut-media.cmd', 'media.mjs', 'FORMAT.md', 'laicut-helper.ps1')) {
        $place = Get-Place $name
        if (Test-Path -LiteralPath $place -PathType Container) { Stop-Helper "$(Show-Path $place) is a folder or a link to a folder, not a file. Nothing was replaced." }
    }
    $script:Placed = @()
    foreach ($name in $all) { Set-Placed $name }
    # Look at the result before saying it worked.
    foreach ($name in @($Tools) + @('helper.json')) {
        if (-not (Test-File (Get-Place $name))) { Undo-Placed $name 'it is not there afterwards' }
    }
    if ([IO.File]::ReadAllText((Join-Path $Bin 'helper.json')).Trim() -ne $wanted) { Undo-Placed 'helper.json' 'it does not read back right' }
    $script:Placed = @()
    Remove-Item -LiteralPath $Downloads -Recurse -Force -ErrorAction SilentlyContinue
    Write-Output "Installed in $(Show-Path $Bin): Node.js $NodeVersion, FFmpeg $FfmpegVersion, ffprobe $FfmpegVersion."
    if (Test-File (Join-Path $Bin 'laicut-media.cmd')) {
        Write-Output "The Laicut media tool is installed too: $(Show-Path (Join-Path $Bin 'laicut-media.cmd'))"
        Write-Output '  laicut-media.cmd is for Command Prompt only. From PowerShell or another program, start it like this'
        Write-Output '  (a file name with & in it is then safe):'
        Write-Output "  & `"`$env:USERPROFILE\.laicut\bin\node.exe`" `"`$env:USERPROFILE\.laicut\helper\media.mjs`" version"
    }
    Write-Output 'To remove them later, run this in Command Prompt:'
    Write-Output "  $UninstallCommand"
}

# media.mjs travels beside this script. It is taken only when it is exactly
# the file this script was made for.
function Add-Media {
    if (-not $MediaSha -or -not $PSCommandPath) { return @() }
    $source = Join-Path (Split-Path -Parent $PSCommandPath) 'media.mjs'
    if (-not (Test-Path -LiteralPath $source -PathType Leaf)) { return @() }
    $got = Get-Sha $source
    if ($got -ne $MediaSha) {
        throw ("Laicut helper: the file media.mjs next to this script is not the one this script expects. Nothing was installed.`n" +
            "  expected SHA-256: $MediaSha`n  found SHA-256:    $got")
    }
    $new = Join-Path $script:Work 'new'
    Copy-Item -LiteralPath $source -Destination (Join-Path $new 'media.mjs')
    # The command finds node.exe and media.mjs from its own place (%~dp0),
    # whatever the current folder is and whatever letters or spaces the path has.
    $launcher = "@echo off`r`nrem Laicut media tool: runs media.mjs with the Node.js the Laicut helper installed.`r`n" +
        "rem For Command Prompt only. From PowerShell or from a program start node.exe with helper\media.mjs directly.`r`n" +
        '"%~dp0node.exe" "%~dp0..\helper\media.mjs" %*' + "`r`n"
    [IO.File]::WriteAllText((Join-Path $new 'laicut-media.cmd'), $launcher, (New-Object Text.ASCIIEncoding))
    # Its description for agents, FORMAT.md, comes along when it is the expected one.
    $format = Join-Path (Split-Path -Parent $PSCommandPath) 'FORMAT.md'
    if ($FormatSha -and (Test-Path -LiteralPath $format -PathType Leaf) -and ((Get-Sha $format) -eq $FormatSha)) {
        Copy-Item -LiteralPath $format -Destination (Join-Path $new 'FORMAT.md')
        return @('media.mjs', 'FORMAT.md', 'laicut-media.cmd')
    }
    return @('media.mjs', 'laicut-media.cmd')
}

function Test-InPlace($Tool, $Sha) {
    $file = Join-Path $Bin $Tool
    return (Test-Path -LiteralPath $file -PathType Leaf) -and ((Get-Sha $file) -eq $Sha)
}

function Install-FromNetwork {
    Assert-Platform
    Write-Output "Laicut helper ${HelperVersion}: Node.js $NodeVersion from nodejs.org, FFmpeg and ffprobe $FfmpegVersion"
    Write-Output "by gyan.dev (the Windows build ffmpeg.org links to), into $(Show-Path $Bin)"
    Enter-Lock
    # A program that is already the right one is left alone and not downloaded
    # again. That also lets a repair work while Laicut is running from this node.exe.
    $getNode = -not (Test-InPlace 'node.exe' $NodeSha)
    $getFfmpeg = -not (Test-InPlace 'ffmpeg.exe' $FfmpegExeSha)
    $getFfprobe = -not (Test-InPlace 'ffprobe.exe' $FfprobeExeSha)
    if (-not $getNode) { Write-Output '  node.exe is already the right one; left as it is' }
    if (-not $getFfmpeg) { Write-Output '  ffmpeg.exe is already the right one; left as it is' }
    if (-not $getFfprobe) { Write-Output '  ffprobe.exe is already the right one; left as it is' }
    $down = 0
    if ($getNode) { $down += $NodeMb }
    if ($getFfmpeg -or $getFfprobe) { $down += $FfmpegMb }
    if ($down -gt 0) { Write-Output "Download: about $down MB. On disk afterwards: about $InstalledMb MB." }
    else { Write-Output 'Nothing needs to be downloaded.' }
    # While installing, the downloads and the unpacked tools are on disk together.
    if ($down -gt 0) { Assert-Space ($down + $InstalledMb + 15) } else { Assert-Space 15 }
    New-Work
    $new = Join-Path $script:Work 'new'
    $licenses = Join-Path $new 'licenses'
    $names = @(Add-Media)
    Protect-Folder $Downloads
    Get-ChildItem -LiteralPath $Downloads -Force | Where-Object { @($NodeSha, "$NodeSha.part", $FfmpegSha, "$FfmpegSha.part") -notcontains $_.Name } |
        ForEach-Object { Remove-Item -LiteralPath $_.FullName -Recurse -Force }
    if ($getNode) {
        Get-Pinned $NodeUrl $NodeSha
        try { Copy-Item -LiteralPath (Join-Path $Downloads $NodeSha) -Destination (Join-Path $new 'node.exe') }
        catch { Stop-Helper 'could not unpack node.exe (is the disk full?). Nothing was installed.' }
        $names += 'node.exe'
    }
    if ($getFfmpeg -or $getFfprobe) {
        Get-Pinned $FfmpegUrl $FfmpegSha
        Add-Type -AssemblyName System.IO.Compression.FileSystem
        $zip = [IO.Compression.ZipFile]::OpenRead((Join-Path $Downloads $FfmpegSha))
        try {
            if ($getFfmpeg) { Expand-Entry $zip 'bin/ffmpeg.exe' (Join-Path $new 'ffmpeg.exe'); $names += 'ffmpeg.exe' }
            if ($getFfprobe) { Expand-Entry $zip 'bin/ffprobe.exe' (Join-Path $new 'ffprobe.exe'); $names += 'ffprobe.exe' }
            Expand-Entry $zip 'LICENSE' (Join-Path $licenses 'FFmpeg-GPL-3.0.txt')
            Expand-Entry $zip 'README.txt' (Join-Path $licenses 'FFmpeg-build-README.txt')
        }
        finally { $zip.Dispose() }
    }
    else {
        # Nothing was unpacked: keep the two licence files that are already installed.
        foreach ($name in @('FFmpeg-GPL-3.0.txt', 'FFmpeg-build-README.txt')) {
            $have = Join-Path (Join-Path $Helper 'licenses') $name
            if (Test-Path -LiteralPath $have -PathType Leaf) { Copy-Item -LiteralPath $have -Destination (Join-Path $licenses $name) }
        }
    }
    $notice = @(
        "Laicut helper $HelperVersion put these programs in .laicut\bin in your user folder.",
        'Laicut did not write them; each was downloaded from its publisher by the install script.',
        '',
        "Node.js $NodeVersion",
        "  from $NodeUrl",
        "  Licence: MIT and others, https://github.com/nodejs/node/blob/v$NodeVersion/LICENSE",
        '',
        "FFmpeg $FfmpegVersion and ffprobe $FfmpegVersion (release essentials build by Gyan Doshi, https://www.gyan.dev/ffmpeg/builds/)",
        "  from $FfmpegUrl",
        '  Licence: GNU General Public License, version 3. This build includes x264 and x265 (GPL).',
        '  Licence text: FFmpeg-GPL-3.0.txt in this folder. Build details: FFmpeg-build-README.txt.',
        "  Source code: https://ffmpeg.org/releases/ffmpeg-$FfmpegVersion.tar.xz and https://github.com/GyanD/codexffmpeg",
        '  FFmpeg is a trademark of Fabrice Bellard. https://ffmpeg.org'
    )
    [IO.File]::WriteAllLines((Join-Path $licenses 'NOTICE.txt'), $notice, (New-Object Text.UTF8Encoding $false))
    Test-Tools
    Publish-New $names
}

function Show-Status {
    Assert-Platform
    $json = Join-Path $Bin 'helper.json'
    if (Test-Path -LiteralPath $json -PathType Leaf) {
        Write-Output ([IO.File]::ReadAllText($json).Trim())
        foreach ($tool in $Tools) {
            if (Test-Path -LiteralPath (Join-Path $Bin $tool) -PathType Leaf) { Write-Output "$(Show-Path (Join-Path $Bin $tool)): present" }
            else { Write-Output "$(Show-Path (Join-Path $Bin $tool)): MISSING" }
        }
        if (Test-Path -LiteralPath (Join-Path $Bin 'laicut-media.cmd') -PathType Leaf) { Write-Output "$(Show-Path (Join-Path $Bin 'laicut-media.cmd')): present" }
    }
    else { Write-Output 'The Laicut helper is not installed for this user.' }
}

# The entry the Laicut Helper installer adds to "Installed apps". When the
# tools are removed with this script, the entry goes too, so that Windows does
# not keep offering to uninstall something that is no longer there.
function Remove-InstallerEntry {
    try { if (Test-Path -LiteralPath $UninstallKey) { Remove-Item -LiteralPath $UninstallKey -Recurse -Force } } catch { }
}

# All or nothing: if a tool is in use and cannot be removed, nothing is removed.
function Uninstall-Helper {
    Assert-Platform
    foreach ($folder in @($Root, $Bin, $Helper)) {
        if ((Test-Path -LiteralPath $folder) -and (Test-Link $folder)) { Stop-Helper 'a Laicut folder is a link. Nothing was removed.' }
    }
    if (-not (Test-Path -LiteralPath $Root -PathType Container)) { Write-Output 'The Laicut helper is not installed for this user.'; return }
    Enter-Lock
    $names = @('helper.json') + $Tools + @('laicut-media.cmd')
    $there = @()
    foreach ($name in $names) {
        $file = Join-Path $Bin $name
        if (Test-Path -LiteralPath $file -PathType Container) { Stop-Helper "$(Show-Path $file) is a folder, which the helper never puts there. Nothing was removed." }
        if (Test-Path -LiteralPath $file -PathType Leaf) { $there += $name }
    }
    # A program that is running cannot be deleted. Find that out before touching anything.
    foreach ($name in $there) {
        try { $handle = [IO.File]::Open((Join-Path $Bin $name), 'Open', 'ReadWrite', 'None'); $handle.Dispose() }
        catch { Stop-Helper "$name is in use. Close Claude or let the Laicut task finish, then run this again. Nothing was removed." }
    }
    $aside = Join-Path $Root ('.helper-tmp.' + [IO.Path]::GetRandomFileName())
    [void](New-Item -ItemType Directory -Path $aside)
    $moved = @()
    try {
        foreach ($name in $there) { Move-Item -LiteralPath (Join-Path $Bin $name) -Destination (Join-Path $aside $name); $moved += $name }
    }
    catch {
        $why = $_.Exception.Message
        foreach ($name in $moved) { try { Move-Item -LiteralPath (Join-Path $aside $name) -Destination (Join-Path $Bin $name) } catch { } }
        Remove-Item -LiteralPath $aside -Recurse -Force -ErrorAction SilentlyContinue
        Stop-Helper "could not remove the tools ($why). Everything is back as it was. Nothing was removed."
    }
    Remove-Item -LiteralPath $aside -Recurse -Force -ErrorAction SilentlyContinue
    # the folder stays if anything else is in it
    if ((Test-Path -LiteralPath $Bin -PathType Container) -and @(Get-ChildItem -LiteralPath $Bin -Force).Count -eq 0) { Remove-Item -LiteralPath $Bin -Force }
    Clear-Leftovers
    Remove-Item -LiteralPath $Downloads -Recurse -Force -ErrorAction SilentlyContinue
    if (Test-Path -LiteralPath $Helper -PathType Container) { Remove-Item -LiteralPath $Helper -Recurse -Force -ErrorAction SilentlyContinue }
    # What the media tool kept to save work (encoded pieces): it is the helper's
    # own and can be made again. Nothing else under .laicut is touched.
    $cache = Join-Path $Root 'cache'
    if ((Test-Path -LiteralPath $cache -PathType Container) -and -not (Test-Link $cache)) {
        $media = Join-Path $cache 'media'
        if (Test-Path -LiteralPath $media) {
            if (Test-Link $media) { try { [IO.Directory]::Delete($media) } catch { } } # a link: only the link goes
            else { Remove-Item -LiteralPath $media -Recurse -Force -ErrorAction SilentlyContinue }
        }
        if (@(Get-ChildItem -LiteralPath $cache -Force).Count -eq 0) { Remove-Item -LiteralPath $cache -Force -ErrorAction SilentlyContinue }
    }
    Remove-InstallerEntry
    Write-Output "Removed the Laicut helper tools. Your Laicut login and projects in $(Show-Path $Root) were left as they are."
}

$command = ''
if ($args.Count -ge 1) { $command = [string]$args[0] }
$code = 0
try {
    switch ($command) {
        'install' { Install-FromNetwork }
        'update' { Install-FromNetwork }
        'status' { Show-Status }
        'uninstall' { Uninstall-Helper }
        default { Write-Output 'usage: install-tools.ps1 install | status | uninstall'; $code = 2 }
    }
}
catch {
    Write-Output $_.Exception.Message
    $code = 1
}
finally { Remove-Work; Exit-Lock }
exit $code
