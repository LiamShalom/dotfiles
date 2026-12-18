#!/usr/bin/env node
// Gets real creator videos for testing: posts that creators made, from SideShift's own stored
// copies (video.sideshift.app). Use these, not ffmpeg colour patterns (testsrc, smptebars,
// color=...), whenever a test needs a video or photo to upload, seed or show.
//
//   real-test-video                      one portrait video, prints its path
//   real-test-video --count 3            three different videos
//   real-test-video --platform instagram only Instagram posts (tiktok, instagram, youtube, ...)
//   real-test-video --seconds 8          cut each video to its first 8 seconds (smaller uploads)
//   real-test-video --photo              also save a JPG frame of each video (for photo tests)
//   real-test-video --square             a 1:1 JPG/MP4 crop instead of the original frame
//   real-test-video --out <dir>          where to write (default $CLAUDE_JOB_DIR/tmp, else ./)
//   real-test-video --json               print the result as JSON
//
// Reads the production read replica (sideshift-sql-east4-ro) as your gcloud login. Downloads are
// cached in ~/.cache/real-test-videos, so offline runs reuse what is there.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';

const args = process.argv.slice(2);
const flag = (n) => args.includes(n);
const val = (n, d) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : d; };
const count = Math.max(1, Number(val('--count', '1')) || 1);
const platform = val('--platform', null);
const seconds = val('--seconds', null);
const wantPhoto = flag('--photo');
const square = flag('--square');
const asJson = flag('--json');
const outDir = path.resolve(val('--out', process.env.CLAUDE_JOB_DIR ? path.join(process.env.CLAUDE_JOB_DIR, 'tmp') : '.'));
const cacheDir = path.join(os.homedir(), '.cache', 'real-test-videos');
fs.mkdirSync(cacheDir, { recursive: true });
fs.mkdirSync(outDir, { recursive: true });

const log = (...a) => { if (!asJson) console.error(...a); };

async function pickPosts() {
  for (const k of ['GOOGLE_APPLICATION_CREDENTIALS', 'GOOGLE_SERVICE_ACCOUNT_JSON', 'CLOUD_SQL_SERVICE_ACCOUNT_JSON']) delete process.env[k];
  const req = createRequire('/Users/liamshalom/sideshift-monorepo/package.json');
  const { Connector, IpAddressTypes, AuthTypes } = req('@google-cloud/cloud-sql-connector');
  const pg = req('pg');
  const connector = new Connector();
  const opts = await connector.getOptions({
    instanceConnectionName: 'sideshift-d84ee:us-east4:sideshift-sql-east4-ro',
    ipType: IpAddressTypes.PUBLIC,
    authType: AuthTypes.IAM,
  });
  const client = new pg.Client({ ...opts, user: 'liam@sideshift.app', database: 'sideshift' });
  await client.connect();
  try {
    // A random pick from recent, well-watched posts whose video SideShift has a stored copy of.
    const res = await client.query(
      `select platform, platform_post_id, creator, post_page, video_copy_url, views
         from (select platform, platform_post_id, creator, post_page, video_copy_url, views
                 from posts
                where video_copy_url like 'https://%'
                  and deleted_at is null and removed_at is null
                  and coalesce(is_placeholder, false) = false
                  and ($1::text is null or platform = $1)
                  and video_copied_at > now() - interval '60 days'
                order by views desc nulls last
                limit 400) s
        order by random()
        limit $2`,
      [platform, count * 3],
    );
    return res.rows;
  } finally {
    await client.end();
    connector.close();
  }
}

function probe(file) {
  const out = execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height:format=duration', '-of', 'json', file], { encoding: 'utf8' });
  const j = JSON.parse(out);
  return { width: j.streams?.[0]?.width, height: j.streams?.[0]?.height, duration: Number(j.format?.duration) };
}

// Database values become file names: keep only safe characters so none can leave the folder.
const safe = (s) => String(s ?? '').replace(/[^A-Za-z0-9_]/g, '_').slice(0, 80) || 'x';

async function download(row) {
  const name = `${row.platform}-${row.platform_post_id}.mp4`;
  const cached = path.join(cacheDir, name);
  if (new URL(row.video_copy_url).host !== 'video.sideshift.app') throw new Error('not a video.sideshift.app copy');
  if (!fs.existsSync(cached) || fs.statSync(cached).size === 0) {
    const r = await fetch(row.video_copy_url);
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    fs.writeFileSync(cached, Buffer.from(await r.arrayBuffer()));
  }
  probe(cached); // throws on a file that is not a playable video
  return cached;
}

function ff(argsList) {
  execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-y', ...argsList], { stdio: ['ignore', 'ignore', 'inherit'] });
}

function cachedRows() {
  return fs.readdirSync(cacheDir).filter((f) => f.endsWith('.mp4') && (!platform || f.startsWith(`${platform}-`)))
    .sort(() => Math.random() - 0.5)
    .map((f) => { const [p, id] = f.replace('.mp4', '').split('-'); return { platform: p, platform_post_id: id, cachedFile: path.join(cacheDir, f) }; });
}

let rows;
try {
  rows = (await pickPosts()).map((r) => ({ ...r, platform: safe(r.platform), platform_post_id: safe(r.platform_post_id) }));
} catch (e) {
  log(`read replica unavailable (${e.message}); using cached real videos`);
  rows = cachedRows();
}
if (!rows.length) {
  console.error('no real creator video found (and none cached). Do not fall back to a synthetic clip: fix the read-replica login (gcloud auth application-default login) and run again.');
  process.exit(1);
}

const results = [];
for (const row of rows) {
  if (results.length >= count) break;
  let src;
  try {
    src = row.cachedFile || (await download(row));
  } catch (e) {
    log(`skip ${row.platform} ${row.platform_post_id}: ${e.message}`);
    continue;
  }
  const base = `real-${row.platform}-${row.platform_post_id}`;
  let video = path.join(outDir, `${base}${seconds ? `-${seconds}s` : ''}${square ? '-square' : ''}.mp4`);
  const crop = square ? ['-vf', "crop='min(iw,ih)':'min(iw,ih)'"] : [];
  if (seconds || square) {
    ff(['-i', src, ...(seconds ? ['-t', String(seconds)] : []), ...crop, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-movflags', '+faststart', video]);
  } else {
    fs.copyFileSync(src, video);
  }
  const item = { video, ...probe(video), platform: row.platform, postId: row.platform_post_id, creator: row.creator ?? null, postPage: row.post_page ?? null, source: row.video_copy_url ?? row.cachedFile };
  if (wantPhoto) {
    const photo = path.join(outDir, `${base}${square ? '-square' : ''}.jpg`);
    ff(['-ss', '1', '-i', src, ...crop, '-frames:v', '1', '-q:v', '3', photo]);
    item.photo = photo;
  }
  results.push(item);
}

if (!results.length) {
  console.error('every picked video failed to download; run again');
  process.exit(1);
}
if (asJson) {
  console.log(JSON.stringify(count === 1 && !flag('--count') ? results[0] : results, null, 1));
} else {
  for (const r of results) {
    console.log(r.video);
    if (r.photo) console.log(r.photo);
    log(`  ${r.platform} post ${r.postId} · ${r.width}x${r.height} · ${r.duration.toFixed(1)}s${r.postPage ? ` · ${r.postPage}` : ''}`);
  }
}
