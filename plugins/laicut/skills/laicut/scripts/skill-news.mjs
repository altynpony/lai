// What Laicut finished for the work started in this folder, for the start of a chat.
import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { stateDirectory, uuid } from './private-state.mjs';
import { events, openJobs } from './skill-events.mjs';
import { recordingNames } from './skill-audio.mjs';

const day = 86400_000;

async function projects() {
  try { return (await readdir(path.join(stateDirectory(), 'projects'))).filter(name => uuid.test(name)).sort(); }
  catch (error) { if (error.code === 'ENOENT') return []; throw error; }
}

/** What happened to the work started here since the owner last heard of it. */
export async function news({ now = Date.now() } = {}) {
  const found = [];
  for (const project of await projects()) {
    // Without an unreported job there is nothing to ask Laicut about.
    if (!(await openJobs(project, now - 14 * day)).length) continue;
    const { pending, events: done, attention } = await events(project);
    found.push({ project_id: project, recordings: await recordingNames(project), finished: done, attention,
      working: pending.filter(item => !['draft_selection', 'cloud_render', 'local_render'].includes(item.kind)) });
  }
  const some = key => found.some(item => item[key].length);
  return { status: some('finished') ? 'finished' : some('attention') ? 'attention' : some('working') ? 'working' : 'nothing_new', projects: found };
}
