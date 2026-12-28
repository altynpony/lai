// What differs between macOS or Linux and Windows, in one place.
//
// On macOS and Linux a private file is one that only its owner can read: the
// permission bits say so. Windows has no such bits. There a folder is private
// when its access rules let in nobody but the current account, the system and
// the administrators of the computer, and when one of those owns it. Laicut
// keeps everything private under a folder named `.laicut`, so that folder is
// checked, once per command, and its contents inherit its rules.

import { execFileSync } from 'node:child_process';
import { lstatSync } from 'node:fs';
import { lstat, rename } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

export const windows = process.platform === 'win32';

// ---- private folders on Windows

// The accounts that may be let in: the system and the administrators, who can
// read everything on the computer anyway, and the two placeholders that stand
// for "whoever owns this".
const systemAccounts = new Set(['SY', 'S-1-5-18', 'BA', 'S-1-5-32-544']);
const ownerPlaceholders = new Set(['OW', 'S-1-3-4', 'CO', 'S-1-3-0']);

/**
 * Read a security description as Windows writes it (SDDL), for example
 * `O:S-1-5-21-1-2-3-1001D:PAI(A;OICI;FA;;;SY)(A;OICI;FA;;;S-1-5-21-1-2-3-1001)`.
 * Returns the reason why the folder is not private, or null when it is.
 */
export function windowsPrivacyProblem(sddl, account) {
  if (typeof account !== 'string' || !/^S-1-\d+(-\d+)+$/.test(account)) return 'the current account is unknown';
  // Windows writes the built-in Administrator account by a short name.
  const text = String(sddl ?? '').trim().replace(/([:;])LA(?=[)GDS]|$)/g, (all, before) => account.endsWith('-500') ? before + account : all);
  const owner = /^O:([A-Z]{2}|S-1-[\d-]+?)(?=[GDS]:|$)/.exec(text)?.[1];
  if (!owner) return 'its owner is unknown';
  if (owner !== account && !systemAccounts.has(owner)) return 'another account owns it';
  const rules = /D:([A-Z]*)((?:\([^)]*\))*)/.exec(text);
  if (!rules) return 'it has no access rules';
  const entries = rules[2].match(/\([^)]*\)/g) ?? [];
  if (!entries.length) return 'it has no access rules';
  let mine = false;
  for (const entry of entries) {
    const fields = entry.slice(1, -1).split(';');
    if (fields.length !== 6) return 'it has an access rule that cannot be read';
    const [kind, , , , , who] = fields;
    if (kind === 'D') continue; // A rule that keeps somebody out.
    if (kind !== 'A') return 'it has an access rule that cannot be read';
    if (who === account) mine = true;
    else if (!systemAccounts.has(who) && !ownerPlaceholders.has(who)) return 'other accounts can open it';
  }
  return mine || owner === account ? null : 'the current account is not let in';
}

// One fixed script. The folder comes in an environment variable, never in the
// command line. It prints the account, then the security description; when the
// folder is the account's own and others are let in, it first closes it.
const script = `
$ErrorActionPreference = 'Stop'
$p = $env:LAICUT_PRIVATE_FOLDER
$me = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$dir = [System.IO.DirectoryInfo]::new($p)
$parts = [System.Security.AccessControl.AccessControlSections]'Owner,Access'
function Describe { $dir.GetAccessControl($parts).GetSecurityDescriptorSddlForm($parts) }
$format = ''
try { $format = [System.IO.DriveInfo]::new($dir.Root.FullName).DriveFormat } catch { }
$before = ''
try { $before = Describe } catch { $before = 'UNREADABLE' }
$after = $before
if ($env:LAICUT_PRIVATE_CLOSE -eq '1') {
  $rules = [System.Security.AccessControl.DirectorySecurity]::new()
  $rules.SetAccessRuleProtection($true, $false)
  foreach ($sid in @($me, 'S-1-5-18', 'S-1-5-32-544')) {
    $who = [System.Security.Principal.SecurityIdentifier]::new($sid)
    $rules.AddAccessRule([System.Security.AccessControl.FileSystemAccessRule]::new($who,
      [System.Security.AccessControl.FileSystemRights]::FullControl,
      [System.Security.AccessControl.InheritanceFlags]'ContainerInherit,ObjectInherit',
      [System.Security.AccessControl.PropagationFlags]::None,
      [System.Security.AccessControl.AccessControlType]::Allow))
  }
  $dir.SetAccessControl($rules)
  $after = Describe
}
[Console]::Out.Write($me + "|" + $before + "|" + $after + "|" + $format)
`;

// PowerShell 7 hands its own module folders to every program it starts.
// Windows PowerShell 5.1 then loads modules that are not its own and fails.
// The script above calls .NET only, and the child gets no PSModulePath.
export function windowsChildEnv(env = process.env) {
  return Object.fromEntries(Object.entries(env).filter(([name]) => name.toLowerCase() !== 'psmodulepath'));
}

function askWindows(folder, close) {
  const root = process.env.SystemRoot || 'C:\\Windows';
  const output = execFileSync(path.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
    { env: { ...windowsChildEnv(), LAICUT_PRIVATE_FOLDER: folder, LAICUT_PRIVATE_CLOSE: close ? '1' : '0' },
    encoding: 'utf8', timeout: 60000, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 1024 * 1024 });
  const [account, before, after, format] = output.trim().split('|');
  if (!account || after === undefined) throw new Error('Windows PowerShell gave no answer');
  return { account, before, after, format };
}

// Tests put their own reader of access rules here.
let ask = askWindows;
export function setWindowsAccessReader(reader) { ask = reader ?? askWindows; checked.clear(); }

const checked = new Map();

/** The `.laicut` folder that a path lies in, or null. */
export function stateFolderOf(target, paths = path) {
  let current = paths.resolve(target);
  for (;;) {
    if (paths.basename(current).toLowerCase() === '.laicut') return current;
    const parent = paths.dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}

// Two different things: the disk cannot do it, and nobody could find out.
export const noAccessRules = 'the disk has no access rules';
export const couldNotCheck = 'the check could not be made';

/**
 * Why Windows cannot keep this `.laicut` folder to the current account, or
 * null when it can. A folder of the account's own that lets others in is
 * closed first: that is what creating it with owner-only rights does elsewhere.
 */
export function windowsFolderProblem(folder) {
  const key = folder.toLowerCase();
  if (checked.has(key)) return checked.get(key);
  let problem;
  const info = lstatSync(folder);
  if (!info.isDirectory() || info.isSymbolicLink()) problem = 'it is not a plain folder';
  else {
    try {
      let { account, after, format } = ask(folder, false);
      // A disk in exFAT or FAT has no access rules at all: nothing there can be closed.
      if (format && !/^(NTFS|ReFS)$/i.test(format)) problem = noAccessRules + ' (' + format + ')';
      else if (after === 'UNREADABLE') problem = couldNotCheck + ' (its access rules could not be read)';
      else {
        problem = windowsPrivacyProblem(after, account);
        if (problem === 'other accounts can open it') {
          ({ account, after } = ask(folder, true));
          problem = windowsPrivacyProblem(after, account);
        }
      }
    } catch (error) {
      const said = String(error?.stderr ?? '').replace(/\s+/g, ' ').trim().slice(0, 200) || (error?.code === 'ETIMEDOUT' ? 'no answer in a minute' : String(error?.message ?? '').split('\n')[0].slice(0, 200));
      problem = couldNotCheck + ' (Windows PowerShell: ' + said + ')';
    }
  }
  checked.set(key, problem);
  return problem;
}

export const windowsPrivacyMessage = (folder, problem) =>
  'Windows cannot keep this folder to your account alone (' + problem + '): ' + folder +
  ' . Laicut keeps your sign-in and your recordings\' data there. Work in a folder on a disk of this computer that has access rules (NTFS), ' +
  'not on a memory stick, a network drive or a folder that belongs to another account.';

/**
 * True when only the owner can read what `info` describes. `target` is the
 * path that `info` was read from. On Windows the answer comes from the
 * `.laicut` folder the path lies in; a path outside such a folder, or behind a
 * link, is never private.
 */
export function ownerOnly(info, target) {
  if (!windows) return (Number(info.mode) & 0o077) === 0;
  const folder = stateFolderOf(target);
  if (!folder) return false;
  const problem = windowsFolderProblem(folder);
  if (problem) throw new Error(windowsPrivacyMessage(folder, problem));
  // Windows cannot refuse a link while opening a file, so links are looked for here.
  if (lstatSync(target).isSymbolicLink()) return false;
  return true;
}

/** True when nobody but the owner, the system and the administrators can change this folder. */
export function ownerWrites(info, folder) {
  if (!windows) return (!process.getuid || info.uid === process.getuid()) && (Number(info.mode) & 0o022) === 0;
  const state = stateFolderOf(folder);
  return Boolean(state) && windowsFolderProblem(state) === null && !lstatSync(folder).isSymbolicLink();
}

// ---- files

// On Windows a virus scanner or an indexer may hold a new file for a moment,
// and a folder that is already there answers "not permitted" instead of "exists".
export async function steadyRename(from, to) {
  for (let attempt = 0; ; attempt++) {
    try { return await rename(from, to); }
    catch (error) {
      if (!windows || !['EPERM', 'EACCES', 'EBUSY'].includes(error.code)) throw error;
      let taken = false;
      try { taken = (await lstat(to)).isDirectory(); } catch { /* nothing is there */ }
      if (taken) throw Object.assign(error, { code: 'EEXIST' });
      if (attempt >= 6) throw error;
      await sleep(40 * 2 ** attempt);
    }
  }
}

// A console of Windows may read the output in another alphabet than it was
// written in. Plain letters arrive whole in every one of them.
export const portableJson = text => windows ? text.replace(/[\u0080-\uffff]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0')) : text;

// Folder names that Windows keeps for devices. A folder of results may travel
// between computers, so they are avoided everywhere.
export const safeFolderName = name => /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(\.|$)/i.test(name) ? 'Recording ' + name : name;

// ---- how a command is started

/** The start of a Laicut command for the shell this process was started from. */
export function startOfCommand(scripts, { platform = process.platform, env = process.env, node = process.execPath } = {}) {
  const paths = platform === 'win32' ? path.win32 : path.posix;
  if (platform !== 'win32') {
    const launcher = paths.join(scripts, 'laicut.sh');
    return 'sh ' + (/^[\w@%+=:,./-]+$/.test(launcher) ? launcher : "'" + launcher.replaceAll("'", "'\\''") + "'");
  }
  // Git Bash sets MSYSTEM. Everything else on Windows is taken for PowerShell.
  if (env.MSYSTEM) return "sh '" + paths.join(scripts, 'laicut.sh').replaceAll('\\', '/').replaceAll("'", "'\\''") + "'";
  const quoted = text => "'" + text.replaceAll("'", "''") + "'";
  return '& ' + quoted(node) + ' ' + quoted(paths.join(scripts, 'start.mjs'));
}
