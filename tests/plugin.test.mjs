// Tests of what the plugin adds to the Laicut skill: the launcher, the helper
// folder, the missing-tool messages, the state kept out of Git, and the
// absence of everything that was left out. They run the built plugin in
// dist/laicut from an unrelated folder with a temporary home folder.
//
// "No tools on this computer" is made real with a private mount namespace
// (Linux `unshare -m`), which hides the system's own node, ffmpeg and ffprobe.
// Where that is not allowed, those tests are skipped and say so.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const plugin = process.env.LAICUT_PLUGIN ?? fileURLToPath(new URL('../dist/laicut', import.meta.url));
const scripts = path.join(plugin, 'skills', 'laicut', 'scripts');
const launcher = path.join(scripts, 'laicut.sh');

const systemNode = ['/opt/homebrew/bin/node', '/usr/local/bin/node', '/usr/bin/node'].filter(existsSync);
const systemMedia = ['/usr/local/bin', '/usr/bin', '/bin', '/home/linuxbrew/.linuxbrew/bin', '/opt/homebrew/bin', '/opt/local/bin']
  .flatMap(dir => ['ffmpeg', 'ffprobe'].map(name => path.join(dir, name))).filter(existsSync);
const realFfmpeg = systemMedia.find(file => file.endsWith('/ffmpeg')), realFfprobe = systemMedia.find(file => file.endsWith('/ffprobe'));

const [unshareTool, mountTool] = ['unshare', 'mount'].map(name => ['/usr/bin/', '/bin/', '/usr/sbin/', '/sbin/'].map(dir => dir + name).find(existsSync) ?? name);
const canHide = process.platform === 'linux' &&
  spawnSync(unshareTool, ['-m', '/bin/sh', '-c', mountTool + ' --bind /dev/null /bin/true']).status === 0;

function world(t) {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'laicut-plugin-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, 'home'), project = path.join(root, 'My project');
  mkdirSync(home); mkdirSync(project);
  return { root, home, project };
}

// Run the launcher. `hide` lists files that do not exist for this command.
function laicut({ home, project }, args, { hide = [], PATH = process.env.PATH, script = launcher } = {}) {
  const env = { HOME: home, PATH, LANG: 'C' };
  const options = { cwd: project, env, encoding: 'utf8', timeout: 120000 };
  if (!hide.length) return spawnSync('/bin/sh', [script, ...args], options);
  const cover = hide.map(file => mountTool + ' --bind /dev/null "' + file + '" || exit 97').join('; ');
  return spawnSync(unshareTool, ['-m', '/bin/sh', '-c', cover + '; exec /bin/sh "$@"', 'sh', script, ...args], options);
}

function installHelper({ home }, { mode = 0o700 } = {}) {
  const bin = path.join(home, '.laicut', 'bin');
  mkdirSync(bin, { recursive: true, mode: 0o700 });
  chmodSync(path.join(home, '.laicut'), mode);
  copyFileSync(process.execPath, path.join(bin, 'node'));
  copyFileSync(realpathSync(realFfmpeg), path.join(bin, 'ffmpeg'));
  copyFileSync(realpathSync(realFfprobe), path.join(bin, 'ffprobe'));
  for (const name of ['node', 'ffmpeg', 'ffprobe']) chmodSync(path.join(bin, name), 0o755);
  writeFileSync(path.join(bin, 'helper.json'), JSON.stringify({ name: 'laicut-helper', version: '1.0.0', ffmpeg: '7.1', node: '22.11.0' }));
  return bin;
}

function movie(file) {
  const made = spawnSync(realFfmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=duration=3:size=320x240:rate=25', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=3',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', file], { encoding: 'utf8' });
  assert.equal(made.status, 0, made.stderr);
}

test('the help lists what the plugin has, with the real command, and nothing that was left out', t => {
  const w = world(t);
  const help = laicut(w, ['--help']);
  assert.equal(help.status, 0, help.stderr);
  for (const name of ['doctor', 'install-tools', 'reading-view', 'render', 'selections', 'prepare', 'login', 'intake', 'resume', 'news', 'results', 'open-editor', 'send-draft', 'collect-script', 'originals']) {
    assert.match(help.stdout, new RegExp('^  ' + name + '\\b', 'm'));
  }
  assert.ok(help.stdout.includes('  sh ' + launcher + ' COMMAND'));
  assert.doesNotMatch(help.stdout, /download|reminders|npm|python/i);
  for (const gone of ['download', 'reminders', 'hook']) {
    const refused = laicut(w, [gone, 'x']);
    assert.equal(refused.status, 1);
    assert.match(refused.stderr, /^Laicut: Unknown command\. See --help\.\nNext: Run --help/);
  }
  assert.deepEqual(readdirSync(w.project), [], 'a refused command leaves nothing in the project folder');
});

test('with the system tools and no helper everything is ready', { skip: !realFfmpeg && 'no system FFmpeg here' }, t => {
  const w = world(t);
  const report = JSON.parse(laicut(w, ['doctor']).stdout);
  assert.deepEqual([report.local_tools.node.ready, report.local_tools.ffmpeg.ready, report.local_tools.ffprobe.ready], [true, true, true]);
  assert.equal(report.local_tools.python3, undefined);
  assert.deepEqual(report.helper, { installed: false });
  assert.deepEqual(report.private_folder, { ready: true });
  assert.doesNotMatch(JSON.stringify(report), /laicut\.com\/helper/);
  assert.equal(report.guidance.run, 'sh ' + launcher + ' COMMAND [ARGUMENTS]');
  assert.equal(report.guidance.tell_owner, undefined);
});

test('without Node.js the launcher says one thing, and names no page that does not exist', { skip: !canHide && 'cannot hide the system tools here' }, t => {
  const w = world(t);
  const bare = path.join(w.root, 'bare');
  mkdirSync(bare);
  const refused = laicut(w, ['doctor'], { hide: systemNode, PATH: bare });
  assert.equal(refused.status, 1);
  assert.equal(refused.stdout, '');
  const [first, next, ...rest] = refused.stderr.trim().split('\n');
  assert.match(first, /^Laicut: Node\.js 22 or later was not found/);
  assert.match(next, /^Next: Tell the owner that Node\.js 22 or later and FFmpeg are missing, and ask whether you may install them/);
  assert.ok(!refused.stderr.includes('laicut.com/helper'));
  assert.deepEqual(rest, []);
});

test('a Node.js older than 22 is passed over', { skip: !canHide && 'cannot hide the system tools here' }, t => {
  const w = world(t);
  const old = path.join(w.root, 'old');
  mkdirSync(old);
  writeFileSync(path.join(old, 'node'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  const refused = laicut(w, ['--help'], { hide: systemNode, PATH: old });
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /Node\.js 22 or later was not found/);
});

test('without FFmpeg doctor and prepare ask before anything is installed', { skip: !canHide && 'cannot hide the system tools here' }, t => {
  const w = world(t);
  const result = laicut(w, ['doctor'], { hide: systemMedia });
  assert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.deepEqual([report.local_tools.node.ready, report.local_tools.ffmpeg, report.local_tools.ffprobe], [true, { ready: false }, { ready: false }]);
  assert.match(report.guidance.tell_owner, /FFmpeg.*May I install it/);
  assert.doesNotMatch(JSON.stringify(report), /laicut\.com\/helper/);
  assert.match(report.guidance.next[0].action, /apt install ffmpeg/);
  assert.ok(!report.guidance.next.some(item => item.command), 'Linux has no installer script: nothing to run');

  writeFileSync(path.join(w.project, 'a.mp4'), 'not a movie');
  const refused = laicut(w, ['prepare', 'a.mp4'], { hide: systemMedia });
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /^Laicut: ff(mpeg|probe) was not found on this computer\.\nNext: Tell the owner in one sentence that FFmpeg is missing and ask whether you may install it\./);
});

test('tools that exist only in the helper folder are used, for doctor and for preparing a video',
  { skip: (!canHide || !realFfmpeg) && 'cannot hide the system tools here' }, t => {
    const w = world(t);
    movie(path.join(w.project, 'Интервью A.mp4'));
    const bin = installHelper(w);
    const bare = path.join(w.root, 'bare');
    mkdirSync(bare);
    const hidden = { hide: [...systemNode, ...systemMedia], PATH: bare };

    const result = laicut(w, ['doctor'], hidden);
    assert.equal(result.status, 0, result.stderr);
    const report = JSON.parse(result.stdout);
    assert.deepEqual([report.local_tools.node.ready, report.local_tools.ffmpeg.ready, report.local_tools.ffprobe.ready], [true, true, true]);
    assert.deepEqual(report.helper, { installed: true, version: '1.0.0', ffmpeg: '7.1', node: '22.11.0' });

    const prepared = laicut(w, ['prepare', 'Интервью A.mp4'], hidden);
    assert.equal(prepared.status, 0, prepared.stderr);
    const [source] = JSON.parse(prepared.stdout).sources;
    assert.match(source.id, /^sha256-[0-9a-f]{64}$/);
    const manifest = JSON.parse(readFileSync(path.join(w.project, source.manifest), 'utf8'));
    assert.ok(manifest.duration_s > 2.9 && manifest.duration_s < 3.2, 'the video was measured: ' + manifest.duration_s);
    assert.ok(readdirSync(path.dirname(path.join(w.project, source.manifest))).some(name => name.endsWith('.wav')), 'the sound track was extracted');
    assert.equal(existsSync(path.join(bin, 'node')), true);
  });

test('a helper folder that others can write to is not trusted', { skip: !canHide && 'cannot hide the system tools here' }, t => {
  const w = world(t);
  const bin = installHelper(w);
  chmodSync(bin, 0o777);
  const report = JSON.parse(laicut(w, ['doctor'], { hide: systemMedia }).stdout);
  assert.deepEqual([report.local_tools.ffmpeg.ready, report.helper.installed], [false, false]);
});

test('private state appears in the project folder only, and Git never sees it', { skip: !realFfmpeg && 'no system FFmpeg here' }, t => {
  const w = world(t);
  const git = (...args) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], { cwd: w.project, encoding: 'utf8' });
  assert.equal(git('init', '-q').status, 0);
  writeFileSync(path.join(w.project, 'notes.txt'), 'mine');
  movie(path.join(w.project, 'talk.mp4'));
  assert.equal(laicut(w, ['prepare', 'talk.mp4']).status, 0);
  assert.equal(readFileSync(path.join(w.project, '.laicut', '.gitignore'), 'utf8').split('\n')[1], '*');
  assert.equal(git('status', '--porcelain', '--untracked-files=all').stdout, '?? notes.txt\n?? talk.mp4\n');
  // The owner's own choice is kept.
  writeFileSync(path.join(w.project, '.laicut', '.gitignore'), '# mine\n');
  assert.equal(laicut(w, ['status']).status, 0);
  assert.equal(readFileSync(path.join(w.project, '.laicut', '.gitignore'), 'utf8'), '# mine\n');
  assert.equal(existsSync(path.join(w.home, '.laicut')), false, 'nothing is written to the home folder before a login');
});

test('news in a folder where nothing was sent says so, and the start.mjs way in gives the same answers', t => {
  const w = world(t);
  const news = laicut(w, ['news']);
  assert.equal(news.status, 0, news.stderr);
  const report = JSON.parse(news.stdout);
  assert.equal(report.status, 'nothing_new');
  assert.deepEqual(report.projects, []);
  const direct = spawnSync(process.execPath, [path.join(scripts, 'start.mjs'), 'news'], { cwd: w.project, env: { HOME: w.home, PATH: process.env.PATH }, encoding: 'utf8' });
  assert.equal(direct.status, 0, direct.stderr);
  assert.deepEqual(JSON.parse(direct.stdout), report);
});

test('the plugin works from a folder with spaces and quotes in its name, and prints a command that a shell accepts', t => {
  const w = world(t);
  const odd = path.join(w.root, "Claude's plugins (v1)", 'laicut');
  cpSync(plugin, odd, { recursive: true });
  const script = path.join(odd, 'skills', 'laicut', 'scripts', 'laicut.sh');
  const first = laicut(w, ['status'], { script });
  assert.equal(first.status, 0, first.stderr);
  const run = JSON.parse(first.stdout).guidance.run;
  const again = spawnSync('/bin/sh', ['-c', run.replace(' COMMAND [ARGUMENTS]', ' status')], { cwd: w.project, env: { HOME: w.home, PATH: process.env.PATH }, encoding: 'utf8' });
  assert.equal(again.status, 0, again.stderr);
  assert.equal(JSON.parse(again.stdout).status, 'no_requests');
});

test('guidance never names a command that the plugin does not have', async t => {
  const w = world(t);
  const known = new Set(laicut(w, ['--help']).stdout.split('\n').map(line => /^  ([a-z-]+)/.exec(line)?.[1]).filter(Boolean));
  const { guide, guideError } = await import(path.join(scripts, 'skill-guide.mjs'));
  const project = '22222222-2222-4222-8222-222222222222', other = '11111111-1111-4111-8111-111111111111';
  const selection = project + '/' + other + '/' + 'a'.repeat(64);
  const draft = 'https://www.laicut.com/editor/' + project + '?draft=' + other;
  const samples = [
    ['doctor', { local_tools: { ffmpeg: { ready: false }, ffprobe: { ready: false } } }],
    ['login', { status: 'logged_in', owner_label: 'owner@example.com' }],
    ['open-editor', { project_id: project, draft_id: other, editor_url: draft }],
    ['send-draft', { project_id: project, draft_id: other, editor_url: draft }],
    ['collect-script', { project_id: project, selection, cloud_render: { status: 'pending' } }],
    ['select-script', { project_id: project, selection }],
    ['originals', { project_id: project, selection, all_ready: true, sources: [{ name: 'A', status: 'ready' }] }],
    ['originals', { project_id: project, all_ready: false, sources: [{ name: 'A', status: 'not_found', laicut_has: 'original' }] }],
  ];
  for (const [command, result] of samples) {
    const guidance = guide(command, result);
    const text = JSON.stringify(guidance);
    assert.doesNotMatch(text, /youtube|yt-dlp|reminder|python|npm |laicut\.com\/helper/i, command);
    for (const item of guidance.next) if (item.command) assert.ok(known.has(item.command), command + ' names ' + item.command);
  }
  // The render on the computer is back, with the source's own guidance.
  assert.equal(guide('collect-script', samples[4][1]).next[0].command, 'originals');
  assert.equal(guide('originals', samples[6][1]).next.at(-1).command, 'render');
  assert.match(guide('render', { ok: true }).next[0].action, /Tell the owner where the file is/);
  assert.equal(guide('download', { status: 'downloaded', file: 'a.mp4' }), null);
  assert.equal(guide('reminders', { status: 'on' }), null);

  // In Cowork the helper cannot help, and nobody is sent to it.
  const cowork = guide('doctor', samples[0][1], { shortCommands: true });
  assert.doesNotMatch(cowork.tell_owner, /helper/);
  assert.match(cowork.tell_owner, /Claude Code/);
  assert.match(guideError('prepare', new Error('ffmpeg was not found on this computer.')), /ask whether you may install it/);
});

test('the finished plugin holds no trace of what was left out, and the zip is the plugin', () => {
  const leftovers = /npm run|npm create|\bnpx\b|yt-dlp|reminders|python3|laicut\.com\/helper/i;
  const files = readdirSync(plugin, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile()).map(entry => path.join(entry.parentPath, entry.name));
  for (const file of files.filter(file => !/install-tools\.|icon\.png$|LICENSE$|NOTICE$/.test(file))) assert.doesNotMatch(readFileSync(file, 'utf8'), leftovers, file);
  assert.ok(!existsSync(path.join(plugin, 'bin')), 'a top-level bin/ stops claude.ai from installing the plugin');
  const manifest = JSON.parse(readFileSync(path.join(plugin, '.claude-plugin', 'plugin.json'), 'utf8'));
  assert.deepEqual([manifest.name, manifest.author.name, manifest.license, manifest.version, manifest.repository], ['laicut', 'Laicut', 'Apache-2.0', '0.1.5', 'https://github.com/altynpony/lai']);
  assert.match(manifest.description, /evidence layer for agentic video production/);
  for (const name of ['LICENSE', 'NOTICE', '.claude-plugin/icon.png']) assert.ok(existsSync(path.join(plugin, name)), name);
  assert.match(readFileSync(path.join(plugin, 'LICENSE'), 'utf8'), /Apache License\s+Version 2\.0/);
  const skill = readFileSync(path.join(plugin, 'skills', 'laicut', 'SKILL.md'), 'utf8');
  assert.match(skill, /^---\nname: laicut\ndescription: .+\n---\n/);
  assert.ok(skill.includes('sh "${CLAUDE_SKILL_DIR}/scripts/laicut.sh" COMMAND'));
  const zip = path.join(plugin, '..', 'laicut-plugin.zip');
  if (!existsSync(zip)) return; // a copy in a repository has no zip beside it
  const listed = spawnSync('unzip', ['-Z1', zip], { encoding: 'utf8' }).stdout.trim().split('\n').filter(name => !name.endsWith('/')).sort();
  assert.deepEqual(listed, files.map(file => 'laicut/' + path.relative(plugin, file).split(path.sep).join('/')).sort());
});

// The installer is started by the very node that it may have to replace.
test('FFmpeg is missing and the command runs on the Node.js of ~/.laicut/bin: install-tools repairs it in one go, then doctor is ready',
  { skip: (!canHide || !realFfmpeg) && 'cannot hide the system tools here' }, t => {
    const w = world(t);
    const bin = installHelper(w);
    for (const name of ['ffmpeg', 'ffprobe']) rmSync(path.join(bin, name));
    // An installation made by the installer keeps the licence text of Node.js; without it the installer fetches Node.js again for the text.
    mkdirSync(path.join(w.home, '.laicut', 'helper', 'licenses'), { recursive: true });
    writeFileSync(path.join(w.home, '.laicut', 'helper', 'licenses', 'Node-LICENSE.txt'), 'licence text\n');
    // The installer is the real install-tools.sh of this plugin. As in the helper's own tests on Linux, two things
    // in it are changed and nothing else: the pins of the downloads (programs for a Mac do not start here, so the
    // "downloads" are this system's FFmpeg and ffprobe in the packing the script expects, and the Node.js that is
    // running is pinned as the right one), and the PATH line, so that uname, sw_vers, sysctl, id and curl answer as a Mac.
    const copy = path.join(w.root, 'plugin');
    cpSync(plugin, copy, { recursive: true });
    const script = path.join(copy, 'skills', 'laicut', 'scripts', 'laicut.sh');
    const installer = path.join(copy, 'skills', 'laicut', 'scripts', 'install-tools.sh');
    const real = readFileSync(installer, 'utf8');
    const sum = file => createHash('sha256').update(readFileSync(file)).digest('hex');
    const net = path.join(w.root, 'net'), fake = path.join(w.root, 'fake'), packed = path.join(w.root, 'packed');
    for (const directory of [net, fake, packed]) mkdirSync(directory);
    const version = /^ffmpeg version (\S+)/.exec(spawnSync(realFfmpeg, ['-hide_banner', '-version'], { encoding: 'utf8' }).stdout)[1];
    const pins = { NODE_VERSION: process.version.slice(1), NODE_BIN_SHA_arm64: sum(path.join(bin, 'node')), FFMPEG_VERSION: version };
    const urlOf = name => new RegExp('^' + name + '=(https://\\S+)$', 'm').exec(real)[1];
    for (const [tool, from] of [['ffmpeg', realFfmpeg], ['ffprobe', realFfprobe]]) {
      copyFileSync(realpathSync(from), path.join(packed, tool));
      chmodSync(path.join(packed, tool), 0o755);
      const zip = path.join(net, urlOf(tool.toUpperCase() + '_URL_arm64').replace(/^https:\/\//, '').replaceAll('/', '_'));
      assert.equal(spawnSync('zip', ['-q', '-j', zip, path.join(packed, tool)]).status, 0);
      renameSync(zip + (existsSync(zip + '.zip') ? '.zip' : ''), zip);
      pins[tool.toUpperCase() + '_SHA_arm64'] = sum(zip);
      pins[tool.toUpperCase() + '_BIN_SHA_arm64'] = sum(path.join(packed, tool));
    }
    let changed = real, lines = 0;
    for (const [name, value] of Object.entries(pins)) changed = changed.replace(new RegExp('^' + name + '=.*$', 'm'), () => { lines += 1; return name + '=' + value; });
    changed = changed.replace(/^PATH=\/usr\/bin:\/bin:\/usr\/sbin:\/sbin$/m, () => { lines += 1; return 'PATH=' + fake + ':/usr/bin:/bin'; });
    assert.equal(lines, 8, 'seven pins and the PATH line were changed');
    assert.equal(changed.split('\n').filter((line, at) => line !== real.split('\n')[at]).length, 8, 'and no other line of the real script');
    writeFileSync(installer, changed);
    const stand = { uname: 'case "$1" in -s) echo Darwin ;; -m) echo arm64 ;; esac', sw_vers: 'echo 15.2', sysctl: 'echo 1', id: 'echo 501',
      curl: 'out=; url=; while [ $# -gt 0 ]; do case "$1" in --output) out=$2; shift ;; https://*) url=$1 ;; esac; shift; done\n' +
        'echo "$url" >> "' + net + '/requests.log"\ncp "' + net + '/$(echo "$url" | sed \'s|^https://||; s|/|_|g\')" "$out"' };
    for (const [name, body] of Object.entries(stand)) writeFileSync(path.join(fake, name), '#!/bin/sh\n' + body + '\n', { mode: 0o755 });
    const bare = path.join(w.root, 'bare');
    mkdirSync(bare);
    const asDarwin = path.join(w.root, 'darwin.mjs');
    writeFileSync(asDarwin, "Object.defineProperty(process, 'platform', { value: 'darwin' });\n");
    const asMac = (args) => {
      const cover = [...systemNode, ...systemMedia].map(file => mountTool + ' --bind /dev/null "' + file + '" || exit 97').join('; ');
      return spawnSync(unshareTool, ['-m', '/bin/sh', '-c', cover + '; exec /bin/sh "$@"', 'sh', script, ...args], { cwd: w.project, encoding: 'utf8', timeout: 120000,
        env: { HOME: w.home, PATH: bare, LANG: 'C', NODE_OPTIONS: '--import=' + asDarwin } });
    };
    const before = JSON.parse(asMac(['doctor']).stdout);
    assert.deepEqual([before.local_tools.node.ready, before.local_tools.ffmpeg.ready], [true, false]);
    assert.equal(before.can_install.command, 'install-tools');
    assert.match(before.guidance.tell_owner, /Shall I\?$/);
    const done = asMac(['install-tools']);
    assert.equal(done.status, 0, done.stderr);
    const result = JSON.parse(done.stdout);
    assert.equal(result.status, 'installed', JSON.stringify(result));
    assert.match(result.installer_said, /Installed in .+\.laicut\/bin: Node\.js [\d.]+, FFmpeg /);
    // What the real script did: it left the running Node.js alone, asked the network for FFmpeg and ffprobe only,
    // and installed the media program that lies beside it in the plugin, with its description.
    assert.deepEqual(readFileSync(path.join(net, 'requests.log'), 'utf8').trim().split('\n').map(url => path.basename(url)), ['ffmpeg.zip', 'ffprobe.zip']);
    assert.equal(sum(path.join(bin, 'node')), pins.NODE_BIN_SHA_arm64);
    const helper = path.join(w.home, '.laicut', 'helper');
    assert.equal(sum(path.join(helper, 'media.mjs')), sum(path.join(plugin, 'skills', 'laicut', 'scripts', 'media.mjs')));
    assert.equal(sum(path.join(helper, 'FORMAT.md')), sum(path.join(plugin, 'skills', 'laicut', 'scripts', 'FORMAT.md')));
    assert.ok(existsSync(path.join(bin, 'laicut-media')) && existsSync(path.join(helper, 'laicut-helper.sh')));
    assert.equal(JSON.parse(readFileSync(path.join(bin, 'helper.json'), 'utf8')).node, process.version.slice(1));
    assert.equal(result.guidance.next[0].command, 'doctor');
    const after = JSON.parse(asMac(['doctor']).stdout);
    assert.deepEqual([after.local_tools.node.ready, after.local_tools.ffmpeg.ready, after.local_tools.ffprobe.ready], [true, true, true]);
    assert.equal(after.guidance.tell_owner, undefined);
  });
