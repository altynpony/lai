import { execFileSync, spawnSync } from 'node:child_process';
import { accessSync, constants, lstatSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { shortCommands } from './private-state.mjs';
import { couldNotCheck, ownerWrites, windows, windowsChildEnv, windowsFolderProblem } from './platform.mjs';

// Where Node.js and FFmpeg come from when this computer has none.
//   'installer': a script that ships with this plugin downloads them, after the owner said yes.
//   'page': the owner downloads the Laicut helper from its page.
export const toolsFrom = 'installer';
export const helperUrl = '';

const scriptsDirectory = path.dirname(fileURLToPath(import.meta.url));

/** The installer for this system: its file, the command that runs it, and what to tell the owner. Null where there is none. */
export function toolsInstaller(platform = process.platform, env = process.env) {
  if (toolsFrom !== 'installer' || shortCommands() || !['darwin', 'win32'].includes(platform)) return null;
  if (platform === 'darwin') {
    const file = path.join(scriptsDirectory, 'install-tools.sh');
    return { file, program: '/bin/sh', arguments: [file, 'install'], size: process.arch === 'arm64' ? 'about 112 MB' : 'about 124 MB', disk: process.arch === 'arm64' ? 'about 257 MB' : 'about 319 MB', from: 'nodejs.org and ffmpeg.martin-riedl.de',
      shown: "sh '" + file.replaceAll("'", "'\\''") + "' install" };
  }
  const file = path.join(scriptsDirectory, 'install-tools.ps1');
  const program = path.join(env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  return { file, program, arguments: ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'RemoteSigned', '-File', file, 'install'],
    size: 'about 210 MB', disk: 'about 298 MB', from: 'nodejs.org and github.com (the gyan.dev build of FFmpeg)',
    shown: 'powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File "' + file + '" install' };
}

// The other way, for an owner who already uses a package manager.
export const packageManagerHint = windows
  ? 'If they already use winget, "winget install Gyan.FFmpeg" does the same, and Claude has to be closed and opened again after it'
  : process.platform === 'darwin' ? 'If they already use Homebrew, "brew install ffmpeg" does the same'
    : 'The package manager of this system has it, for example "sudo apt install ffmpeg"';

/** What to say to the owner when FFmpeg is missing, in the first person. */
export function missingToolAsk() {
  const installer = toolsInstaller();
  if (installer) {
    return 'To prepare your recordings I need two free programs on this computer, Node.js and FFmpeg. I can install them into the folder .laicut in your home folder: a download of ' +
      installer.size + ' from ' + installer.from + ', ' + installer.disk + ' on the disk. Nothing outside that folder changes. Shall I?';
  }
  if (helperUrl) return 'To prepare the sound of your recordings on this computer I need a small free program, FFmpeg. Please download the Laicut helper from ' + helperUrl + ' and install it, then tell me.';
  return 'To prepare the sound of your recordings on this computer I need a free program, FFmpeg, and it is not installed. May I install it with the package manager of this system?';
}

// What the agent does about a missing program. In Cowork nothing can be
// installed for good: commands run in another machine than the owner's computer.
export function missingToolNext() {
  if (shortCommands()) {
    return 'This Cowork machine has no FFmpeg, and nothing installed here stays. Tell the owner that preparing a recording from their computer works in Claude Code, or that they can upload the video on the Laicut website. See references/cowork.md.';
  }
  const installer = toolsInstaller();
  if (installer) {
    return 'Tell the owner in one or two plain sentences that Laicut needs two free programs, Node.js and FFmpeg, and that you can install them into the folder .laicut in their home folder: a download of ' +
      installer.size + ' from ' + installer.from + ', ' + installer.disk + ' on the disk, nothing outside that folder changes. Ask for a yes. Only after the yes, run install-tools with the longest time limit your host allows (10 minutes) or in the background, because the download takes minutes; then doctor, then the same command again. ' +
      packageManagerHint + '; ask before you run that too.';
  }
  if (helperUrl) return 'Tell the owner in one sentence to download the Laicut helper from ' + helperUrl + ' and install it. ' + packageManagerHint + '; ask before you run it. Then run the same command again.';
  return 'Tell the owner in one sentence that FFmpeg is missing and ask whether you may install it. ' + packageManagerHint + '. Then run doctor and the same command again.';
}

/** Run the installer that ships with the plugin. Only after the owner said yes. */
export function installTools() {
  const installer = toolsInstaller();
  if (!installer) throw new Error('This plugin installs no programs on this system.');
  // Windows PowerShell 5.1 must not get the module folders of PowerShell 7.
  const done = spawnSync(installer.program, installer.arguments, { cwd: neutralDirectory(), env: windows ? windowsChildEnv() : process.env, encoding: 'utf8', timeout: 30 * 60_000,
    maxBuffer: 4 * 1024 * 1024, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  const said = ((done.stdout ?? '') + (done.stderr ?? '')).replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, ' ').trim();
  // Windows marks a file that came from the internet, and then refuses to run it. That is the owner's to lift, not ours.
  const marked = windows && done.status !== 0 && /not digitally signed|cannot be loaded|UnauthorizedAccess|PSSecurityException/i.test(said);
  return { status: done.status === 0 ? 'installed' : 'failed', ...(marked ? { blocked_by_windows: true } : {}),
    installer_said: said.slice(-1500) || (done.error ? 'The installer could not be started.' : '') };
}

// The Laicut helper installs its programs here, for this user only.
export const helperDirectory = () => path.join(homedir(), '.laicut', 'bin');

// The helper's folder counts only while nobody else can write to it.
function helperDirectories() {
  try {
    for (const dir of [path.dirname(helperDirectory()), helperDirectory()]) {
      const info = lstatSync(dir);
      if (!info.isDirectory() || !ownerWrites(info, dir)) return [];
    }
    return [helperDirectory()];
  } catch { return []; }
}

/**
 * The helper's programs are there, but its folder is not used: why, or null. `checked` is false when the
 * folder's access rules could not be read at all, which says nothing against the folder.
 */
export function helperSetAside() {
  const bin = helperDirectory(), home = path.dirname(bin);
  try { if (helperDirectories().length || !statSync(path.join(bin, windows ? 'ffmpeg.exe' : 'ffmpeg')).isFile()) return null; } catch { return null; }
  if (!windows) return { folder: home, checked: true, problem: 'other accounts can write to it, or it belongs to another account' };
  let problem = null;
  for (const dir of [home, bin]) { try { problem ??= lstatSync(dir).isSymbolicLink() ? 'it is a link' : windowsFolderProblem(home); } catch (error) { problem ??= couldNotCheck + ' (' + (error.code ?? 'it cannot be read') + ')'; } }
  problem ??= couldNotCheck;
  return { folder: home, checked: !problem.startsWith(couldNotCheck), problem };
}

/** What the installed helper says about itself, or null. */
export function installedHelper() {
  if (!helperDirectories().length) return null;
  try {
    const value = JSON.parse(readFileSync(path.join(helperDirectory(), 'helper.json'), 'utf8').slice(0, 4096));
    const text = key => typeof value?.[key] === 'string' ? value[key].replace(/[^\w .+-]/g, ' ').slice(0, 60) : undefined;
    return value?.name === 'laicut-helper' ? { version: text('version'), ffmpeg: text('ffmpeg'), node: text('node') } : null;
  } catch { return null; }
}

// Media subprocesses never use a folder of the project they work in: the
// helper's folder first, then the places where the system or a package
// manager installs programs. The same holds when they start their own
// subprocesses.
export function systemDirectories(platform = process.platform, env = process.env) {
  if (platform === 'darwin') return ['/opt/homebrew/bin', '/usr/local/bin', '/opt/local/bin', '/usr/bin', '/bin'];
  if (platform !== 'win32') return ['/usr/local/bin', '/usr/bin', '/bin', '/home/linuxbrew/.linuxbrew/bin'];
  const join = path.win32.join, places = [];
  // winget, Chocolatey and Scoop, where their folders are known.
  if (env.LOCALAPPDATA) {
    const winget = join(env.LOCALAPPDATA, 'Microsoft', 'WinGet');
    places.push(join(winget, 'Links'));
    // Without the right to make links, winget leaves FFmpeg in its own folder.
    try {
      for (const pack of readdirSync(join(winget, 'Packages')).filter(name => /^Gyan\.FFmpeg/i.test(name)).sort()) {
        for (const build of readdirSync(join(winget, 'Packages', pack)).sort().reverse()) places.push(join(winget, 'Packages', pack, build, 'bin'));
      }
    } catch { /* winget has installed nothing here */ }
  }
  places.push(join(env.ProgramData || 'C:\\ProgramData', 'chocolatey', 'bin'));
  if (env.USERPROFILE) places.push(join(env.USERPROFILE, 'scoop', 'shims'));
  return places.filter(place => path.win32.isAbsolute(place));
}

const directories = () => [...helperDirectories(), ...systemDirectories()];
const supported = new Set(['ffmpeg', 'ffprobe']);

// A folder that exists everywhere and belongs to no project.
export const neutralDirectory = () => windows ? (process.env.SystemRoot || 'C:\\Windows') : '/';

export function mediaToolEnv() {
  const env = { PATH: directories().join(path.delimiter), LANG: 'C', LC_ALL: 'C' };
  if (!windows) return env;
  // A Windows program does not start without the folder of the system itself.
  const root = process.env.SystemRoot || 'C:\\Windows';
  return { ...env, PATH: [env.PATH, path.join(root, 'System32')].filter(Boolean).join(path.delimiter), SystemRoot: root };
}

export function findMediaTool(name) {
  if (!supported.has(name)) throw new Error('Unknown media tool.');
  if (!['darwin', 'linux', 'win32'].includes(process.platform)) {
    throw new Error('Local media processing requires macOS, Linux or Windows. The hosted Editor is also available.');
  }
  for (const directory of directories()) {
    try {
      const executable = realpathSync(path.join(directory, windows ? name + '.exe' : name));
      if (!statSync(executable).isFile()) continue;
      accessSync(executable, constants.X_OK);
      return executable;
    } catch (error) {
      if (!['ENOENT', 'EACCES', 'ENOTDIR', 'ELOOP', 'EPERM'].includes(error.code)) throw error;
    }
  }
  throw new Error(`${name} was not found on this computer.`);
}

// How this build reads an open file. Builds before 6.0 have no fd protocol; on
// Linux they read the same open file through /dev/fd. Neither way lets a
// recording name another file: references inside it stay switched off.
// Windows has no /dev/fd, so there the fd protocol is the only way.
const inputs = new Map();
export function mediaInput(executable) {
  if (!inputs.has(executable)) {
    const listed = execFileSync(executable, ['-hide_banner', '-protocols'], { cwd: neutralDirectory(), env: mediaToolEnv(), encoding: 'utf8',
      timeout: 10000, maxBuffer: 1024 * 1024, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    inputs.set(executable, /^\s*fd\s*$/m.test(listed.split('Output:')[0]) ? { protocol: 'fd', url: 'fd:' }
      : process.platform === 'linux' ? { protocol: 'file', url: '/dev/fd/0' } : null);
  }
  return inputs.get(executable);
}
