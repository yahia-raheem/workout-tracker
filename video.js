/* =====================================================================================
   Exercise videos. The trainee records (or picks) a clip on an exercise card; it's uploaded to a
   "Workout Log videos" folder in their own Google Drive, set to "anyone with the link can view",
   and the link is saved with the workout (Historical Data → Video, on that exercise's first row).
   The PT watches it from ☰ → Exercise videos and leaves a comment (→ PT Comment on the same row),
   which the trainee sees on that exercise's card. Nothing is ever deleted by the app.
   Loaded only when a video button is used.
   ===================================================================================== */
const DRIVE_API = 'https://www.googleapis.com/drive/v3/';
const DRIVE_UPLOAD = 'https://www.googleapis.com/upload/drive/v3/files';
const VID_FOLDER = 'Workout Log videos';
const VID_WARN_BYTES = 300 * 1048576;
const VID = { xhr: new Map(), folderId: null };
const mbOf = b => Math.max(1, Math.round(b / 1048576));

/* ----------------------------------- picking ----------------------------------- */
function pickVideo(i) {
  const e = state.entries[i]; if (!e) return;
  if (e.video?.state === 'uploading') return toast('A video is already uploading for this exercise.');
  if (state.offline || !navigator.onLine) return openModal(`<h3>Videos need a connection</h3><p>Uploading a video needs internet. You can keep logging; add the video once you have a signal.</p><button class="btn block" data-act="close">OK</button>`);
  const inp = Object.assign(document.createElement('input'), { type: 'file', accept: 'video/*' });
  inp.style.display = 'none'; document.body.appendChild(inp);
  inp.addEventListener('change', () => { const f = inp.files?.[0]; inp.remove(); if (f) checkVideo(i, f); });
  inp.click();
}
function checkVideo(i, f) {
  const e = state.entries[i];
  const replace = e.video?.state === 'done' ? '<p class="small muted">It replaces the video already attached to this exercise. That clip stays in your Drive.</p>' : '';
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
async function uploadVideo(e, f) {
  VID_FILES.set(e.uid, f);
  e.video = { name: f.name, size: f.size, state: 'uploading', pct: 0 };
  refreshVideoBlock(e); saveDraft();
  try {
    const r = DEMO ? await demoUpload(e, f) : await driveUpload(e, f);
    if (e.video?.state !== 'uploading') return;                     // cancelled meanwhile
    Object.assign(e.video, { state: 'done', pct: 100, fileId: r.id, link: r.link });
    VID_FILES.delete(e.uid);
    refreshVideoBlock(e); saveDraft();
    toast(`${cap(e.exercise)} video uploaded`);
  } catch (err) {
    if (!e.video || e.video.state !== 'uploading') return;
    if (err.full) { e.video = null; VID_FILES.delete(e.uid); refreshVideoBlock(e); saveDraft(); return driveFullModal(err.full, f.size); }
    Object.assign(e.video, { state: 'error', err: err instanceof AuthError ? 'Your Google sign-in expired. Sign in again (☰ → Sign out, then in) and tap Retry.' : (err.message || 'The upload stopped.') + ' Tap Retry.' });
    refreshVideoBlock(e); saveDraft();
  }
}
function retryVideo(i) { const e = state.entries[i], f = e && VID_FILES.get(e.uid); if (f) uploadVideo(e, f); else pickVideo(i); }
function cancelVideo(i) {
  const e = state.entries[i]; if (!e) return;
  VID.xhr.get(e.uid)?.abort(); VID.xhr.delete(e.uid); VID_FILES.delete(e.uid);
  e.video = null; refreshVideoBlock(e); saveDraft();
}
function removeVideo(i) {
  const e = state.entries[i]; if (!e) return;
  const was = e.video?.state === 'done';
  VID_FILES.delete(e.uid); e.video = null; refreshVideoBlock(e); saveDraft();
  if (was) toast('Removed from this workout. The clip stays in your Drive.', 3500);
}
function driveFullModal(free, size) {
  openModal(`<div class="result err"><div class="r-icon" aria-hidden="true">!</div><h3>Your Google Drive is full</h3>
    <p>${size && free != null ? `This clip is ${mbOf(size)} MB and your Drive has ${free < 1048576 ? 'less than 1' : mbOf(free)} MB free. ` : ''}Free up space in Google Drive (or get more storage), then try again.</p>
    <p class="small muted">Your workout still saves without the video.</p>
    <button class="btn block" data-act="close">OK</button></div>`);
}

// Drive: check space → find or make the folder → resumable upload (resumes after a dropped signal) → share by link.
async function driveUpload(e, f) {
  try {
    const quota = await gfetch(`${DRIVE_API}about?fields=storageQuota`);
    const lim = Number(quota.storageQuota?.limit), used = Number(quota.storageQuota?.usage);
    if (lim > 0 && lim - used < f.size) throw Object.assign(new Error('Drive full'), { full: Math.max(0, lim - used) });
  } catch (err) { if (err.full != null || err instanceof AuthError) throw err; }   // no quota info: let the upload decide
  const folder = await videoFolder();
  const d = new Date(), date = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const ext = (f.name.match(/\.[a-z0-9]{2,4}$/i) || ['.mp4'])[0].toLowerCase();
  const name = `${date} ${state.day} – ${e.exercise}${ext}`.replace(/[\\/]/g, '-');
  const type = f.type || 'video/mp4';
  const init = await fetch(`${DRIVE_UPLOAD}?uploadType=resumable&fields=id,webViewLink`, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + state.token, 'Content-Type': 'application/json; charset=UTF-8', 'X-Upload-Content-Type': type, 'X-Upload-Content-Length': String(f.size) },
    body: JSON.stringify({ name, parents: [folder], mimeType: type, description: `Workout Log: ${e.exercise}, ${state.day}, ${date}` }),
  });
  if (init.status === 401) { state.token = null; throw new AuthError('Your Google session expired.'); }
  if (!init.ok) throw await driveError(init);
  const session = init.headers.get('Location');
  if (!session) throw new Error('Google Drive didn\'t start the upload.');
  let from = 0, tries = 0, file = null;
  while (!file) {
    try { file = await putChunk(e, session, f, from); }
    catch (err) {
      if (err.full != null || err instanceof AuthError || err.cancelled || ++tries > 6) throw err;
      await waitOnline(); await sleep(1500 * tries);
      from = await uploadedSoFar(session, f.size);                     // ask Drive how much arrived, continue from there
      if (from === f.size) file = await finishedFile(session, f.size);
    }
  }
  await gfetch(`${DRIVE_API}files/${file.id}/permissions`, { method: 'POST', body: JSON.stringify({ type: 'anyone', role: 'reader' }) });
  return { id: file.id, link: file.webViewLink || `https://drive.google.com/file/d/${file.id}/view` };
}
function putChunk(e, session, f, from) {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest(); VID.xhr.set(e.uid, x);
    x.open('PUT', session);
    if (from > 0) x.setRequestHeader('Content-Range', `bytes ${from}-${f.size - 1}/${f.size}`);
    x.upload.onprogress = ev => { if (!ev.lengthComputable || !e.video) return; const pct = Math.min(99, Math.floor((from + ev.loaded) / f.size * 100)); if (pct !== e.video.pct) { e.video.pct = pct; refreshVideoBlock(e); } };
    x.onload = () => {
      VID.xhr.delete(e.uid);
      if (x.status === 200 || x.status === 201) { try { resolve(JSON.parse(x.responseText)); } catch { reject(new Error('Unexpected answer from Google Drive.')); } }
      else if (x.status === 401) { state.token = null; reject(new AuthError('Your Google session expired.')); }
      else { let body = {}; try { body = JSON.parse(x.responseText); } catch {} reject(driveErrorOf(x.status, body)); }
    };
    x.onerror = () => { VID.xhr.delete(e.uid); reject(new Error('The connection dropped.')); };
    x.onabort = () => { VID.xhr.delete(e.uid); reject(Object.assign(new Error('Cancelled'), { cancelled: true })); };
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
async function demoUpload(e, f) {
  if (window.__demoDriveFree != null && window.__demoDriveFree < f.size) throw Object.assign(new Error('Drive full'), { full: window.__demoDriveFree });
  for (let p = 10; p < 100; p += 15) { await sleep(120); if (e.video?.state !== 'uploading') throw Object.assign(new Error('Cancelled'), { cancelled: true }); e.video.pct = p; refreshVideoBlock(e); }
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
  if (!('video' in M)) return items;
  rows.forEach((r, k) => {
    if (k <= H.headerRow) return;
    const link = String(r[M.video] ?? '').trim(); if (!link) return;
    const date = String(r[M.date] ?? '').trim(), day = String(r[M.day] ?? '').trim(), ex = String(r[M.exercise] ?? '').trim();
    const sets = rows.filter((x, kk) => kk > H.headerRow && String(x[M.date] ?? '').trim() === date && norm(x[M.day]) === norm(day) && norm(x[M.exercise]) === norm(ex))
      .map(x => `${typeLetter(setTypeOf(x[M.setType])) ? typeLetter(setTypeOf(x[M.setType])) + ' ' : ''}${String(x[M.actualReps] ?? '').trim() || '–'}×${String(x[M.actualWgt] ?? '').trim() || 0}`);
    items.push({ sheetRow: k + 1, date, day, exercise: ex, link, comment: 'ptComment' in M ? String(r[M.ptComment] ?? '').trim() : '', sets });
  });
  return items.sort((a, b) => (!!a.comment - !!b.comment) || b.date.localeCompare(a.date));
}
const vrDate = s => { const d = typeof toDay === 'function' ? toDay(s) : null; return d && !isNaN(d) ? d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }) : s; };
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

document.addEventListener('click', ev => {
  const t = ev.target.closest('[data-act]'); if (!t) return;
  switch (t.dataset.act) {
    case 'vid-big-ok': { const p = VID.pending; VID.pending = null; closeModal(); if (p) uploadVideo(state.entries[p.i], p.f); break; }
    case 'vr-save': vrSave(Number(t.dataset.k)); break;
  }
});
