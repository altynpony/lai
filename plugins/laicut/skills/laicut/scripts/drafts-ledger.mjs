// What a returning owner asks about: which versions were sent, which one they
// chose, and whether its video was made. A small list per project, kept with
// the rest of the private state. It holds titles, dates and paths, no keys.
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { projectDirectory } from './private-state.mjs';

async function load(project, create = false) {
  let dir;
  try { dir = await projectDirectory(project, 'drafts', create); } catch (error) { if (error.code === 'ENOENT') return { dir: null, list: [] }; throw error; }
  try { return { dir, list: JSON.parse(await readFile(path.join(dir, 'drafts.json'), 'utf8')) }; }
  catch { return { dir, list: [] }; }
}
// A list that cannot be kept must never fail the command it belongs to.
async function change(project, edit) {
  try {
    const { dir, list } = await load(project, true);
    edit(list);
    await writeFile(path.join(dir, 'drafts.json'), JSON.stringify(list.slice(-200), null, 2), { mode: 0o600 });
  } catch { /* the list is a convenience */ }
}
const today = () => new Date().toISOString().slice(0, 10);

export const noteDraft = (project, entry) => change(project, list => { list.push({ ...entry, sent: today(), chosen: false, video: null }); });
export const noteChosen = (project, draftId, selection, name) => change(project, list => {
  const entry = list.find(item => item.draft_id === draftId);
  if (entry) Object.assign(entry, { chosen: true, selection, ...(name ? { script_name: name } : {}) });
});
export const noteVideo = (project, key, file) => change(project, list => {
  const entry = list.find(item => item.selection === key || item.draft_id === key);
  if (entry) entry[item_field(entry, key)] = file;
});
const item_field = (entry, key) => entry.selection === key ? 'video' : 'preview';
/** Keep the plan exactly as it was sent, beside the list. Returns its path, or null when it could not be kept. */
export async function keepPlan(project, draftId, file) {
  try {
    const { replacePrivate } = await import('./private-state.mjs');
    const dir = await projectDirectory(project, 'drafts', true), name = 'plan_' + String(draftId).toLowerCase() + '.json';
    await replacePrivate(dir, name, await readFile(file));
    return path.join(dir, name);
  } catch { return null; }
}
export async function draftsOf(project) {
  try { return (await load(project)).list.map(({ selection, ...rest }) => rest); } catch { return []; }
}
