/* =====================================================================================
   Exercise videos. The trainee records (or picks) a clip on an exercise card; it's uploaded to a
   "Workout Log videos" folder in their own Google Drive, set to "anyone with the link can view",
   and the link is saved with the workout (Historical Data → Video, on that exercise's first row).
   The PT watches it from ☰ → Exercise videos and leaves a comment (→ PT Comment on the same row),
   which the trainee sees on that exercise's card. Nothing is deleted unless someone asks: a clip that isn't
   saved, or that's deleted, goes to the Drive trash (trashFile in index.html).
   Loaded only when a video button is used.
   ===================================================================================== */
const DRIVE_API = 'https://www.googleapis.com/drive/v3/';
const DRIVE_UPLOAD = 'https://www.googleapis.com/upload/drive/v3/files';
const VID_FOLDER = 'Workout Log videos';
const VID_WARN_BYTES = 300 * 1048576;
const VID = { xhr: new Map(), folderId: null };      // xhr: upload id (clip.up) → its request
const mbOf = b => Math.max(1, Math.round(b / 1048576));

/* ----------------------------------- picking ----------------------------------- */
function pickVideo(i) {
  const e = state.entries[i]; if (!e) return;
  if (e.clip?.state === 'uploading') return toast('A video is already uploading for this exercise.');
  if (state.offline || !navigator.onLine) return openModal(`<h3>Videos need a connection</h3><p>Uploading a video needs internet. You can keep logging; add the video once you have a signal.</p><button class="btn block" data-act="close">OK</button>`);
  const inp = Object.assign(document.createElement('input'), { type: 'file', accept: 'video/*' });
  inp.style.display = 'none'; document.body.appendChild(inp);
  inp.addEventListener('change', () => { const f = inp.files?.[0]; inp.remove(); if (f) checkVideo(i, f); });
  inp.click();
}
function checkVideo(i, f) {
  const e = state.entries[i];
  const replace = e.clip?.state === 'done' ? '<p class="small muted">It replaces the video already attached to this exercise. That one hasn\'t been saved with a workout, so it goes to your Google Drive trash once the new one is uploaded.</p>' : '';
  if (f.size > VID_WARN_BYTES) {
    VID.pending = { i, f };
    return openModal(`<h3>That's a big clip (${mbOf(f.size)} MB)</h3>
      <p>Uploading it can take a long time on mobile data and uses ${mbOf(f.size)} MB of your Google Drive. Trimming it to the part your PT needs (in Photos: Edit → drag the ends) makes it much quicker.</p>${replace}
      <div class="row"><button class="btn" data-act="vid-big-ok">Upload anyway</button><button class="btn ghost" data-act="close">Cancel</button></div>`);
  }
  if (replace) { VID.pending = { i, f }; return openModal(`<h3>Replace the video?</h3>${replace}<div class="row"><button class="btn" data-act="vid-big-ok">Replace</button><button class="btn ghost" data-act="close">Cancel</button></div>`); }
  uploadVideo(e, f);
}

/* ----------------------------------- uploading ----------------------------------- */
// An upload belongs to one card (its uid) on one day, and the person may switch day while it runs. So every
// update finds that card again: on screen if its day is showing, otherwise in that day's saved draft.
const entriesOf = day => state.day === day ? state.entries : (store.get(draftKey(day))?.entries || []);
const clipOf = (uid, day) => entriesOf(day).find(x => x.uid === uid)?.clip;
function withCard(uid, day, fn) {
  if (state.day === day) { const e = state.entries.find(x => x.uid === uid); if (!e) return false; fn(e); refreshVideoBlock(e); saveDraftNow(); return true; }
  const d = store.get(draftKey(day)), e = d?.entries?.find(x => x.uid === uid);
  if (!e) return false; fn(e); store.set(draftKey(day), d); return true;
}
function showPct(u, pct) {
  if (state.day !== u.day) return;
  const e = state.entries.find(x => x.uid === u.uid);
  if (e?.clip?.up === u.up && e.clip.state === 'uploading' && pct !== e.clip.pct) { e.clip.pct = pct; refreshVideoBlock(e); }
}
// Each upload has its own id (up): one that was cancelled can't be mistaken for the clip picked after it.
// 'file' = already in Drive, only sharing it failed: a retry just shares it.
async function uploadVideo(e, f, file = null) {
  const up = Math.random().toString(36).slice(2, 10), uid = e.uid, day = state.day, exercise = e.exercise;
  const was = e.clip, prev = was?.state === 'done' ? was : null;      // the clip this one replaces, kept until the new one is in
  if (was?.state === 'error' && was.fileId && !file) trashFile(was.fileId);
  const base = { name: f?.name || was?.name, size: f?.size || was?.size };
  if (f) VID_FILES.set(uid, f);
  e.clip = { ...base, state: 'uploading', pct: file ? 99 : 0, prev, up, ...(file && { fileId: file.id, link: file.link }) };
  refreshVideoBlock(e); saveDraftNow();
  const live = () => { const c = clipOf(uid, day); return c?.up === up && c.state === 'uploading'; };
  const u = { uid, day, exercise, up, live };
  try {
    const r = DEMO ? await demoUpload(u, f, file) : await driveUpload(u, f, file);
    const kept = live() && withCard(uid, day, x => { x.clip = { ...base, state: 'done', pct: 100, fileId: r.id, link: r.link }; });
    if (!kept) { trashFile(r.id); return; }                           // its card was removed, discarded or cancelled meanwhile
    VID_FILES.delete(uid);
    if (prev?.fileId) trashFile(prev.fileId);
    if (state.day === day) toast(`${cap(exercise)} video uploaded`);
  } catch (err) {
    if (err.cancelled || !live()) { trashFile(err.file?.id); return; }
    if (err.full != null || prev) {                                  // back to how the card was before
      VID_FILES.delete(uid); trashFile(err.file?.id);
      withCard(uid, day, x => { x.clip = prev; });
      if (err.full != null) return driveFullModal(err.full, f.size);
      return toast(`The new video didn't upload (${err.message}). Your earlier video is still attached.`, 4500);
    }
    withCard(uid, day, x => Object.assign(x.clip, { state: 'error', fileId: err.file?.id, link: err.file?.link,
      err: err instanceof AuthError ? 'Your Google sign-in expired. Sign in again (☰ → Sign out, then in) and tap Retry.'
        : `${err.file ? 'It uploaded, but couldn\'t be shared with your PT: ' : ''}${err.message || 'The upload stopped.'} Tap Retry.` }));
  }
}
function retryVideo(i) {
  const e = state.entries[i], f = e && VID_FILES.get(e.uid), c = e?.clip;
  if (c?.fileId) uploadVideo(e, f, { id: c.fileId, link: c.link }); else if (f) uploadVideo(e, f); else pickVideo(i);
}
function cancelVideo(i) {
  const e = state.entries[i]; if (!e?.clip) return;
  const { up, prev } = e.clip;
  VID_FILES.delete(e.uid); e.clip = prev || null;                    // set first, so the aborted upload sees it was cancelled
  VID.xhr.get(up)?.abort();
  refreshVideoBlock(e); saveDraftNow();
}
function removeVideo(i, sure) {
  const e = state.entries[i]; if (!e?.clip) return;
  if (e.clip.state === 'uploading') return cancelVideo(i);
  if (e.clip.state === 'done' && !sure) {
    return openModal(`<h3>Remove this video?</h3><p>It hasn't been saved with a workout yet, so it goes to your Google Drive trash (you can restore it there for 30 days).</p>
      <button class="btn danger block" data-act="vid-remove-yes" data-i="${i}">Remove video</button>
      <button class="btn ghost block" data-act="close" style="margin-top:10px">Keep it</button>`);
  }
  const fileId = e.clip.fileId;
  VID_FILES.delete(e.uid); e.clip = null; refreshVideoBlock(e); saveDraftNow();
  if (fileId) trashFile(fileId).then(r => toast(`Video removed. ${trashText(r)}`, 4500));
}
function driveFullModal(free, size) {
  openModal(`<div class="result err"><div class="r-icon" aria-hidden="true">!</div><h3>Your Google Drive is full</h3>
    <p>${size && free != null ? `This clip is ${mbOf(size)} MB and your Drive has ${free < 1048576 ? 'less than 1' : mbOf(free)} MB free. ` : ''}Free up space in Google Drive (or get more storage), then try again.</p>
    <p class="small muted">Your workout still saves without the video.</p>
    <button class="btn block" data-act="close">OK</button></div>`);
}

// Drive: check space → find or make the folder → resumable upload (resumes after a dropped signal) → share by link.
// u: { uid, day, exercise, up, live }. If it's cancelled between two steps it stops there.
async function driveUpload(u, f, file = null) {
  const alive = () => { if (u.live && !u.live()) throw Object.assign(new Error('Cancelled'), { cancelled: true }); };
  if (!file) file = await sendToDrive(u, f, alive);
  try { await shareFile(file.id, alive); }
  catch (err) { throw Object.assign(err, { file }); }                 // it's in Drive: keep it for the retry, or trash it
  return file;
}
// Anyone with the link can view. A passing hiccup is tried again; a refusal isn't.
async function shareFile(id, alive) {
  for (let n = 1; ; n++) {
    alive();
    try { return await gfetch(`${DRIVE_API}files/${id}/permissions`, { method: 'POST', body: JSON.stringify({ type: 'anyone', role: 'reader' }) }); }
    catch (err) { if (err instanceof AuthError || (err.status >= 400 && err.status < 500 && err.status !== 429) || n >= 3) throw err; await waitOnline(); await sleep(1200 * n); }
  }
}
async function sendToDrive(e, f, alive) {
  try {
    const quota = await gfetch(`${DRIVE_API}about?fields=storageQuota`);
    const lim = Number(quota.storageQuota?.limit), used = Number(quota.storageQuota?.usage);
    if (lim > 0 && lim - used < f.size) throw Object.assign(new Error('Drive full'), { full: Math.max(0, lim - used) });
  } catch (err) { if (err.full != null || err instanceof AuthError) throw err; }   // no quota info: let the upload decide
  alive();
  const folder = await videoFolder();
  alive();
  const d = new Date(), date = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const ext = (f.name.match(/\.[a-z0-9]{2,4}$/i) || ['.mp4'])[0].toLowerCase();
  const name = `${date} ${e.day} – ${e.exercise}${ext}`.replace(/[\\/]/g, '-');
  const type = f.type || 'video/mp4';
  const init = await fetch(`${DRIVE_UPLOAD}?uploadType=resumable&fields=id,webViewLink`, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + state.token, 'Content-Type': 'application/json; charset=UTF-8', 'X-Upload-Content-Type': type, 'X-Upload-Content-Length': String(f.size) },
    body: JSON.stringify({ name, parents: [folder], mimeType: type, description: `Workout Log: ${e.exercise}, ${e.day}, ${date}` }),
  });
  if (init.status === 401) { state.token = null; throw new AuthError('Your Google session expired.'); }
  if (!init.ok) throw await driveError(init);
  const session = init.headers.get('Location');
  if (!session) throw new Error('Google Drive didn\'t start the upload.');
  alive();
  let from = 0, tries = 0, file = null;
  while (!file) {
    try { file = await putChunk(e, session, f, from); }
    catch (err) {
      if (err.full != null || err instanceof AuthError || err.cancelled || ++tries > 6) throw err;
      await waitOnline(); await sleep(1500 * tries); alive();
      from = await uploadedSoFar(session, f.size);                     // ask Drive how much arrived, continue from there
      alive();
      if (from === f.size) file = await finishedFile(session, f.size);
    }
  }
  return { id: file.id, link: file.webViewLink || `https://drive.google.com/file/d/${file.id}/view` };
}
function putChunk(e, session, f, from) {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest(); VID.xhr.set(e.up, x);
    x.open('PUT', session);
    if (from > 0) x.setRequestHeader('Content-Range', `bytes ${from}-${f.size - 1}/${f.size}`);
    x.upload.onprogress = ev => { if (ev.lengthComputable) showPct(e, Math.min(99, Math.floor((from + ev.loaded) / f.size * 100))); };
    x.onload = () => {
      VID.xhr.delete(e.up);
      if (x.status === 200 || x.status === 201) { try { resolve(JSON.parse(x.responseText)); } catch { reject(new Error('Unexpected answer from Google Drive.')); } }
      else if (x.status === 401) { state.token = null; reject(new AuthError('Your Google session expired.')); }
      else { let body = {}; try { body = JSON.parse(x.responseText); } catch {} reject(driveErrorOf(x.status, body)); }
    };
    x.onerror = () => { VID.xhr.delete(e.up); reject(new Error('The connection dropped.')); };
    x.onabort = () => { VID.xhr.delete(e.up); reject(Object.assign(new Error('Cancelled'), { cancelled: true })); };
    x.send(from > 0 ? f.slice(from) : f);
  });
}
async function uploadedSoFar(session, size) {
  const r = await fetch(session, { method: 'PUT', headers: { 'Content-Range': `bytes */${size}` } });
  if (r.status === 200 || r.status === 201) return size;
  const m = (r.headers.get('Range') || '').match(/bytes=0-(\d+)/);
  return m ? Number(m[1]) + 1 : 0;
}
async function finishedFile(session, size) {
  const r = await fetch(session, { method: 'PUT', headers: { 'Content-Range': `bytes */${size}` } });
  return r.json();
}
const waitOnline = () => navigator.onLine ? Promise.resolve() : new Promise(res => window.addEventListener('online', res, { once: true }));
async function driveError(res) { const body = await res.json().catch(() => ({})); return driveErrorOf(res.status, body); }
function driveErrorOf(status, body) {
  const reason = body?.error?.errors?.[0]?.reason || '';
  if (/storageQuotaExceeded|quotaExceeded/i.test(reason) || /storage quota/i.test(body?.error?.message || '')) return Object.assign(new Error('Drive full'), { full: null });
  return Object.assign(new Error(body?.error?.message || `Google Drive error ${status}.`), { status });
}
async function videoFolder() {
  if (VID.folderId) return VID.folderId;
  const qs = encodeURIComponent(`name='${VID_FOLDER}' and mimeType='application/vnd.google-apps.folder' and trashed=false`);
  const found = await gfetch(`${DRIVE_API}files?q=${qs}&fields=files(id)&spaces=drive`);
  VID.folderId = found.files?.[0]?.id
    || (await gfetch(`${DRIVE_API}files?fields=id`, { method: 'POST', body: JSON.stringify({ name: VID_FOLDER, mimeType: 'application/vnd.google-apps.folder' }) })).id;
  return VID.folderId;
}
// Demo: a pretend upload with progress, no Drive involved.
async function demoUpload(u, f) {
  if (window.__demoDriveFree != null && window.__demoDriveFree < f.size) throw Object.assign(new Error('Drive full'), { full: window.__demoDriveFree });
  if (window.__demoUploadFail) throw new Error('The connection dropped.');
  const step = window.__demoUploadStepMs || 120;
  for (let p = 10; p < 100; p += 15) { await sleep(step); if (!u.live()) throw Object.assign(new Error('Cancelled'), { cancelled: true }); showPct(u, p); }
  const id = 'demo' + Math.random().toString(36).slice(2, 8);
  return { id, link: `https://drive.google.com/file/d/${id}/view` };
}

/* ----------------------------------- PT: review ----------------------------------- */
const VR = { items: [], busy: false };
async function vrLoad() {
  const H = state.model.history, M = H.map;
  const raw = (state.ds.batchGetRaw || state.ds.batchGet).bind(state.ds);
  const rows = rawAsText((await raw(state.sheet.id, [`${q(H.title)}!A1:Z`]))[0] || []);
  const items = [];
  syncHistCols(rows);
  if (!('video' in M)) return items;
  rows.forEach((r, k) => {
    if (k <= H.headerRow) return;
    const link = String(r[M.video] ?? '').trim(); if (!/^https?:\/\//i.test(link)) return;   // empty, or "deleted by trainee"
    const date = String(r[M.date] ?? '').trim(), day = String(r[M.day] ?? '').trim(), ex = String(r[M.exercise] ?? '').trim();
    const sets = rows.filter((x, kk) => kk > H.headerRow && String(x[M.date] ?? '').trim() === date && norm(x[M.day]) === norm(day) && norm(x[M.exercise]) === norm(ex))
      .map(x => `${typeLetter(setTypeOf(x[M.setType])) ? typeLetter(setTypeOf(x[M.setType])) + ' ' : ''}${String(x[M.actualReps] ?? '').trim() || '–'}×${String(x[M.actualWgt] ?? '').trim() || 0}`);
    items.push({ sheetRow: k + 1, date, day, exercise: ex, link, comment: 'ptComment' in M ? String(r[M.ptComment] ?? '').trim() : '', sets });
  });
  return items.sort((a, b) => (!!a.comment - !!b.comment) || b.date.localeCompare(a.date));
}
const vrDate = s => { const d = typeof toDay === 'function' ? toDay(s) : null; return d && !isNaN(d) ? d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', ...(d.getFullYear() !== new Date().getFullYear() && { year: 'numeric' }) }) : s; };
async function renderVideoReview() {
  setChrome({ menu: true });
  renderLoading('Reading the exercise videos…');
  try { VR.items = await vrLoad(); }
  catch (e) { if (e instanceof AuthError) return renderSignin(e.message); $('#app').innerHTML = `<div class="panel"><h2>Couldn't read Historical Data</h2><p class="muted">${esc(e.message)}</p><button class="btn" data-act="vid-review">Try again</button></div>`; return; }
  const fresh = VR.items.filter(x => !x.comment).length;
  $('#app').innerHTML = `<div class="panel">
    <button class="text-btn" data-act="back-to-log">← Back to logging</button>
    <h2 style="margin-top:8px">Exercise videos</h2>
    <p class="muted small">${VR.items.length ? `${fresh ? `<b>${fresh} new</b> · ` : ''}Uncommented first. Your comment shows on that exercise's card for the trainee.` : 'No videos yet. Turn on “Exercise videos for the trainee” in the Plan tab, and the trainee can add one from an exercise card.'}</p>
    ${VR.items.map((x, k) => `<div class="vr-item">
      <div class="row-sb" style="display:flex;justify-content:space-between;align-items:center;gap:8px"><b>${esc(cap(x.exercise))}</b><span class="vr-tag ${x.comment ? 'ok' : ''}">${x.comment ? 'Commented' : 'New'}</span></div>
      <div class="muted small">${esc(vrDate(x.date))} · ${esc(x.day)}${x.sets.length ? ` · ${esc(x.sets.join(', '))}` : ''}</div>
      <a class="text-btn" href="${esc(x.link)}" target="_blank" rel="noopener" style="display:inline-block;margin-top:6px">▶ Watch</a>
      <textarea rows="2" data-vr="${k}" placeholder="Comment for the trainee" dir="auto">${esc(x.comment)}</textarea>
      <button class="btn ghost block" data-act="vr-save" data-k="${k}" style="margin-top:8px">${x.comment ? 'Update comment' : 'Save comment'}</button>
    </div>`).join('')}
  </div>`;
}
async function vrSave(k) {
  const x = VR.items[k]; if (!x || VR.busy) return;
  const text = (document.querySelector(`[data-vr="${k}"]`)?.value || '').trim();
  if (text === x.comment) return toast('Nothing changed');
  VR.busy = true;
  try {
    await ensureHistCol('ptComment');
    const H = state.model.history, M = H.map;
    // the row may have moved since the list was read: check it still holds this video
    const [chk] = await state.ds.batchGet(state.sheet.id, [`${q(H.title)}!${colLetter(M.video)}${x.sheetRow}:${colLetter(M.video)}${x.sheetRow}`]);
    if (String(chk?.[0]?.[0] ?? '').trim() !== x.link) { toast('Historical Data changed. Reloading the list…', 3000); return renderVideoReview(); }
    await state.ds.update(state.sheet.id, `${q(H.title)}!${colLetter(M.ptComment)}${x.sheetRow}`, [[text]], 'RAW');
    x.comment = text;
    toast(text ? 'Comment saved. The trainee sees it on that exercise.' : 'Comment removed', 3000);
    refreshModelQuiet();
    renderVideoReview();
  } catch (e) {
    toast(e instanceof AuthError ? 'Your Google sign-in expired. Sign in again and retry.' : `Couldn't save: ${e.message}`, 4000);
  } finally { VR.busy = false; }
}

/* ----------------------------------- trainee: my videos ----------------------------------- */
// The trainee's own clips, newest first, with the PT's comment. Delete sends the clip to their Drive
// trash (restorable there for 30 days), marks the sheet cell and clears the PT's comment on it, so it leaves every list.
const VID_DELETED = 'deleted by trainee';
async function renderMyVideos() {
  setChrome({ menu: true });
  renderLoading('Reading your videos…');
  try { VR.items = (await vrLoad()).sort((a, b) => b.date.localeCompare(a.date) || b.sheetRow - a.sheetRow); }
  catch (e) { if (e instanceof AuthError) return renderSignin(e.message); $('#app').innerHTML = `<div class="panel"><h2>Couldn't read your videos</h2><p class="muted">${esc(e.message)}</p><button class="btn" data-act="my-videos">Try again</button></div>`; return; }
  const n = VR.items.length, c = VR.items.filter(x => x.comment).length;
  $('#app').innerHTML = `<div class="panel">
    <button class="text-btn" data-act="back-to-log">← Back to logging</button>
    <h2 style="margin-top:8px">My videos</h2>
    <p class="muted small">${n ? `${n} video${n === 1 ? '' : 's'} · ${c} with a comment from your PT` : 'No videos yet. Add one with 🎥 Video on an exercise card.'}</p>
    ${VR.items.map((x, k) => `<div class="vr-item">
      <div style="display:flex;justify-content:space-between;align-items:baseline;gap:8px"><b>${esc(cap(x.exercise))}</b><span class="muted small">${esc(vrDate(x.date))}</span></div>
      <div class="muted small">${esc(x.day)}${x.sets.length ? ` · ${esc(x.sets.join(', '))}` : ''}</div>
      ${x.comment ? `<p class="note pt-vnote" dir="auto" style="margin:8px 0 0">💬 ${esc(x.comment)}</p>` : '<p class="muted small" style="margin:8px 0 0">Waiting for your PT to watch it</p>'}
      <div style="display:flex;justify-content:space-between;margin-top:8px"><a class="text-btn" href="${esc(x.link)}" target="_blank" rel="noopener">▶ Watch</a><button class="text-btn danger" data-act="my-vid-del" data-k="${k}">Delete</button></div>
    </div>`).join('')}
  </div>`;
}
function confirmDeleteVideo(k) {
  const x = VR.items[k]; if (!x) return;
  openModal(`<h3>Delete this video?</h3>
    <p>${esc(cap(x.exercise))}, ${esc(vrDate(x.date))}. It goes to your Google Drive trash (you can restore it there for 30 days), and your PT can no longer watch it.</p>
    ${x.comment ? '<p class="small muted">Your PT\'s comment on it is deleted too.</p>' : ''}
    <button class="btn danger block" data-act="my-vid-del-yes" data-k="${k}">Delete video</button>
    <button class="btn ghost block" data-act="close" style="margin-top:10px">Keep it</button>`);
}
async function deleteMyVideo(k, force = false) {
  const x = VR.items[k]; if (!x || VR.busy) return;
  VR.busy = true;
  openModal(`<div class="center" style="padding:18px 0"><div class="spinner"></div><b>Deleting the video…</b></div>`, { locked: true });
  try {
    const H = state.model.history, M = H.map, cell = `${q(H.title)}!${colLetter(M.video)}${x.sheetRow}:${colLetter(M.video)}${x.sheetRow}`;
    const [chk] = await state.ds.batchGet(state.sheet.id, [cell]);
    if (String(chk?.[0]?.[0] ?? '').trim() !== x.link) { closeModal(); toast('Historical Data changed. Reloading…', 3000); return renderMyVideos(); }
    if (!force) {
      const r = await trashFile(driveIdOf(x.link));
      if (r === 'later') { store.set('wl:trash', store.get('wl:trash', []).filter(z => z !== driveIdOf(x.link))); if (!tokenValid()) throw new AuthError('expired'); throw new Error('Google Drive didn\'t answer. Check your connection and try again.'); }
      if (r === 'foreign') {
        return openModal(`<h3>The app can't delete this one</h3>
          <p>Either it's already gone from Google Drive, or it was uploaded from another Google account. If the link below still opens, anyone who has it can still watch the video, and only the account that uploaded it can delete it, in Google Drive.</p>
          <a class="btn ghost block" href="${esc(x.link)}" target="_blank" rel="noopener" style="display:block;text-align:center;text-decoration:none">Check the link</a>
          <button class="btn danger block" data-act="my-vid-del-force" data-k="${k}" style="margin-top:10px">Remove it from the app only</button>
          <button class="btn ghost block" data-act="close" style="margin-top:10px">Keep it</button>`);
      }
    }
    await state.ds.update(state.sheet.id, cell, [[VID_DELETED]], 'RAW');
    if ('ptComment' in M && x.comment) await state.ds.update(state.sheet.id, `${q(H.title)}!${colLetter(M.ptComment)}${x.sheetRow}:${colLetter(M.ptComment)}${x.sheetRow}`, [['']], 'RAW');   // its comment goes with it
    closeModal(); toast(force ? 'Removed from the app' : 'Video deleted. It\'s in your Google Drive trash for 30 days.', 3500);
    refreshModelQuiet();
    renderMyVideos();
  } catch (e) {
    openModal(`<div class="result err"><div class="r-icon" aria-hidden="true">!</div><h3>Not deleted</h3>
      <p>${e instanceof AuthError ? 'Your Google sign-in expired. Sign in again and retry.' : esc(e.message)}</p>
      <button class="btn block" data-act="close">OK</button></div>`, { locked: true });
  } finally { VR.busy = false; }
}

document.addEventListener('click', ev => {
  const t = ev.target.closest('[data-act]'); if (!t) return;
  switch (t.dataset.act) {
    case 'my-vid-del': confirmDeleteVideo(Number(t.dataset.k)); break;
    case 'my-vid-del-force': deleteMyVideo(Number(t.dataset.k), true); break;
    case 'my-vid-del-yes': deleteMyVideo(Number(t.dataset.k)); break;
    case 'vid-big-ok': { const p = VID.pending; VID.pending = null; closeModal(); if (p) uploadVideo(state.entries[p.i], p.f); break; }
    case 'vid-remove-yes': closeModal(); removeVideo(Number(t.dataset.i), true); break;
    case 'vr-save': vrSave(Number(t.dataset.k)); break;
  }
});
