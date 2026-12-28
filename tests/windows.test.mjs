// Tests of the Windows trial, run without Windows.
//
// 1. The pure parts (access rules, command lines, folders) with Windows values.
// 2. The real commands on this system with the platform set to "win32" and a
//    stand-in for powershell.exe, so the privacy check runs from end to end.
// 3. When LAICUT_TEST_PWSH names a PowerShell 7 program: the PowerShell lines
//    of SKILL.md and of guidance.run, in a folder with spaces, an apostrophe
//    and Cyrillic letters, and the syntax of the access-rule script.
// 4. When LAICUT_TEST_WINE names a script that runs a Windows program under
//    Wine, in a prefix whose C:\users\<user>\.laicut\bin holds node.exe,
//    ffmpeg.exe and ffprobe.exe, and whose powershell.exe is the stand-in
//    from test/wine-kit: the real Windows builds prepare a recording.
//
// None of this replaces a try on a real Windows computer.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const plugin = process.env.LAICUT_PLUGIN ?? fileURLToPath(new URL('../dist/laicut', import.meta.url));
const scripts = path.join(plugin, 'skills', 'laicut', 'scripts');
const platform = await import(pathToFileURL(path.join(scripts, 'platform.mjs')));
const tools = await import(pathToFileURL(path.join(scripts, 'media-tools.mjs')));

const me = 'S-1-5-21-1111-2222-3333-1001', other = 'S-1-5-21-1111-2222-3333-1002';
const closed = 'D:PAI(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;FA;;;' + me + ')';
const open = 'D:AI(A;OICIID;FA;;;BA)(A;OICIID;0x1301bf;;;AU)(A;OICIID;0x1200a9;;;BU)(A;ID;FA;;;' + me + ')';

const realFfmpeg = ['/usr/local/bin/ffmpeg', '/usr/bin/ffmpeg', '/opt/homebrew/bin/ffmpeg'].find(existsSync);

function folder(t) {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'laicut-windows-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

test('access rules: private only when nobody but the account, the system and the administrators is let in', () => {
  const problem = platform.windowsPrivacyProblem;
  assert.equal(problem('O:' + me + closed, me), null);
  assert.equal(problem('O:' + me + 'G:DU' + closed, me), null);
  // What a folder under C:\Users\name inherits.
  assert.equal(problem('O:' + me + 'D:(A;OICIID;FA;;;SY)(A;OICIID;FA;;;BA)(A;OICIID;FA;;;' + me + ')', me), null);
  // Created by an elevated program: the administrators own it.
  assert.equal(problem('O:BA' + closed, me), null);
  assert.equal(problem('O:BAD:(A;OICI;FA;;;SY)(A;OICIIO;GA;;;CO)', me), 'the current account is not let in');
  // What a folder on D:\ inherits: every signed-in user may read and change.
  assert.equal(problem('O:' + me + open, me), 'other accounts can open it');
  assert.equal(problem('O:' + me + 'D:(A;;FA;;;WD)', me), 'other accounts can open it');
  assert.equal(problem('O:' + me + 'D:(A;;FR;;;' + other + ')(A;;FA;;;' + me + ')', me), 'other accounts can open it');
  assert.equal(problem('O:' + other + closed, me), 'another account owns it');
  // A rule that keeps somebody out lets nobody in.
  assert.equal(problem('O:' + me + 'D:(D;;FA;;;WD)(A;;FA;;;' + me + ')', me), null);
  // No rules at all means everybody, as on a disk without access rules.
  assert.equal(problem('O:' + me + 'D:', me), 'it has no access rules');
  assert.equal(problem('O:' + me, me), 'it has no access rules');
  assert.equal(problem('', me), 'its owner is unknown');
  assert.equal(problem('O:' + me + 'D:(XA;;FA;;;WD;(x))', me), 'it has an access rule that cannot be read');
  assert.equal(problem('O:' + me + closed, 'somebody'), 'the current account is unknown');
  // The built-in Administrator account is written by a short name.
  const admin = 'S-1-5-21-1111-2222-3333-500';
  assert.equal(problem('O:LAD:PAI(A;OICI;FA;;;SY)(A;OICI;FA;;;LA)', admin), null);
  assert.equal(problem('O:' + me + 'D:PAI(A;OICI;FA;;;LA)(A;OICI;FA;;;' + me + ')', me), 'other accounts can open it');
});

test('a folder of the account\'s own that lets others in is closed once; anything else is refused', t => {
  const root = folder(t);
  t.after(() => platform.setWindowsAccessReader());
  const make = name => { const dir = path.join(root, name, '.laicut'); mkdirSync(dir, { recursive: true }); return dir; };

  let asked = [];
  platform.setWindowsAccessReader((dir, close) => { asked.push(close); return { account: me, before: 'O:' + me + open, after: 'O:' + me + (close ? closed : open) }; });
  const own = make('own');
  assert.equal(platform.windowsFolderProblem(own), null);
  assert.deepEqual(asked, [false, true]);
  assert.equal(platform.windowsFolderProblem(own), null);
  assert.deepEqual(asked, [false, true], 'asked once per command');

  // Closing did not help, for example on a network drive.
  platform.setWindowsAccessReader(() => ({ account: me, before: 'O:' + me + open, after: 'O:' + me + open }));
  assert.equal(platform.windowsFolderProblem(make('stuck')), 'other accounts can open it');

  // Never touch the rules of a folder that belongs to somebody else.
  asked = [];
  platform.setWindowsAccessReader((dir, close) => { asked.push(close); return { account: me, before: 'O:' + other + closed, after: 'O:' + other + closed }; });
  assert.equal(platform.windowsFolderProblem(make('foreign')), 'another account owns it');
  assert.deepEqual(asked, [false]);

  // No answer, as when PowerShell is blocked: "could not check", which is not "the disk cannot".
  platform.setWindowsAccessReader(() => { throw new Error('no answer'); });
  assert.equal(platform.windowsFolderProblem(make('silent')), 'the check could not be made (Windows PowerShell: no answer)');
  platform.setWindowsAccessReader(() => { throw Object.assign(new Error('Command failed'), { stderr: 'Get-Item : The term is not\n recognized' }); });
  assert.equal(platform.windowsFolderProblem(make('loud')), 'the check could not be made (Windows PowerShell: Get-Item : The term is not recognized)');
  // A disk in exFAT has no access rules, whatever it answers.
  platform.setWindowsAccessReader(() => ({ account: me, before: 'O:' + me + closed, after: 'O:' + me + closed, format: 'exFAT' }));
  assert.equal(platform.windowsFolderProblem(make('stick')), 'the disk has no access rules (exFAT)');
  platform.setWindowsAccessReader(() => ({ account: me, before: 'O:' + me + closed, after: 'O:' + me + closed, format: 'NTFS' }));
  assert.equal(platform.windowsFolderProblem(make('disk')), null);

  // PowerShell 7 -> Node.js -> Windows PowerShell 5.1: the child must not inherit the module folders of 7.
  assert.deepEqual(platform.windowsChildEnv({ Path: 'C:\\x', PSModulePath: 'C:\\Program Files\\PowerShell\\7\\Modules', psmodulepath: 'y' }), { Path: 'C:\\x' });
  const text = readFileSync(path.join(scripts, 'platform.mjs'), 'utf8');
  const script = text.slice(text.indexOf('$p = $env:LAICUT_PRIVATE_FOLDER'), text.indexOf('[Console]::Out.Write'));
  assert.doesNotMatch(script, /\b(Get|Set|New|Test|Import|Add)-[A-Z][A-Za-z]+/, 'the script calls .NET only, no cmdlet of any module');

  platform.setWindowsAccessReader(() => ({ account: me, before: 'O:' + me + closed, after: 'O:' + me + closed }));
  const link = path.join(root, 'link', '.laicut');
  mkdirSync(path.dirname(link));
  symlinkSync(own, link);
  assert.equal(platform.windowsFolderProblem(link), 'it is not a plain folder');
});

test('paths, programs and command lines with Windows values', () => {
  const win = path.win32;
  assert.equal(platform.stateFolderOf('C:\\Users\\Анна\\Videos\\.laicut\\sources\\x\\a.wav', win), 'C:\\Users\\Анна\\Videos\\.laicut');
  assert.equal(platform.stateFolderOf('D:\\Work\\.LAICUT', win), 'D:\\Work\\.LAICUT');
  assert.equal(platform.stateFolderOf('C:\\Users\\Анна\\Videos\\talk.mp4', win), null);

  for (const name of ['con', 'NUL', 'aux.backup', 'COM1', 'lpt9']) assert.equal(platform.safeFolderName(name), 'Recording ' + name);
  for (const name of ['Conference', 'Интервью', 'COM10', 'nul and void']) assert.equal(platform.safeFolderName(name), name);

  const dirs = tools.systemDirectories('win32', { LOCALAPPDATA: 'C:\\Users\\Анна\\AppData\\Local', USERPROFILE: 'C:\\Users\\Анна' });
  assert.deepEqual(dirs, ['C:\\Users\\Анна\\AppData\\Local\\Microsoft\\WinGet\\Links', 'C:\\ProgramData\\chocolatey\\bin', 'C:\\Users\\Анна\\scoop\\shims']);
  // A folder that is not a full path could be a folder of the project.
  assert.deepEqual(tools.systemDirectories('win32', { LOCALAPPDATA: 'AppData', USERPROFILE: '.', ProgramData: 'data' }), []);

  const scriptsDir = 'C:\\Users\\Анна О\'Нил\\.claude\\plugins\\laicut\\skills\\laicut\\scripts';
  const node = 'C:\\Users\\Анна О\'Нил\\.laicut\\bin\\node.exe';
  assert.equal(platform.startOfCommand(scriptsDir, { platform: 'win32', env: {}, node }),
    "& 'C:\\Users\\Анна О''Нил\\.laicut\\bin\\node.exe' 'C:\\Users\\Анна О''Нил\\.claude\\plugins\\laicut\\skills\\laicut\\scripts\\start.mjs'");
  assert.equal(platform.startOfCommand(scriptsDir, { platform: 'win32', env: { MSYSTEM: 'MINGW64' }, node }),
    "sh 'C:/Users/Анна О'\\''Нил/.claude/plugins/laicut/skills/laicut/scripts/laicut.sh'");
  assert.equal(platform.startOfCommand('/Users/anna/plug in/scripts', { platform: 'darwin', env: {} }), "sh '/Users/anna/plug in/scripts/laicut.sh'");
  assert.equal(platform.startOfCommand('/opt/laicut/scripts', { platform: 'linux', env: { MSYSTEM: 'x' } }), 'sh /opt/laicut/scripts/laicut.sh');
});

// ---- the real commands with the platform set to Windows

// A stand-in for powershell.exe. The answer is chosen by a file next to the folder asked about.
const answer = (owner, before, after) => "printf '%s' '" + me + '|O:' + owner + before + '|O:' + owner + after + "'";
const standIn = `#!/bin/sh
dir=$(dirname "$LAICUT_PRIVATE_FOLDER")
echo "asked $LAICUT_PRIVATE_CLOSE $LAICUT_PRIVATE_FOLDER" >> "$LAICUT_TEST_LOG"
case $(cat "$dir/acl" 2>/dev/null) in
  open) if [ "$LAICUT_PRIVATE_CLOSE" = 1 ]; then ${answer(me, open, closed)}; else ${answer(me, open, open)}; fi ;;
  stuck) ${answer(me, open, open)} ;;
  foreign) ${answer(other, closed, closed)} ;;
  fail) echo 'New-Object : cannot load' >&2; exit 1 ;;
  exfat) printf '%s' '' + me + '|UNREADABLE|UNREADABLE|exFAT' ;;
  *) ${answer(me, closed, closed)} ;;
esac
`;

function windowsWorld(t) {
  const root = folder(t);
  const home = path.join(root, 'home'), project = path.join(root, 'Проект один'), system = path.join(root, 'Windows');
  const shell = path.join(system, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  for (const dir of [home, project, path.dirname(shell)]) mkdirSync(dir, { recursive: true });
  writeFileSync(shell, standIn);
  chmodSync(shell, 0o755);
  const bin = path.join(home, '.laicut', 'bin');
  mkdirSync(bin, { recursive: true });
  for (const name of ['ffmpeg', 'ffprobe']) symlinkSync(realpathSync(path.join(path.dirname(realFfmpeg), name)), path.join(bin, name + '.exe'));
  writeFileSync(path.join(bin, 'helper.json'), JSON.stringify({ name: 'laicut-helper', version: '1.0.0', ffmpeg: '7.1', node: '22.12.0' }));
  const log = path.join(root, 'asked.log');
  writeFileSync(log, '');
  const run = (args, { cwd = project, env = {} } = {}) => spawnSync(process.execPath,
    ['--import', 'data:text/javascript,Object.defineProperty(process,"platform",{value:"win32"})', path.join(scripts, 'start.mjs'), ...args],
    { cwd, encoding: 'utf8', timeout: 120000, env: { HOME: home, USERPROFILE: home, SystemRoot: system, PATH: '/usr/bin:/bin', LAICUT_TEST_LOG: log, ...env } });
  return { root, home, project, run, log: () => readFileSync(log, 'utf8').trim().split('\n').filter(Boolean) };
}

function recording(file) {
  const made = spawnSync(realFfmpeg, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=size=160x120:rate=10:duration=2',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2', '-shortest', '-pix_fmt', 'yuv420p', file]);
  assert.equal(made.status, 0, String(made.stderr));
}

test('as Windows: doctor finds the helper\'s .exe programs and names the PowerShell start', { skip: !realFfmpeg && 'no FFmpeg on this system' }, t => {
  const world = windowsWorld(t);
  const result = world.run(['doctor']);
  assert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report.local_tools.ffmpeg.ready, true);
  assert.equal(report.local_tools.ffprobe.ready, true);
  assert.deepEqual(report.helper, { installed: true, version: '1.0.0', ffmpeg: '7.1', node: '22.12.0' });
  assert.match(report.guidance.run, /^& '.*' '.*start\.mjs' COMMAND/);
  const bash = JSON.parse(world.run(['doctor'], { env: { MSYSTEM: 'MINGW64' } }).stdout);
  assert.match(bash.guidance.run, /^sh '.*laicut\.sh' COMMAND/);
});

test('as Windows: without the programs Claude asks, and may install with the script; winget needs a restart', { skip: !realFfmpeg && 'no FFmpeg on this system' }, t => {
  const world = windowsWorld(t);
  rmSync(path.join(world.home, '.laicut', 'bin'), { recursive: true });
  const report = JSON.parse(world.run(['doctor']).stdout);
  assert.equal(report.local_tools.ffmpeg.ready, false);
  assert.match(report.guidance.tell_owner, /Node\.js and FFmpeg.*about 210 MB from nodejs\.org and github\.com \(the gyan\.dev build of FFmpeg\).*Shall I\?$/);
  const text = JSON.stringify(report.guidance);
  assert.doesNotMatch(text, /laicut\.com\/helper/);
  assert.equal(report.guidance.next.find(item => item.command)?.command, 'install-tools');
  assert.match(text, /winget install Gyan\.FFmpeg.*Claude has to be closed and opened again/);
  assert.doesNotMatch(text, /brew/i);
});

test('as Windows: a recording is prepared, the state folder is checked once and closed when it lets others in', { skip: !realFfmpeg && 'no FFmpeg on this system' }, t => {
  const world = windowsWorld(t);
  recording(path.join(world.project, 'Интервью A.mp4'));
  writeFileSync(path.join(world.project, 'acl'), 'open');
  const result = world.run(['prepare', 'Интервью A.mp4']);
  assert.equal(result.status, 0, result.stderr);
  // Non-Latin letters leave as \uXXXX, whatever the console makes of bytes.
  assert.doesNotMatch(result.stdout, /[^\x00-\x7f]/);
  const { sources } = JSON.parse(result.stdout);
  const dir = path.join(world.project, '.laicut', 'sources', sources[0].id);
  assert.ok(readdirSync(dir).some(name => /^Интервью A - Laicut [0-9a-f]{12}\.wav$/.test(name)));
  const state = path.join(world.project, '.laicut');
  assert.deepEqual(world.log().filter(line => line.endsWith(state)), ['asked 0 ' + state, 'asked 1 ' + state]);
  // The second time the folder is closed already.
  writeFileSync(path.join(world.project, 'acl'), 'closed');
  assert.equal(world.run(['prepare', 'Интервью A.mp4']).status, 0);
});

for (const rules of ['stuck', 'foreign', 'exfat']) {
  test('as Windows: when the project folder cannot be kept private, the state lives in the home folder (' + rules + ')', { skip: !realFfmpeg && 'no FFmpeg on this system' }, t => {
    const world = windowsWorld(t);
    recording(path.join(world.project, 'talk.mp4'));
    writeFileSync(path.join(world.project, 'acl'), rules);
    const result = world.run(['prepare', 'talk.mp4']);
    assert.equal(result.status, 0, result.stderr);
    const report = JSON.parse(result.stdout);
    const [id] = readdirSync(path.join(world.home, '.laicut', 'workspaces'));
    assert.match(id, /^[0-9a-f]{24}$/);
    assert.ok(report.guidance.private_files.includes(path.join(world.home, '.laicut', 'workspaces', id)));
    assert.ok(existsSync(path.join(world.home, '.laicut', 'workspaces', id, 'sources', report.sources[0].id)));
    assert.deepEqual(readdirSync(world.project).filter(name => name === '.laicut' && readdirSync(path.join(world.project, name)).length), [], 'nothing private is left in the project folder');
    assert.equal(world.run(['prepare', 'talk.mp4']).status, 0, 'and the next command finds it again');
  });
}

test('as Windows: when the check itself fails the command stops and says so, and nothing moves', { skip: !realFfmpeg && 'no FFmpeg on this system' }, t => {
  const world = windowsWorld(t);
  recording(path.join(world.project, 'talk.mp4'));
  writeFileSync(path.join(world.project, 'acl'), 'fail');
  const result = world.run(['prepare', 'talk.mp4']);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /could not check whether Windows keeps .* to your account alone: the check could not be made \(Windows PowerShell: New-Object : cannot load\)/);
  assert.equal(existsSync(path.join(world.home, '.laicut', 'workspaces')), false);
});

test('as Windows: a login folder that cannot be kept private is never used', { skip: !realFfmpeg && 'no FFmpeg on this system' }, t => {
  const world = windowsWorld(t);
  const ask = () => spawnSync(process.execPath, ['--import', 'data:text/javascript,Object.defineProperty(process,"platform",{value:"win32"})', '--input-type=module', '-e',
    'const { loginDirectory } = await import(process.argv[1]); console.log(await loginDirectory(true));', pathToFileURL(path.join(scripts, 'private-state.mjs')).href],
    { cwd: world.project, encoding: 'utf8', env: { HOME: world.home, USERPROFILE: world.home, SystemRoot: path.join(world.root, 'Windows'), PATH: '/usr/bin:/bin', LAICUT_TEST_LOG: path.join(world.root, 'asked.log') } });
  const fine = ask();
  assert.equal(fine.stdout.trim(), path.join(world.home, '.laicut', 'login'), fine.stderr);
  writeFileSync(path.join(world.home, 'acl'), 'stuck');
  const refused = ask();
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr, /Windows cannot keep this folder to your account alone/);
});

test('as Windows: a very long project path is named before FFmpeg is started', { skip: !realFfmpeg && 'no FFmpeg on this system' }, t => {
  const world = windowsWorld(t);
  const deep = path.join(world.project, 'a'.repeat(80), 'b'.repeat(80));
  mkdirSync(deep, { recursive: true });
  recording(path.join(deep, 'talk.mp4'));
  const result = world.run(['prepare', 'talk.mp4'], { cwd: deep });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /too long for Windows/);
});

// ---- PowerShell itself

const pwsh = process.env.LAICUT_TEST_PWSH;

test('PowerShell: the start line of SKILL.md and guidance.run work with spaces, an apostrophe and Cyrillic', { skip: !pwsh && 'set LAICUT_TEST_PWSH to a PowerShell 7 program' }, t => {
  const root = folder(t);
  const copy = path.join(root, "O'Нил plug in", 'laicut');
  cpSync(plugin, copy, { recursive: true });
  const project = path.join(root, 'Проект два');
  mkdirSync(project);
  const run = line => spawnSync(pwsh, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', line],
    { cwd: project, encoding: 'utf8', timeout: 120000, env: { ...process.env, HOME: path.join(root, 'home'), USERPROFILE: 'C:\\Users\\Нет', DOTNET_SYSTEM_GLOBALIZATION_INVARIANT: '1' } });

  // Since 0.1.3 SKILL.md sends Windows to windows.md before the first command; the start line is there.
  assert.match(readFileSync(path.join(copy, 'skills', 'laicut', 'SKILL.md'), 'utf8'), /\*\*On Windows\*\* \(a trial\) read \[windows\.md\]\(references\/windows\.md\) before the\s+first command/);
  const skill = readFileSync(path.join(copy, 'skills', 'laicut', 'references', 'windows.md'), 'utf8');
  const line = /```powershell\n(.+COMMAND)\n```/.exec(skill)?.[1];
  assert.ok(line, 'windows.md has the PowerShell start line');
  const first = run(line.replace('<folder of SKILL.md>', path.join(copy, 'skills', 'laicut')).replace(/COMMAND$/, 'status'));
  assert.equal(first.status, 0, first.stderr);
  assert.equal(JSON.parse(first.stdout).status, 'no_requests');

  // guidance.run as Windows writes it; only the folder separators are this system's.
  const start = platform.startOfCommand(path.join(copy, 'skills', 'laicut', 'scripts'), { platform: 'win32', env: {}, node: process.execPath }).replaceAll('\\', '/');
  assert.match(start, /O''Нил/);
  const second = run(start + ' status');
  assert.equal(second.status, 0, second.stderr);
  assert.equal(JSON.parse(second.stdout).status, 'no_requests');
});

test('PowerShell: the access-rule script has no syntax error', { skip: !pwsh && 'set LAICUT_TEST_PWSH to a PowerShell 7 program' }, () => {
  const source = readFileSync(path.join(scripts, 'platform.mjs'), 'utf8');
  const script = /const script = `([^`]+)`;/.exec(source)?.[1];
  assert.ok(script?.includes('SetAccessRuleProtection'));
  const check = spawnSync(pwsh, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command',
    '$e = $null; [void][System.Management.Automation.Language.Parser]::ParseInput($env:LAICUT_SCRIPT, [ref]$null, [ref]$e); if ($e.Count) { $e | ForEach-Object { $_.Message }; exit 1 }'],
    { encoding: 'utf8', env: { ...process.env, LAICUT_SCRIPT: script, DOTNET_SYSTEM_GLOBALIZATION_INVARIANT: '1' } });
  assert.equal(check.status, 0, check.stdout + check.stderr);
});

// ---- the Windows builds of Node.js and FFmpeg under Wine

const wine = process.env.LAICUT_TEST_WINE;

test('Wine: Windows Node.js and FFmpeg from the helper folder prepare a recording', { skip: (!wine || !realFfmpeg) && 'set LAICUT_TEST_WINE to a script that runs a Windows program under Wine' }, t => {
  const root = folder(t);
  const project = path.join(root, 'Проект три');
  mkdirSync(project);
  recording(path.join(project, 'Интервью B.mp4'));
  const z = file => 'Z:' + file.replaceAll('/', '\\');
  const node = process.env.LAICUT_TEST_WINE_NODE ?? 'C:\\users\\root\\.laicut\\bin\\node.exe';
  // Under Wine, Node.js cannot write to a pipe of this system, so results go to files.
  const run = (args, env = {}) => {
    const out = path.join(root, 'out.txt'), err = path.join(root, 'err.txt');
    const done = spawnSync('/bin/sh', ['-c', '"$0" "$@" > "$OUT" 2> "$ERR"', wine, node, z(path.join(scripts, 'start.mjs')), ...args],
      { cwd: project, timeout: 300000, env: { ...process.env, OUT: out, ERR: err, ...env } });
    return { status: done.status, stdout: readFileSync(out, 'utf8'), stderr: readFileSync(err, 'utf8') };
  };
  const doctor = run(['doctor']);
  assert.equal(doctor.status, 0, doctor.stderr);
  const report = JSON.parse(doctor.stdout);
  assert.equal(report.local_tools.node.ready && report.local_tools.ffmpeg.ready && report.local_tools.ffprobe.ready, true);
  assert.equal(report.helper.installed, true);
  assert.match(report.guidance.run, /^& '.*node\.exe' '.*\\start\.mjs' COMMAND/);

  const prepared = run(['prepare', 'Интервью B.mp4']);
  assert.equal(prepared.status, 0, prepared.stderr);
  const { sources } = JSON.parse(prepared.stdout);
  assert.match(sources[0].manifest, /^\.laicut\\sources\\sha256-[0-9a-f]{64}\\source\.json$/);
  const dir = path.join(project, '.laicut', 'sources', sources[0].id);
  const manifest = JSON.parse(readFileSync(path.join(dir, 'source.json'), 'utf8'));
  assert.equal(manifest.has_audio && manifest.has_video, true);
  assert.equal(manifest.scenes, 'scenes.json');
  assert.ok(existsSync(path.join(dir, manifest.audio)));
  assert.equal(run(['prepare', 'Интервью B.mp4']).status, 0, 'a second time finds the prepared sound');

  const refused = run(['prepare', 'Интервью B.mp4'], { FAKE_ACL: 'stuck' });
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /Windows cannot keep this folder to your account alone/);
});
