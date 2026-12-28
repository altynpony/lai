import { createHash } from 'node:crypto'
import { spawn } from 'node:child_process'
import { constants } from 'node:fs'
import {
  lstat, mkdir, mkdtemp, open, readdir, realpath, stat, unlink, writeFile,
} from 'node:fs/promises'
import { ownerOnly, steadyRename as rename, windows } from './platform.mjs'
import { tmpdir } from 'node:os'
import { extname, join, relative, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { findMediaTool, mediaInput, mediaToolEnv } from './media-tools.mjs'
import { firstAtOrAfter, indexName, openFrameIndex, sourceTime, writeFrameIndex } from './frame-index.mjs'
import { inspectPreparedWav, isPreparedAudioName, makePreparedAudioName } from './prepared-audio.mjs'
import { discard, publish, readPrivateFile, stateDirectory, writeImmutable } from './private-state.mjs'

const formats = new Map(Object.entries({
  '.mp4': 'mov', '.mov': 'mov', '.m4v': 'mov', '.m4a': 'mov',
  '.mkv': 'matroska', '.webm': 'matroska',
  '.wav': 'wav', '.mp3': 'mp3', '.flac': 'flac', '.ogg': 'ogg', '.opus': 'ogg',
}))
const maximumSeconds = 24 * 3600
const maximumBoundaries = 50000
const maximumImages = 16
const maximumImageBytes = 64 * 1024
const boundedScale = edge => `scale=w='max(2,2*trunc(min(${edge},${edge}*dar)/2))':h='max(2,2*trunc(min(${edge},${edge}/dar)/2))'`

async function privateDirectory(path) {
  try {
    await mkdir(path, { mode: 0o700 })
  } catch (error) {
    if (error.code !== 'EEXIST') throw error
  }
  await checkDirectory(path)
}

async function checkDirectory(path) {
  const info = await lstat(path)
  if (!info.isDirectory() || info.isSymbolicLink() || !ownerOnly(info, path) ||
      (process.getuid && info.uid !== process.getuid())) {
    throw new Error('The Laicut private directory must be an owner-only directory.')
  }
}

function sameFile(left, right) {
  return ['dev', 'ino', 'size', 'mtimeNs', 'ctimeNs'].every(key => left[key] === right[key])
}

async function openSource(path, expected) {
  const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW)
  try {
    const info = await file.stat({ bigint: true })
    if (!info.isFile() || (expected && !sameFile(info, expected))) {
      throw new Error('The selected original changed or is not a regular file.')
    }
    return { file, info }
  } catch (error) {
    await file.close()
    throw error
  }
}

async function identify(path) {
  const original = await realpath(resolve(path))
  const format = formats.get(extname(original).toLowerCase())
  if (!format) throw new Error('Unsupported local media extension. Laicut takes these kinds of file: ' + [...formats.keys()].join(' ') + ' .')
  const { file, info } = await openSource(original)
  try {
    const hash = createHash('sha256')
    for await (const block of file.createReadStream({ autoClose: false })) hash.update(block)
    if (!sameFile(info, await file.stat({ bigint: true }))) {
      throw new Error('The original changed during preparation.')
    }
    return { original, format, info, sha256: hash.digest('hex') }
  } finally {
    await file.close()
  }
}

// Feed a regular seekable descriptor. Demuxers cannot resolve a URL, a sibling
// file or a playlist. Filenames never enter FFmpeg arguments or filter strings.
async function media(tool, source, cwd, head, tail, readOutput) {
  const executable = findMediaTool(tool)
  const reader = mediaInput(executable)
  if (!reader) throw new Error(`This ${tool} cannot read an open file. Install version 6 or later.`)
  if (windows && cwd.length > 200) throw new Error('The name of this folder with all the folders above it is too long for Windows. Move the project to a folder with a shorter path, for example C:\\Projects\\Name.')
  const { file } = await openSource(source.original, source.info)
  try {
    const input = ['-protocol_whitelist', reader.protocol, '-format_whitelist', source.format, '-f', source.format]
    if (source.format === 'mov') input.push('-enable_drefs', '0', '-use_absolute_path', '0')
    input.push('-i', reader.url)
    const child = spawn(executable, ['-hide_banner', '-loglevel', 'error', ...head, ...input, ...tail], {
      cwd, env: mediaToolEnv(), shell: false, windowsHide: true, stdio: [file.fd, 'pipe', 'ignore'],
      timeout: 12 * 3600 * 1000, killSignal: 'SIGKILL',
    })
    const completion = new Promise((accept, reject) => {
      child.once('error', () => reject(new Error(`Could not start ${tool}.`)))
      child.once('close', code => code === 0 ? accept() : reject(new Error(
        `${tool} failed on the selected local media.`,
      )))
    })
    try {
      const [, result] = await Promise.all([completion, readOutput(child.stdout)])
      return result
    } catch (error) {
      child.kill('SIGKILL')
      await completion.catch(() => {})
      throw error
    }
  } finally {
    await file.close()
  }
}

async function smallOutput(stream) {
  let length = 0
  const buffers = []
  for await (const buffer of stream) {
    length += buffer.length
    if (length > 256 * 1024) throw new Error('Unexpectedly large media probe output.')
    buffers.push(buffer)
  }
  return Buffer.concat(buffers).toString('utf8')
}

function seconds(value) {
  if (value === undefined || value === null || value === '') return null
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : null
}

async function probe(source, work) {
  const result = JSON.parse(await media('ffprobe', source, work, [], [
    '-show_entries', 'format=duration,start_time:stream=index,codec_type,start_time,time_base,width,height,avg_frame_rate:stream_disposition=attached_pic:stream_side_data=rotation',
    '-of', 'json',
  ], smallOutput))
  const duration = seconds(result.format?.duration)
  if (!(duration > 0 && duration <= maximumSeconds)) throw new Error('Expected media with a known duration of up to 24 hours.')
  const streams = result.streams ?? []
  const video = streams.find(s => s.codec_type === 'video' && !s.disposition?.attached_pic)
  const audio = streams.find(s => s.codec_type === 'audio')
  if (!audio && !video) throw new Error('No usable audio or video stream.')
  const start = seconds(result.format.start_time) ?? 0
  // As the driver of the render reads it: a quarter turn swaps width and height.
  const turn = (video?.side_data_list ?? []).map(item => Number(item?.rotation)).find(Number.isFinite)
  const quarter = Number.isFinite(turn) && [90, 270].includes(((Math.round(turn) % 360) + 360) % 360)
  return {
    video, audio,
    metadata: {
      duration_s: duration, format_start_s: start,
      has_audio: Boolean(audio), has_video: Boolean(video),
      audio_offset_s: audio ? (seconds(audio.start_time) ?? start) - start : null,
      video_offset_s: video ? (seconds(video.start_time) ?? start) - start : null,
      width: (quarter ? video?.height : video?.width) ?? null, height: (quarter ? video?.width : video?.height) ?? null, fps: video?.avg_frame_rate ?? null,
    },
  }
}

async function audioDerivative(source, work, facts) {
  if (!facts.audio) return null
  const name = makePreparedAudioName(source.original)
  // Preserve stream start offsets on the common source clock, including a
  // delayed first packet and footage continuing after the last audio sample.
  const duration = facts.metadata.duration_s
  const samples = Math.round(duration * 16000)
  await media('ffmpeg', source, work, ['-nostdin', '-n', '-copyts', '-start_at_zero'], [
    '-map', `0:${facts.audio.index}`, '-map_metadata', '-1', '-map_chapters', '-1',
    '-t', String(duration), '-af', `aresample=16000:async=1:min_comp=0.001:min_hard_comp=0.001:first_pts=0,apad=whole_len=${samples}`,
    '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', '-f', 'wav', 'analysis.wav',
  ], smallOutput)
  await rename(join(work, 'analysis.wav'), join(work, name))
  await privateArtifact(join(work, name), { seal: true })
  return name
}

async function sceneDerivatives(source, work, facts) {
  if (!facts.video) return null
  if (mediaInput(findMediaTool('ffmpeg')).protocol !== 'fd') throw new Error('This FFmpeg is too old to list scenes. Install version 6 or later.')
  const video = facts.video
  const [num, den] = String(video.time_base).split('/').map(Number)
  if (![num, den].every(n => Number.isInteger(n) && n > 0 && n <= 2147483647)) throw new Error('Unknown original video stream time base.')
  const measured = await media('ffprobe', source, work, [], [
    '-select_streams', String(video.index), '-show_frames', '-show_entries', 'frame=pts', '-of', 'compact=p=1:nk=0',
  ], stream => writeFrameIndex(work, stream))
  const clock = { stream_index: video.index, time_base_num: num, time_base_den: den,
    source_start_us: Math.round(facts.metadata.format_start_s * 1e6), frame_count: measured.frame_count }
  const index = await openFrameIndex(work, clock.frame_count, measured.index_sha256)
  const duration = facts.metadata.duration_s
  let scenes
  try {
    const boundaries = [{ frame: 0, time: 0, score: 100, pts: await index.ptsAt(0) }]
    await media('ffmpeg', source, work, ['-nostdin', '-n', '-copyts'], [
      '-map', `0:${video.index}`, '-an', '-sn', '-dn', '-vf',
      `settb=${num}/${den},scale=320:-2,scdet=threshold=8,metadata=print:key=lavfi.scd.score:file=-`,
      '-fps_mode', 'passthrough', '-f', 'null', '-',
    ], async stream => {
      let count = 0, pts
      for await (const line of createInterface({ input: stream })) {
        if (line.startsWith('frame:')) {
          const m = /^frame:(\d+)\s+pts:(-?\d+)(?:\s|$)/.exec(line)
          if (!m || Number(m[1]) !== count || count >= clock.frame_count || Number(m[2]) !== await index.ptsAt(count)) {
            throw new Error('Scene detection did not preserve original presentation frames.')
          }
          pts = Number(m[2])
          count++
        } else if (line.startsWith('lavfi.scd.score=')) {
          const score = Number(line.slice('lavfi.scd.score='.length))
          if (!(score >= 8)) continue
          const time = sourceTime(pts, clock)
          if (time < 1 || time >= duration) continue
          const prior = boundaries.at(-1), entry = { frame: count - 1, pts, time, score }
          if (time >= prior.time + 1) boundaries.push(entry)
          else if (time > prior.time && score > prior.score) boundaries[boundaries.length - 1] = entry
          if (boundaries.length > maximumBoundaries) throw new Error('Scene count exceeds the local preparation limit.')
        }
      }
      if (count !== clock.frame_count) throw new Error('Scene detection missed original presentation frames.')
    })
    scenes = []
    for (const [i, current] of boundaries.entries()) {
      const next = boundaries[i + 1]
      const end = next?.time ?? duration, endFrame = next?.frame ?? clock.frame_count
      // Choose a decoded ordinal inside the shot, independent of frame rate.
      const frame = current.frame + Math.min(3, Math.floor((endFrame - current.frame - 1) / 2))
      const pts = await index.ptsAt(frame)
      const occurrence = frame && await index.ptsAt(frame - 1) === pts ? frame - await firstAtOrAfter(index, 0, frame, pts) : 0
      const time = sourceTime(pts, clock)
      if (time < current.time - 0.000001 || time > end + 0.000001) throw new Error('Source picture falls outside the audio clock.')
      scenes.push({ scene_id: 'scene_' + (i + 1), start: current.time, end, start_frame: current.frame,
        end_frame: endFrame, start_pts: current.pts, end_pts: next?.pts ?? null,
        keyframe_frame: frame, keyframe_pts: pts, keyframe_occurrence: occurrence, keyframe_time: time,
        confidence: Math.min(1, current.score / 16), keyframe: null, keyframe_sha256: null, description: null, tags: [] })
    }
  } finally { await index.close() }
  const count = Math.min(maximumImages, scenes.length)
  for (let i = 0; i < count; i++) {
    const position = count === 1 ? 0 : Math.round(i * (scenes.length - 1) / (count - 1))
    const scene = scenes[position]
    scene.keyframe = await extractFrame(source, work, clock, scene)
    const bytes = await readPrivateFile(join(work, scene.keyframe), maximumImageBytes)
    scene.keyframe_sha256 = createHash('sha256').update(bytes).digest('hex')
  }
  const name = 'scenes.json'
  await writeJson(join(work, name), { version: 4, source_duration_s: duration, frame_clock: clock,
    index_sha256: measured.index_sha256, file_identity: fileIdentity(source.info),
    parameters: { detector: 'ffmpeg_scdet_local', score_floor: 8, min_shot_s: 1, max_keyframes: maximumImages }, scenes })
  return name
}

function shotStem(scene) {
  return 'shot-' + String(Number(scene.scene_id.slice(6))).padStart(5, '0') + '-frame-' + String(scene.keyframe_frame).padStart(8, '0')
}

// Seek to an earlier random-access point; select the exact native PTS and
// its ordinal among equal timestamps. Both image candidates share the same
// decoded, resized RGB pixels. Never infer a frame number from a frame rate.
async function extractFrame(source, work, clock, scene) {
  const stem = shotStem(scene), png = stem + '.png', jpg = stem + '.jpg'
  const head = ['-nostdin', '-n', '-copyts']
  const time = scene.keyframe_pts * clock.time_base_num / clock.time_base_den
  if (time > clock.source_start_us / 1e6 + 2) head.push('-seek_timestamp', '1', '-ss', String(time - 2), '-noaccurate_seek')
  for (const [edge, quality] of [[480, 8], [480, 20], [240, 31]]) {
    const chain = `[0:${clock.stream_index}]settb=${clock.time_base_num}/${clock.time_base_den},` +
      `select='gte(pts,${scene.keyframe_pts})',select='eq(n,${scene.keyframe_occurrence})',` +
      'metadata=add:key=laicut.frame:value=selected,metadata=print:key=laicut.frame:file=-,' +
      boundedScale(edge) + ',setsar=1,format=rgb24,split=2[png][jpg]'
    const imageOutput = (label, codec, args, name) => ['-map', label, '-map_metadata', '-1', '-map_chapters', '-1',
      '-an', '-sn', '-dn', '-frames:v', '1', '-fps_mode', 'passthrough', '-c:v', codec, '-threads', '1',
      ...args, '-f', 'image2', '-update', '1', name]
    const proof = await media('ffmpeg', source, work, head, ['-filter_complex_threads', '1', '-filter_complex', chain,
      ...imageOutput('[png]', 'png', ['-compression_level', '6'], png),
      ...imageOutput('[jpg]', 'mjpeg', ['-q:v', String(quality)], jpg),
    ], smallOutput)
    const pts = /^frame:0\s+pts:(-?\d+)\s/m.exec(proof)
    if (!pts || Number(pts[1]) !== scene.keyframe_pts) throw new Error('Could not recover the exact original frame.')
    const pngSize = (await stat(join(work, png))).size, jpgSize = (await stat(join(work, jpg))).size
    if (Math.min(pngSize, jpgSize) <= maximumImageBytes && Math.min(pngSize, jpgSize) > 0) {
      const winner = pngSize <= jpgSize ? png : jpg
      await unlink(join(work, winner === png ? jpg : png))
      await privateArtifact(join(work, winner), { seal: true })
      return winner
    }
    await unlink(join(work, png))
    await unlink(join(work, jpg))
  }
  throw new Error('The exact frame exceeds the image transfer limit.')
}

function fileIdentity(info) {
  return ['dev', 'ino', 'size', 'mtimeNs', 'ctimeNs'].map(key => String(info[key]))
}

function writeJson(path, value) {
  return writeFile(path, JSON.stringify(value, null, 2) + '\n', { mode: 0o600, flag: 'wx' })
}

// Only internally generated paths enter this function. Inspect and read the
// same descriptor; in particular, never expose a symlink as an uploadable file.
async function privateArtifact(path, { seal = false, jsonLimit = 0 } = {}) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const info = await file.stat()
    if (!info.isFile() || info.nlink !== 1 || info.size < 1 ||
        (process.getuid && info.uid !== process.getuid())) {
      throw new Error('Invalid private source artifact.')
    }
    if (seal) await file.chmod(0o600)
    else if (!ownerOnly(info, path)) throw new Error('Source artifacts must have owner-only permissions.')
    if (jsonLimit) {
      if (info.size > jsonLimit) throw new Error('Private source metadata exceeds its size limit.')
      const bytes = Buffer.alloc(info.size)
      let offset = 0
      while (offset < bytes.length) {
        const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset)
        if (!bytesRead) throw new Error('Private source metadata changed while reading.')
        offset += bytesRead
      }
      if ((await file.stat()).size !== info.size) throw new Error('Private source metadata changed while reading.')
      return JSON.parse(bytes.toString('utf8'))
    }
  } finally {
    await file.close()
  }
}

async function alreadyPrepared(finalPath, source, id) {
  try {
    await lstat(finalPath)
  } catch (error) {
    if (error.code === 'ENOENT') return false
    throw error
  }
  await checkDirectory(finalPath)
  const existing = await privateArtifact(join(finalPath, 'source.json'), { jsonLimit: 64 * 1024 })
  // The fingerprint is the identity. The same file may have been moved or copied since.
  if (existing.schema_version !== 1 || existing.id !== id || existing.sha256 !== source.sha256) {
    throw new Error('This private record belongs to a different original.')
  }
  if (typeof existing.has_audio !== 'boolean' || typeof existing.has_video !== 'boolean' ||
      (existing.has_audio ? typeof existing.audio !== 'string' || !isPreparedAudioName(existing.audio) : existing.audio !== null) ||
      (existing.scenes !== null && (!existing.has_video || !['scenes.json', 'verified-scenes-v4/scenes.json'].includes(existing.scenes))) ||
      (existing.has_video && existing.scenes === null && existing.scene_analysis_pending !== true)) {
    throw new Error('The private source derivatives are incomplete.')
  }
  if (existing.has_audio) await privateArtifact(join(finalPath, existing.audio))
  if (existing.scenes) {
    const sceneDir = existing.scenes === 'scenes.json' ? finalPath : join(finalPath, 'verified-scenes-v4')
    await checkDirectory(sceneDir)
    const { scenes, version } = await privateArtifact(join(sceneDir, 'scenes.json'), { jsonLimit: 32 * 1024 * 1024 })
    existing.scene_version = version
    if (!Array.isArray(scenes) || !scenes.length || scenes.length > maximumBoundaries) {
      throw new Error('Invalid private scene list.')
    }
    let images = 0
    for (const [index, scene] of scenes.entries()) {
      if (scene?.keyframe === null) continue
      const stem = version === 4 ? shotStem(scene) : `shot-${String(index + 1).padStart(5, '0')}`
      const name = scene?.keyframe
      if (![stem + '.png', stem + '.jpg'].includes(name) || ++images > maximumImages) throw new Error('Invalid cached keyframe.')
      await privateArtifact(join(sceneDir, name))
    }
  }
  return existing
}

// Checking an original reads the file and creates nothing.
export async function fingerprintOriginal(path) {
  const { original, sha256 } = await identify(path)
  return { original, sha256 }
}

export async function measureOriginal(path) {
  const original = await realpath(resolve(path))
  const format = formats.get(extname(original).toLowerCase())
  if (!format) throw new Error('Unsupported local media extension. Laicut takes these kinds of file: ' + [...formats.keys()].join(' ') + ' .')
  const { file, info } = await openSource(original)
  await file.close()
  const { metadata } = await probe({ original, format, info }, tmpdir())
  return { original, duration_s: metadata.duration_s, has_video: metadata.has_video }
}

export const isMediaFile = name => formats.has(extname(name).toLowerCase())

export async function preparedAudio(original, { snapshot = false } = {}) {
  const source = await identify(original)
  const root = stateDirectory()
  const sources = join(root, 'sources')
  const id = 'sha256-' + source.sha256
  const dir = join(sources, id)
  await checkDirectory(root)
  await checkDirectory(sources)
  if (!await alreadyPrepared(dir, source, id)) throw new Error('Prepare the selected local original first.')
  const manifest = await privateArtifact(join(dir, 'source.json'), { jsonLimit: 65536 })
  if (!manifest.has_audio) throw new Error('The original has no audio track.')
  const audio = await inspectPreparedWav(join(dir, manifest.audio), manifest.duration_s, snapshot)
  try {
    let expected = manifest.audio_sha256
    if (expected === undefined) {
      // Older workspaces have no WAV fingerprint. Compare actual PCM samples
      // to a fresh derivation of the verified original before trusting this file.
      const receipt = join(dir, 'audio-verification.json')
      try { expected = (await privateArtifact(receipt, { jsonLimit: 2048 })).sha256 }
      catch (error) {
        if (error.code !== 'ENOENT') throw error
        const temp = await mkdtemp(join(dir, '.audio-check-'))
        try {
          const facts = await probe(source, temp)
          const fresh = await audioDerivative(source, temp, facts)
          const generated = await inspectPreparedWav(join(temp, fresh), facts.metadata.duration_s)
          if (generated.pcm_sha256 !== audio.pcm_sha256) throw new Error('The prepared audio does not match the original.')
          expected = audio.sha256
          await writeImmutable(dir, 'audio-verification.json', Buffer.from(JSON.stringify({ sha256: expected })))
        } finally { await discard(temp) }
      }
    }
    if (audio.sha256 !== expected || !sameFile(source.info, await stat(source.original, { bigint: true }))) {
      throw new Error('The original or prepared WAV no longer matches this workspace.')
    }
    return { ...audio, file_name: manifest.audio, has_video: manifest.has_video, original: source.original, original_sha256: source.sha256 }
  } catch (error) { await audio.file?.close(); throw error }
}

// Publish images and their scene list before exposing the manifest pointer.
// A crash leaves the WAV usable and a retry can finish the same derivative.
async function finishScenes(source, destination, manifest) {
  const work = await mkdtemp(join(destination, '.scenes-'))
  try {
    const facts = await probe(source, work)
    const scenes = await sceneDerivatives(source, work, facts)
    if (!sameFile(source.info, await stat(source.original, { bigint: true }))) {
      throw new Error('The original changed during scene analysis.')
    }
    for (const name of await readdir(work)) {
      const local = join(work, name)
      const dest = join(destination, name)
      try { await publish(local, dest) }
      catch (error) {
        if (error.code !== 'EEXIST') throw error
        const limit = name === scenes ? 32 * 1024 * 1024 : name === indexName ? 96_000_000 : maximumImageBytes
        const prior = await readPrivateFile(dest, limit)
        if (!prior.equals(await readPrivateFile(local, limit))) throw new Error('Conflicting scene data for this original.')
      }
      await discard(local)
    }
    const { scene_analysis_pending, ...original } = manifest
    await writeJson(join(work, 'source.json'), { ...original, scenes })
    await rename(join(work, 'source.json'), join(destination, 'source.json'))
  } finally { await discard(work) }
}

async function verifiedScenes(original, expectedSha) {
  if (!/^[0-9a-f]{64}$/.test(expectedSha)) throw new Error('Invalid original fingerprint.')
  const root = stateDirectory()
  const sources = join(root, 'sources')
  await checkDirectory(root)
  await checkDirectory(sources)
  const id = 'sha256-' + expectedSha
  let dir = join(sources, id)
  await checkDirectory(dir)
  const metadata = await privateArtifact(join(dir, 'source.json'), { jsonLimit: 65536 })
  const selected = await realpath(resolve(original))
  const { file, info } = await openSource(selected)
  await file.close()
  // An unchanged inode/size/mtime/ctime matches the previously hashed file.
  // Avoid rereading a four-hour movie for every individually inspected shot.
  const known = metadata.original === selected && metadata.sha256 === expectedSha && Array.isArray(metadata.file_identity) &&
    JSON.stringify(fileIdentity(info)) === JSON.stringify(metadata.file_identity)
  const source = known ? { original: selected, sha256: expectedSha, info, format: formats.get(extname(selected).toLowerCase()) } : await identify(original)
  if (source.sha256 !== expectedSha) throw new Error('The original no longer matches its binding.')
  const manifest = await alreadyPrepared(dir, source, id)
  if (!manifest || !manifest.scenes) throw new Error('Run local scene analysis for this original first.')
  if (manifest.scenes === 'verified-scenes-v4/scenes.json') dir = join(dir, 'verified-scenes-v4')
  let data = await privateArtifact(join(dir, 'scenes.json'), { jsonLimit: 32 * 1024 * 1024 })
  if ([2, 3].includes(data.version)) {
    // Legacy scenes contain approximate seconds. Rebuild exact ordinals from the original.
    const cache = join(dir, 'verified-scenes-v4')
    try { await checkDirectory(cache) }
    catch (error) {
      if (error.code !== 'ENOENT') throw error
      const temp = await mkdtemp(join(dir, '.scene-upgrade-'))
      try {
        const facts = await probe(source, temp)
        await sceneDerivatives(source, temp, facts)
        if (!sameFile(source.info, await stat(source.original, { bigint: true }))) throw new Error('Original changed during scene analysis.')
        try { await rename(temp, cache) }
        catch (error) { if (!['ENOTEMPTY', 'EEXIST'].includes(error.code)) throw error }
      } finally { await discard(temp) }
    }
    await checkDirectory(cache)
    const temp = await mkdtemp(join(dir, '.manifest-'))
    try {
      await writeJson(join(temp, 'source.json'), { ...metadata, scenes: 'verified-scenes-v4/scenes.json', file_identity: fileIdentity(source.info) })
      await rename(join(temp, 'source.json'), join(dir, 'source.json'))
    } finally { await discard(temp) }
    dir = cache
    data = await privateArtifact(join(dir, 'scenes.json'), { jsonLimit: 32 * 1024 * 1024 })
  }
  const duration = manifest.duration_s
  const clock = data.frame_clock
  if (data.version !== 4 || !Array.isArray(data.scenes) || !data.scenes.length || data.scenes.length > maximumBoundaries ||
      data.source_duration_s !== duration || !(duration > 0 && duration <= maximumSeconds) || !clock ||
      ![clock.stream_index, clock.source_start_us, clock.time_base_num, clock.time_base_den].every(Number.isSafeInteger) ||
      clock.stream_index < 0 || clock.time_base_num <= 0 || clock.time_base_den <= 0) throw new Error('Invalid private frame clock.')
  const scenes = data.scenes
  const index = await openFrameIndex(dir, clock.frame_count, data.index_sha256)
  try {
    let previous = 0, previousFrame = 0, images = 0
    for (const [i, s] of scenes.entries()) {
      if (s.scene_id !== 'scene_' + (i + 1) || s.start !== previous || !(s.end > s.start) || s.end > duration ||
          s.start_frame !== previousFrame || !Number.isInteger(s.end_frame) || s.end_frame <= previousFrame || s.end_frame > clock.frame_count ||
          !Number.isInteger(s.keyframe_frame) || s.keyframe_frame < previousFrame || s.keyframe_frame >= s.end_frame ||
          !Number.isInteger(s.keyframe_occurrence) || s.keyframe_occurrence < 0 || s.keyframe_occurrence > s.keyframe_frame ||
          s.start_pts !== await index.ptsAt(s.start_frame) ||
          s.end_pts !== (s.end_frame === clock.frame_count ? null : await index.ptsAt(s.end_frame)) ||
          s.keyframe_pts !== await index.ptsAt(s.keyframe_frame) || s.keyframe_time !== sourceTime(s.keyframe_pts, clock) ||
          s.keyframe_pts !== await index.ptsAt(s.keyframe_frame - s.keyframe_occurrence) ||
          (s.keyframe_frame > s.keyframe_occurrence && await index.ptsAt(s.keyframe_frame - s.keyframe_occurrence - 1) === s.keyframe_pts) ||
          (s.start_frame && s.start !== sourceTime(s.start_pts, clock)) ||
          (s.end_pts !== null && s.end !== sourceTime(s.end_pts, clock))) throw new Error('Invalid private scene frame interval.')
      previous = s.end
      previousFrame = s.end_frame
      if (s.keyframe === null) continue
      const stem = shotStem(s)
      if (++images > maximumImages || ![stem + '.png', stem + '.jpg'].includes(s.keyframe)) throw new Error('Invalid private scene image.')
      const bytes = await readPrivateFile(join(dir, s.keyframe), maximumImageBytes)
      if (createHash('sha256').update(bytes).digest('hex') !== s.keyframe_sha256) throw new Error('A private scene image no longer matches the original analysis.')
    }
    if (previous !== duration || previousFrame !== clock.frame_count) throw new Error('The private scene list does not cover the entire original.')
  } finally { await index.close() }
  return { source, dir, scenes, frame_clock: clock, index_sha256: data.index_sha256, duration_s: duration, audio: manifest.audio }
}

export async function preparedScenes(original, expectedSha) {
  const { source, ...data } = await verifiedScenes(original, expectedSha)
  return data
}

// Inspect any scene locally, including ones outside the sixteen publication
// examples. Additional frames stay outside the list of transferable images.
export async function localSceneFrame(original, expectedSha, number, { exactFrame = false } = {}) {
  const address = exactFrame ? /^(?:0|[1-9][0-9]{0,7})$/ : /^[1-9][0-9]{0,4}$/
  if (!address.test(String(number))) throw new Error('Choose an original frame ordinal or a positive scene number.')
  const { source, dir, scenes, frame_clock, index_sha256 } = await verifiedScenes(original, expectedSha)
  const frame = Number(number)
  let scene = exactFrame ? scenes.find(s => s.start_frame <= frame && frame < s.end_frame) : scenes[frame - 1]
  if (exactFrame && scene && scene.keyframe_frame !== frame) {
    const index = await openFrameIndex(dir, frame_clock.frame_count, index_sha256)
    try {
      const pts = await index.ptsAt(frame)
      scene = { ...scene, keyframe: null, keyframe_frame: frame, keyframe_pts: pts, keyframe_time: sourceTime(pts, frame_clock),
        keyframe_occurrence: frame - await firstAtOrAfter(index, 0, frame, pts) }
    } finally { await index.close() }
  }
  if (!scene) throw new Error('This scene is not in the selected original.')
  const receipt = { scene_id: scene.scene_id, start: scene.start, end: scene.end, keyframe_time: scene.keyframe_time,
    start_frame: scene.start_frame, end_frame: scene.end_frame, keyframe_frame: scene.keyframe_frame,
    start_pts: scene.start_pts, end_pts: scene.end_pts, keyframe_pts: scene.keyframe_pts, frame_clock }
  const success = file => ({ ...receipt, file: relative(process.cwd(), file), mime_type: extname(file) === '.png' ? 'image/png' : 'image/jpeg' })
  if (scene.keyframe) return success(join(dir, scene.keyframe))
  const cache = join(dir, 'inspection-frames')
  await privateDirectory(cache)
  for (const ext of ['.png', '.jpg']) {
    const file = join(cache, shotStem(scene) + ext)
    try { await privateArtifact(file); return success(file) }
    catch (error) { if (error.code !== 'ENOENT') throw error }
  }
  const temp = await mkdtemp(join(cache, '.frame-'))
  try {
    const name = await extractFrame(source, temp, frame_clock, scene)
    if (!sameFile(source.info, await stat(source.original, { bigint: true }))) throw new Error('Original changed during frame extraction.')
    const file = join(cache, name)
    await rename(join(temp, name), file)
    return success(file)
  } finally { await discard(temp) }
}

export async function resolveFrameRanges(original, expectedSha, ranges) {
  const data = await preparedScenes(original, expectedSha)
  const count = data.frame_clock.frame_count
  const index = await openFrameIndex(data.dir, count, data.index_sha256)
  try {
    const boundaries = new Map([[count, data.duration_s]])
    async function secondsAt(frame) {
      if (!boundaries.has(frame)) {
        const pts = await index.ptsAt(frame)
        if (frame > 0 && (await index.ptsAt(frame - 1) === pts || (frame + 1 < count && await index.ptsAt(frame + 1) === pts))) {
          throw new Error('This clip boundary shares its timestamp with another picture. Choose a frame with a distinct PTS for the time-based Editor.')
        }
        boundaries.set(frame, Math.max(0, sourceTime(pts, data.frame_clock)))
      }
      return boundaries.get(frame)
    }
    const result = []
    for (const r of ranges) {
      if (!Number.isSafeInteger(r.start_frame) || !Number.isSafeInteger(r.end_frame) ||
          r.start_frame < 0 || r.end_frame <= r.start_frame || r.end_frame > count) throw new Error('Invalid half-open original frame range.')
      const start_s = await secondsAt(r.start_frame), end_s = await secondsAt(r.end_frame)
      if (!(end_s > start_s)) throw new Error('These frames do not resolve to a positive-duration Editor range.')
      result.push({ start_s, end_s })
    }
    return { audio: data.audio, ranges: result }
  } finally { await index.close() }
}

async function prepareSource(path, sources, audioOnly) {
  const source = await identify(path)
  const id = `sha256-${source.sha256}`
  const destination = join(sources, id)
  const result = { id, manifest: relative(process.cwd(), join(destination, 'source.json')) }
  const prior = await alreadyPrepared(destination, source, id)
  if (prior) {
    if (!audioOnly && prior.scene_analysis_pending === true) await finishScenes(source, destination, prior)
    else if (!audioOnly && [2, 3].includes(prior.scene_version)) await verifiedScenes(path, source.sha256)
    return result
  }

  const work = await mkdtemp(join(sources, '.pending-'))
  try {
    const facts = await probe(source, work)
    const audio = await audioDerivative(source, work, facts)
    const audioHash = audio ? (await inspectPreparedWav(join(work, audio), facts.metadata.duration_s)).sha256 : null
    const scenes = audioOnly ? null : await sceneDerivatives(source, work, facts)
    if (!sameFile(source.info, await stat(source.original, { bigint: true }))) {
      throw new Error('The original changed during preparation.')
    }
    await writeJson(join(work, 'source.json'), {
      schema_version: 1, id, sha256: source.sha256, role: 'local_original',
      original: source.original, size_bytes: Number(source.info.size), file_identity: fileIdentity(source.info), ...facts.metadata, audio, audio_sha256: audioHash, scenes,
      ...(audioOnly && facts.video ? { scene_analysis_pending: true } : {}),
    })
    try {
      await rename(work, destination)
    } catch (error) {
      if (!['EEXIST', 'ENOTEMPTY'].includes(error.code)) throw error
      const winner = await alreadyPrepared(destination, source, id)
      if (!winner) throw error
      if (!audioOnly && winner.scene_analysis_pending === true) await finishScenes(source, destination, winner)
    }
    return result
  } finally {
    await discard(work)
  }
}

export async function prepare(files, { audioOnly = false } = {}) {
  if (!Array.isArray(files) || !files.length || files.some(f => typeof f !== 'string' || !f)) {
    throw new Error('prepare requires one or more local media paths.')
  }
  const root = stateDirectory(true)
  const sources = join(root, 'sources')
  try {
    await privateDirectory(root)
    await privateDirectory(sources)
    const results = []
    for (const file of files) results.push(await prepareSource(file, sources, audioOnly))
    return { sources: results }
  } catch (error) {
    // OS errors can contain private input or working paths. Keep those out
    // of diagnostics that an agent may show to another service.
    if (error.code || error instanceof SyntaxError) throw new Error('Could not read or prepare the local source or its private workspace.')
    throw error
  }
}

// This optional derivative is deliberately separate from prepare(): agents may
// start it after sending only the WAV, while hosted transcription is running.
const previewByteLimit = 96000000

async function digestPreview(path) {
  await privateArtifact(path)
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const info = await file.stat({ bigint: true })
    if (!info.isFile() || info.nlink !== 1n || !ownerOnly(info, path) || info.size > BigInt(previewByteLimit) ||
        (process.getuid && info.uid !== BigInt(process.getuid()))) throw new Error('Invalid private preview.')
    const hash = createHash('sha256')
    for await (const block of file.createReadStream({ autoClose: false })) hash.update(block)
    if (!sameFile(info, await file.stat({ bigint: true }))) throw new Error('The preview changed during verification.')
    return { sha256: hash.digest('hex'), size_bytes: Number(info.size) }
  } finally { await file.close() }
}

async function readPreview(cache, manifest) {
  await checkDirectory(cache)
  const receipt = await privateArtifact(join(cache, 'preview.json'), { jsonLimit: 2048 })
  const path = join(cache, 'preview.mp4')
  const actual = await digestPreview(path)
  if (receipt.source_sha256 !== manifest.sha256 || receipt.sha256 !== actual.sha256 ||
      receipt.size_bytes !== actual.size_bytes) throw new Error('The cached preview no longer matches its source.')
  return { path, audio: manifest.audio, duration_s: manifest.duration_s, ...actual }
}

export async function preparePreview(original, expectedSha256) {
  const source = await identify(original)
  if (source.sha256 !== expectedSha256) throw new Error('The original no longer matches the project binding.')
  const root = stateDirectory()
  const sources = join(root, 'sources')
  const id = 'sha256-' + source.sha256
  const dir = join(sources, id)
  await checkDirectory(root)
  await checkDirectory(sources)
  if (!await alreadyPrepared(dir, source, id)) throw new Error('Prepare and bind the original before making a preview.')
  const manifest = await privateArtifact(join(dir, 'source.json'), { jsonLimit: 65536 })
  if (!manifest.has_video || !manifest.has_audio) throw new Error('Review video needs a picture and its matching prepared audio.')
  const cache = join(dir, 'review-preview-v1')
  // Missing contents in a published cache are corruption, not a cache miss.
  let cached = true
  try { await lstat(cache) } catch (error) { if (error.code !== 'ENOENT') throw error; cached = false }
  if (cached) return readPreview(cache, manifest)
  const temp = await mkdtemp(join(dir, '.preview-'))
  try {
    const facts = await probe(source, temp)
    const duration = facts.metadata.duration_s
    const audioRate = duration > 7200 ? 16000 : 24000
    const videoRate = Math.min(144000, Math.floor(0.8 * previewByteLimit * 8 / duration - audioRate))
    if (videoRate < 10000) throw new Error('This recording is too long for a full-length small review video.')
    // Preserve both stream offsets on the original source clock. Before and
    // after the image track use black frames, never shift the picture earlier.
    const videoFilter = [
      'setpts=PTS-STARTPTS',
      'fps=6:round=up',
      boundedScale(480),
      'setsar=1',
      `tpad=start_duration=${Math.max(0, facts.metadata.video_offset_s)}:stop_duration=${duration}`,
      `trim=duration=${duration}`,
    ].join(',')
    await media('ffmpeg', source, temp, ['-nostdin', '-n', '-copyts', '-start_at_zero', '-threads', '2', '-filter_threads', '1'], [
      '-map', `0:${facts.video.index}`, '-map', `0:${facts.audio.index}`, '-sn', '-dn',
      '-map_metadata', '-1', '-map_chapters', '-1', '-t', String(duration),
      '-vf', videoFilter, '-af', `aresample=16000:async=1:min_comp=0.001:min_hard_comp=0.001:first_pts=0,apad=whole_len=${Math.round(16000 * duration)}`,
      '-ac', '1', '-ar', '16000', '-c:a', 'aac', '-b:a', String(audioRate),
      '-c:v', 'libx264', '-threads', '2', '-preset', 'veryfast', '-crf', '30', '-pix_fmt', 'yuv420p',
      '-maxrate', String(videoRate), '-bufsize', String(videoRate * 2), '-g', '12', '-bf', '0',
      '-movflags', '+faststart', '-f', 'mp4', 'preview.mp4',
    ], smallOutput)
    if (!sameFile(source.info, await stat(source.original, { bigint: true }))) throw new Error('The original changed during encoding.')
    const path = join(temp, 'preview.mp4')
    await privateArtifact(path, { seal: true })
    const digest = await digestPreview(path)
    await writeJson(join(temp, 'preview.json'), { source_sha256: source.sha256, ...digest })
    try { await rename(temp, cache) } catch (error) {
      if (!['EEXIST', 'ENOTEMPTY'].includes(error.code)) throw error
    }
    return readPreview(cache, manifest)
  } finally { await discard(temp) }
}
