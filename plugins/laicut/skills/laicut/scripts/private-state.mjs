import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { chmodSync, constants, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, rmdirSync, writeFileSync } from 'node:fs';
import { link, lstat, mkdir, open, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { couldNotCheck, ownerOnly, steadyRename as rename, windows, windowsFolderProblem } from './platform.mjs';

export const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const owned = (info, target) => (!process.getuid || info.uid === process.getuid()) && ownerOnly(info, target);

// Claude's Cowork runs commands in a small Linux machine. It ends every command
// after a few minutes, forgets its home folder, and mounts the owner's folder in
// a way that allows neither hard links nor, by default, deleting.
export const shortCommands = () => process.platform === 'linux' && homedir().startsWith('/sessions/');

// Remove a temporary file or folder. Where deleting is not allowed it stays:
// it is private, and the work it belonged to is already done or refused.
export async function discard(target) {
  try { await rm(target, { recursive: true, force: true }); }
  catch (error) { if (!['EPERM', 'EACCES', 'ENOTEMPTY'].includes(error.code)) throw error; }
}

// Give a finished file its final name without ever replacing another one.
export async function publish(temp, destination) {
  try { await link(temp, destination); return; }
  catch (error) { if (!['EXDEV', 'EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EISDIR'].includes(error.code)) throw error; }
  try { await lstat(destination); } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    await rename(temp, destination);
    return;
  }
  throw Object.assign(new Error('The destination exists.'), { code: 'EEXIST' });
}

// ---- where the private state of a project folder lives
//
// In the project folder, as `.laicut`, when that folder can be kept to the
// owner alone. A disk without access rights cannot do that: exFAT and FAT32
// on external drives, many network drives, a Windows drive without access
// rules. Then the same state lives in the home folder, under
// `.laicut/workspaces/<id of the project folder's path>`. Cowork keeps the
// state in the connected folder, as before: its home folder is not kept.

const notPrivate = 'Local project state requires private, owner-only directories.';

// Can this folder, which is ours to make, be kept to the owner alone? A folder
// that was only made to find out is removed again.
function canBePrivate(dir, keep) {
  let made = false;
  try { mkdirSync(dir, { mode: 0o700 }); made = true; }
  catch (error) { if (error.code !== 'EEXIST') return false; }
  let fine = false, unknown = null;
  try {
    let info = lstatSync(dir);
    if (info.isDirectory() && (!process.getuid || info.uid === process.getuid())) {
      if (windows) {
        const problem = windowsFolderProblem(dir);
        // "Nobody could find out" is not "the disk cannot do it": stop and say so, instead of moving the state quietly.
        if (problem?.startsWith(couldNotCheck)) unknown = problem;
        fine = problem === null;
      }
      else {
        if (info.mode & 0o077) { try { chmodSync(dir, 0o700); } catch { /* not ours to change */ } info = lstatSync(dir); }
        fine = (info.mode & 0o077) === 0;
      }
    }
  } catch { fine = false; }
  if (made && !(fine && keep)) { try { rmdirSync(dir); } catch { /* it stays, empty */ } }
  if (unknown) throw new Error('Laicut could not check whether Windows keeps ' + dir + ' to your account alone: ' + unknown + '. Nothing was written. Run the command again; if it says the same, tell the owner these words.');
  return fine;
}

// Decided once per project folder and command.
const states = new Map();

/** The folder that holds the private state of the current project folder. */
export function stateDirectory(create = false) {
  let state = states.get(process.cwd());
  if (!state || (create && (state.undecided || (!state.outside && !existsSync(state.dir))))) {
    const inProject = path.join(process.cwd(), '.laicut');
    if (shortCommands() || canBePrivate(inProject, create)) state = { dir: inProject, outside: false };
    else {
      // The state is found by an id that travels with the folder, not by the
      // folder's path: a drive that gets another letter or name keeps its
      // state, and another drive with the same name does not get it.
      const project = realpathSync(process.cwd()), places = path.join(homedir(), '.laicut', 'workspaces');
      const idFile = path.join(project, workspaceFile);
      let id = workspaceId(idFile), note = null, undecided = false;
      if (id && !existsSync(path.join(places, id))) note = 'unknown';
      if (!id && create) {
        id = randomBytes(12).toString('hex');
        note = 'new';
        try {
          writeFileSync(idFile, JSON.stringify({ laicut_workspace: id, note: 'Laicut keeps the private files of this folder on the computer, under this id. It is not a secret. Keep this file with the folder.' }) + '\n', { flag: 'wx' });
        } catch (error) {
          id = error.code === 'EEXIST' ? workspaceId(idFile) : null;
          // A disk that cannot be written to: the path is all there is.
          if (!id) { id = createHash('sha256').update(windows ? project.toLowerCase() : project).digest('hex').slice(0, 24); note = 'by_path'; }
        }
      }
      // Nothing was kept for this folder yet, and nothing is being kept now.
      if (!id) { id = '0'.repeat(24); note = 'new'; undecided = true; }
      state = { dir: path.join(places, id), outside: true, project, note, undecided };
    }
    states.set(process.cwd(), state);
  }
  if (create && state.outside && !state.made) {
    // The same rule as everywhere: each folder on the way is the owner's alone.
    let dir = homedir();
    for (const name of ['.laicut', 'workspaces', path.basename(state.dir)]) {
      dir = path.join(dir, name);
      try { mkdirSync(dir, { mode: 0o700 }); } catch (error) { if (error.code !== 'EEXIST') throw error; }
      const info = lstatSync(dir);
      if (!info.isDirectory() || !owned(info, dir)) throw new Error(notPrivate + ' Not private: ' + dir);
    }
    // For a person who looks into the home folder: which project this is.
    try { writeFileSync(path.join(state.dir, 'workspace.json'), JSON.stringify({ project_folder: state.project }) + '\n', { flag: 'wx', mode: 0o600 }); }
    catch (error) { if (error.code !== 'EEXIST') throw error; }
    state.made = true;
  }
  return state.dir;
}

/** The small file in a project folder on a disk without access rights. It names the state folder; it is not a secret. */
export const workspaceFile = '.laicut-workspace';
function workspaceId(file) {
  try { const id = JSON.parse(readFileSync(file, 'utf8')).laicut_workspace; return typeof id === 'string' && /^[0-9a-f]{24}$/.test(id) && !/^0+$/.test(id) ? id : null; }
  catch { return null; }
}
/** 'new' (first use of this folder here), 'unknown' (its id is not known on this computer), 'by_path', or null. */
export const stateNote = () => states.get(process.cwd())?.note ?? null;

// The recordings that were analysed from this computer, by the fingerprint of
// the original: so that nobody pays twice for the same recording without
// knowing it. Kept with the login; in Cowork, in the project folder.
const analysedDirectory = create => privateDirectory(shortCommands() ? ['analysed'] : ['.laicut', 'analysed'], create, shortCommands() ? undefined : homedir());
export async function analysedBefore(sha256) {
  if (!/^[0-9a-f]{64}$/.test(String(sha256))) return null;
  try { return JSON.parse(await readFile(path.join(await analysedDirectory(false), sha256 + '.json'), 'utf8')); }
  catch { return null; }
}
export async function noteAnalysed(sha256, value) {
  if (!/^[0-9a-f]{64}$/.test(String(sha256))) return;
  try { await writeFile(path.join(await analysedDirectory(true), sha256 + '.json'), JSON.stringify(value) + '\n', { flag: 'wx', mode: 0o600 }); }
  catch (error) { if (error.code !== 'EEXIST') throw error; }
}
/** Laicut no longer holds this project: its recordings are no longer "analysed before". */
export async function forgetAnalysed(project) {
  try {
    const dir = await analysedDirectory(false);
    for (const name of await readdir(dir)) {
      if (!/^[0-9a-f]{64}\.json$/.test(name)) continue;
      try { if (JSON.parse(await readFile(path.join(dir, name), 'utf8'))?.project_id === project) await rm(path.join(dir, name), { force: true }); } catch { /* not ours to judge */ }
    }
  } catch { /* nothing was noted */ }
}

/** The state folder when it is not in the project folder, or null. Decides nothing by itself. */
export const stateOutsideProject = () => { const state = states.get(process.cwd()); return state?.outside ? state.dir : null; };

async function privateDirectory(components, create, root) {
  let dir = root ?? stateDirectory(create);
  // The project's own `.laicut` is made here; a state folder in the home folder is made above.
  if (root === undefined && create && !stateOutsideProject()) {
    try { await mkdir(dir, { mode: 0o700 }); } catch (error) { if (error.code !== 'EEXIST') throw error; }
  }
  if (root === undefined) {
    const info = await lstat(dir);
    if (!info.isDirectory() || !owned(info, dir)) throw new Error(notPrivate + ' Not private: ' + dir);
  }
  for (const component of components) {
    dir = path.join(dir, component);
    if (create) {
      try { await mkdir(dir, { mode: 0o700 }); } catch (error) { if (error.code !== 'EEXIST') throw error; }
    }
    const info = await lstat(dir);
    if (!info.isDirectory() || !owned(info, dir)) throw new Error(notPrivate + ' Not private: ' + dir);
  }
  return dir;
}

export async function projectDirectory(projectId, child, create = false) {
  if (typeof projectId !== 'string' || !uuid.test(projectId) ||
      !['bindings', 'scripts', 'connection', 'transcripts', 'reprocess', 'events', 'drafts'].includes(child)) throw new Error('Invalid project or record type.');
  return privateDirectory(['projects', projectId.toLowerCase(), child], create);
}

// One login per computer. Where the home folder is not kept, the workspace holds it.
export async function loginDirectory(create = false) {
  return privateDirectory(['.laicut', 'login'], create, shortCommands() ? process.cwd() : homedir());
}

// The access key of a project is kept like the login: once per computer, in
// the home folder. A project folder that is copied to somebody else then
// carries no key. In Cowork, and for a key saved by an earlier version, the
// place is the project's `connection` folder.
export async function keyDirectory(projectId, create = false) {
  if (typeof projectId !== 'string' || !uuid.test(projectId)) throw new Error('Invalid project or record type.');
  if (shortCommands()) return projectDirectory(projectId, 'connection', create);
  return privateDirectory(['.laicut', 'keys', projectId.toLowerCase()], create, homedir());
}

/** Delete the project keys kept on this computer: all in the home folder, and old ones in this project folder. */
export async function forgetKeys() {
  let removed = 0;
  const { readdir, unlink } = await import('node:fs/promises');
  const each = async (dir, file) => {
    let names;
    try { names = await readdir(dir); } catch (error) { if (['ENOENT', 'ENOTDIR'].includes(error.code)) return; throw error; }
    for (const name of names.filter(name => uuid.test(name))) {
      try { await unlink(path.join(dir, name, ...file)); removed++; } catch (error) { if (!['ENOENT', 'ENOTDIR'].includes(error.code)) throw error; }
    }
  };
  if (!shortCommands()) await each(path.join(homedir(), '.laicut', 'keys'), ['token']);
  await each(path.join(stateDirectory(), 'projects'), ['connection', 'token']);
  return removed;
}

export async function intakeDirectory(id, create = false) {
  if (id !== undefined && (typeof id !== 'string' || !uuid.test(id))) throw new Error('Invalid intake ID.');
  return privateDirectory(id === undefined ? ['intakes'] : ['intakes', id.toLowerCase()], create);
}

// The owner's project folder may be a Git repository. Private state never belongs in it.
// Git's own list of this copy (.git/info/exclude) is not shared and changes no file of the owner. One line is
// appended to it as bytes; what is there is never read as text and never rewritten, so lines in another encoding
// stay as they are. Nothing is written through a symbolic link. Only a folder that is itself the top of an
// ordinary repository is covered: in a subfolder of one, a worktree or a submodule, .git is elsewhere and nothing
// is touched; the README says so.
export async function keepStateOutOfGit(root = process.cwd()) {
  try {
    const line = Buffer.from('/' + workspaceFile), info = path.join(root, '.git', 'info'), exclude = path.join(info, 'exclude');
    const real = file => { const stat = lstatSync(file); return !stat.isSymbolicLink() && stat; };
    if (existsSync(path.join(root, workspaceFile)) && real(path.join(root, '.git'))?.isDirectory() && real(info)?.isDirectory()) {
      let now = Buffer.alloc(0), there = false;
      try { there = real(exclude); if (there === false) throw Object.assign(new Error('a link'), { code: 'ELOOP' }); if (!there.isFile()) throw Object.assign(new Error('not a file'), { code: 'ELOOP' }); now = readFileSync(exclude); }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
      // Is the line there already, as a whole line?
      let listed = false;
      for (let at = now.indexOf(line); at >= 0 && !listed; at = now.indexOf(line, at + 1)) {
        const before = at === 0 || now[at - 1] === 0x0a, after = now[at + line.length];
        listed = before && (after === undefined || after === 0x0a || after === 0x0d);
      }
      if (!listed) {
        const { openSync, writeSync, closeSync, constants: flags } = await import('node:fs');
        const handle = openSync(exclude, flags.O_WRONLY | flags.O_APPEND | flags.O_CREAT | (flags.O_NOFOLLOW ?? 0), 0o644);
        try { writeSync(handle, Buffer.concat([Buffer.from(now.length && now[now.length - 1] !== 0x0a ? '\n' : ''), line, Buffer.from('\n')])); } finally { closeSync(handle); }
      }
    }
  } catch { /* not the top of an ordinary Git folder, a link, or it cannot be written */ }
  try {
    const dir = path.join(root, '.laicut');
    if (!(await lstat(dir)).isDirectory()) return;
    const handle = await open(path.join(dir, '.gitignore'), 'wx', 0o600);
    try { await handle.writeFile('# Private Laicut state of this folder. Keep it out of Git.\n*\n'); } finally { await handle.close(); }
  } catch { /* It is there already, there is no state yet, or the folder cannot be written. */ }
}

export async function readPrivateFile(filename, limit) {
  const handle = await open(filename, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await handle.stat();
    if (!info.isFile() || !owned(info, filename) || info.size > limit) throw new Error('Expected a bounded, owner-only project record.');
    const data = Buffer.alloc(info.size);
    let offset = 0;
    while (offset < data.length) {
      const { bytesRead } = await handle.read(data, offset, data.length - offset, offset);
      if (!bytesRead) throw new Error('Private project record changed during reading.');
      offset += bytesRead;
    }
    if ((await handle.stat()).size !== info.size) throw new Error('Private project record changed during reading.');
    return data;
  } finally { await handle.close(); }
}

export async function replacePrivate(dir, filename, bytes) {
  if (!/^[a-z0-9_-]+\.json$/.test(filename)) throw new Error('Invalid local record name.');
  const temp = path.join(dir, '.' + randomUUID());
  const handle = await open(temp, 'wx', 0o600);
  try {
    try { await handle.writeFile(bytes); await handle.sync(); } finally { await handle.close(); }
    await rename(temp, path.join(dir, filename));
  } finally { await discard(temp); }
}

export async function writeImmutable(dir, filename, bytes) {
  if (!/^[a-z0-9_-]+\.json$/.test(filename)) throw new Error('Invalid local record name.');
  const temp = path.join(dir, '.' + randomUUID());
  const destination = path.join(dir, filename);
  const handle = await open(temp, 'wx', 0o600);
  try {
    try { await handle.writeFile(bytes); await handle.sync(); } finally { await handle.close(); }
    try {
      await publish(temp, destination);
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      const prior = await readPrivateFile(destination, bytes.length);
      if (!prior.equals(bytes)) throw new Error('A different private record already exists for this identity.');
    }
  } finally { await discard(temp); }
  return destination;
}
