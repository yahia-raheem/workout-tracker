/* =====================================================================================
   Past workouts and Body measurements. Both open from the menu, for the trainee and the PT,
   and load only when opened.

   Past workouts: Historical Data grouped into sessions (same date + day + plan). A session can be
   edited in place (reps, weight, notes, date) or have sets / the whole session deleted. Before
   writing, the tab is read again and every row is checked against what was shown; if anything
   moved, nothing is written.

   Body measurements: adds (or corrects) a row in Body Data. Only the typed columns are written
   (Date … Hips); BMI, Body Fat % and the rest are the sheet's own formulas and are never touched.
   ===================================================================================== */
const HX = { sessions: [], shown: 15, cur: null, busy: false };
const BX = { info: null, edit: null, busy: false };

const hxRaw = range => (state.ds.batchGetRaw || state.ds.batchGet).call(state.ds, state.sheet.id, [range]).then(r => r[0] || []);
const hxNum = v => { const t = String(v ?? '').trim().replace(',', '.'); return t === '' ? '' : Number(t); };
const hxBad = v => v !== '' && !Number.isFinite(v);
const hxDate = s => { const d = typeof toDay === 'function' ? toDay(s) : new Date(`${s}T12:00:00`); return d && !isNaN(d) ? d : null; };
const hxIso = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const hxFmt = s => { const d = hxDate(s); return d ? d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' }) : String(s || '—'); };
const hxClean = v => { const n = Number(v); return v === '' || v === null || v === undefined ? '' : Number.isFinite(n) ? String(+n.toFixed(2)) : String(v); };

/* ----------------------------------- loading ----------------------------------- */
async function hxLoad() {
  const H = state.model.history;
  const rows = rawAsText(await hxRaw(`${q(H.title)}!A1:Z`));
  syncHistCols(rows);
  const M = H.map, by = new Map();
  rows.forEach((r, i) => {
    if (i <= H.headerRow) return;
    const ex = String(r[M.exercise] ?? '').trim(); if (!ex) return;
    const date = String(r[M.date] ?? '').trim(), day = String(r[M.day] ?? '').trim(), plan = String(r[M.plan] ?? '').trim();
    const key = `${date}|${norm(day)}|${norm(plan)}`;
    if (!by.has(key)) by.set(key, { key, date, day, plan, rows: [] });
    by.get(key).rows.push({ sheetRow: i + 1, category: String(r[M.category] ?? '').trim(), exercise: ex, set: String(r[M.set] ?? '').trim(),
      reps: hxClean(r[M.actualReps]), wgt: hxClean(r[M.actualWgt]), notes: String(r[M.notes] ?? '').trim(), type: 'setType' in M ? setTypeOf(r[M.setType]) : '', video: 'video' in M ? String(r[M.video] ?? '').trim() : '', ptComment: 'ptComment' in M ? String(r[M.ptComment] ?? '').trim() : '', print: hxPrint(r, M) });
  });
  HX.sessions = [...by.values()].sort((a, b) => ((hxDate(b.date) || 0) - (hxDate(a.date) || 0)) || (b.rows[0].sheetRow - a.rows[0].sheetRow));
}
// What a row looked like when it was shown: checked again right before writing.
const hxPrint = (r, M) => ['date', 'day', 'exercise', 'set', 'actualReps', 'actualWgt', 'notes', 'video', 'ptComment'].map(k => String(r[M[k]] ?? '').trim()).join('␟');

/* ----------------------------------- the list ----------------------------------- */
async function renderPastWorkouts(keepPlace) {
  setChrome({ menu: true });
  if (!state.model?.history) return toast('This sheet has no Historical Data tab', 4000);
  if (!keepPlace) { HX.shown = 15; renderLoading('Reading your past workouts…'); }
  try { await hxLoad(); }
  catch (e) { if (e instanceof AuthError) return renderSignin(e.message); $('#app').innerHTML = `<div class="panel"><h2>Couldn't read Historical Data</h2><p class="muted">${esc(e.message)}</p><button class="btn" data-act="hx-workouts">Try again</button> <button class="text-btn" data-act="back-to-log">← Back to logging</button></div>`; return; }
  HX.cur = null;
  const list = HX.sessions.slice(0, HX.shown);
  let month = '';
  const items = list.map((s, k) => {
    const d = hxDate(s.date), mk = d ? d.toLocaleDateString('en-GB', { month: 'long', year: 'numeric' }) : 'No date';
    const head = mk !== month ? `<div class="hx-month">${esc(month = mk)}</div>` : '';
    return head + `<button class="hx-item" data-act="hx-open" data-k="${k}"><span><b>${esc(hxFmt(s.date))}</b><small>${esc(hxSummary(s))}</small></span><span aria-hidden="true">›</span></button>`;
  }).join('');
  $('#app').innerHTML = `<div class="panel">
    <button class="text-btn" data-act="back-to-log">← Back to logging</button>
    <h2 style="margin-top:8px">Past workouts</h2>
    <p class="muted small">Newest first. Tap a workout to see it, fix a typo or delete it.</p>
    ${items || '<p class="muted">No workouts saved yet.</p>'}
    ${HX.sessions.length > HX.shown ? `<button class="btn ghost block" data-act="hx-more" style="margin-top:12px">Show older</button>` : ''}
  </div>`;
}
function hxSummary(s) {
  const ex = new Set(s.rows.map(r => norm(r.exercise))).size, cardio = s.rows.filter(r => isCardioCat(r.category));
  const min = Math.round(cardio.reduce((n, r) => n + (Number(r.reps) || 0), 0));
  const parts = [s.day || '—'];
  if (cardio.length === s.rows.length) parts.push(`cardio ${min} min`);
  else { parts.push(`${ex} exercise${ex === 1 ? '' : 's'}`, `${s.rows.length} set${s.rows.length === 1 ? '' : 's'}`); if (min) parts.push(`${min} min cardio`); }
  return parts.join(' · ');
}

/* ----------------------------------- one workout ----------------------------------- */
function hxOpen(k) {
  const s = HX.sessions[k]; if (!s) return;
  HX.cur = { k, s, date: hxIso(hxDate(s.date) || new Date()), vals: new Map(s.rows.map(r => [r.sheetRow, { reps: r.reps, wgt: r.wgt, notes: r.notes, type: r.type }])), del: new Set(), added: [], seq: 0 };
  renderWorkout(); window.scrollTo({ top: 0 });
}
const hxChanged = (r, v) => v.reps !== r.reps || v.wgt !== r.wgt || v.notes !== r.notes || (v.type || '') !== (r.type || '');
const hxWas = (r, cardio) => `Changed · was ${[r.type, r.reps && `${r.reps} ${cardio ? 'min' : 'reps'}`, !cardio && r.wgt && `${r.wgt} kg`, r.notes && `“${r.notes}”`].filter(Boolean).join(', ') || 'empty'}`;
const hxTypeSel = (v, attrs, cardio) => cardio ? '' : `<select class="hx-type" data-hx="type" ${attrs} aria-label="Set type">${SET_TYPES.map(([t, l]) => `<option value="${t}" ${(v || '') === t ? 'selected' : ''}>${l}</option>`).join('')}</select>`;
// Exercises in order: the saved ones, then any added in this edit.
function hxGroups() {
  const c = HX.cur, groups = [];
  const g = (ex, cat) => { let x = groups.find(y => norm(y.ex) === norm(ex)); if (!x) groups.push(x = { ex, cat, rows: [], added: [] }); return x; };
  c.s.rows.forEach(r => g(r.exercise, r.category).rows.push(r));
  c.added.forEach(a => g(a.exercise, a.category).added.push(a));
  return groups;
}
function renderWorkout() {
  const c = HX.cur, s = c.s;
  const body = hxGroups().map(g => {
    const cardio = isCardioCat(g.cat), unit = cardio ? 'round' : 'set';
    const saved = g.rows.map(r => {
      const v = c.vals.get(r.sheetRow), gone = c.del.has(r.sheetRow), ch = !gone && hxChanged(r, v);
      const dis = gone ? 'disabled' : '', id = `data-r="${r.sheetRow}"`;
      return `<div class="hx-set ${gone ? 'gone' : ''} ${ch ? 'chg' : ''}">
        <span class="muted">${esc(r.set)}</span>
        <input inputmode="decimal" data-hx="reps" ${id} value="${esc(v.reps)}" aria-label="Set ${esc(r.set)} ${cardio ? 'minutes' : 'reps'}" ${dis}>
        ${cardio ? '<span></span>' : `<input inputmode="decimal" data-hx="wgt" ${id} value="${esc(v.wgt)}" aria-label="Set ${esc(r.set)} weight" ${dis}>`}
        <button class="hx-del" data-act="hx-del" ${id} aria-label="${gone ? 'Keep' : 'Delete'} set ${esc(r.set)}">${gone ? 'Undo' : '🗑'}</button>
        <div class="hx-meta">${hxTypeSel(v.type, `${id} ${dis}`, cardio)}<input class="hx-note" data-hx="notes" ${id} value="${esc(v.notes)}" placeholder="${cardio ? 'Details (distance, level…)' : 'Note'}" aria-label="Set ${esc(r.set)} note" ${dis}></div>
        ${gone ? '<small class="hx-was">Will be deleted</small>' : ch ? `<small class="hx-was">${esc(hxWas(r, cardio))}</small>` : ''}
      </div>`;
    }).join('');
    const added = g.added.map(a => {
      const id = `data-n="${a.id}"`;
      return `<div class="hx-set new">
        <span class="muted">${a.set}</span>
        <input inputmode="decimal" data-hx="reps" ${id} value="${esc(a.reps)}" placeholder="${cardio ? 'min' : 'reps'}" aria-label="New ${unit} ${a.set} ${cardio ? 'minutes' : 'reps'}">
        ${cardio ? '<span></span>' : `<input inputmode="decimal" data-hx="wgt" ${id} value="${esc(a.wgt)}" placeholder="kg" aria-label="New ${unit} ${a.set} weight">`}
        <button class="hx-del" data-act="hx-unadd" ${id} aria-label="Remove new ${unit} ${a.set}">✕</button>
        <div class="hx-meta">${hxTypeSel(a.type, id, cardio)}<input class="hx-note" data-hx="notes" ${id} value="${esc(a.notes)}" placeholder="${cardio ? 'Details (distance, level…)' : 'Note'}" aria-label="New ${unit} ${a.set} note"></div>
        <small class="hx-was">New</small>
      </div>`;
    }).join('');
    const vid = g.rows.filter(hxHasVideo).map(vr => `<div class="hx-vid"><a class="text-btn" href="${esc(vr.video)}" target="_blank" rel="noopener">▶ Watch video</a>${vr.ptComment ? `<p class="small" dir="auto">💬 PT: ${esc(vr.ptComment)}</p>` : ''}</div>`).join('');
    return `<div class="hx-ex"><div class="hx-ex-name">${esc(cap(g.ex))} <span class="muted small">${esc(g.cat)}</span></div>${vid}
      <div class="hx-set head"><span>${cardio ? 'Rnd' : 'Set'}</span><span>${cardio ? 'Min' : 'Reps'}</span><span>${cardio ? '' : 'Kg'}</span><span></span></div>
      ${saved}${added}
      <button class="text-btn hx-add" data-act="hx-add-set" data-ex="${esc(g.ex)}" data-cat="${esc(g.cat)}">+ Add ${unit}</button></div>`;
  }).join('');
  const n = hxChanges();
  $('#app').innerHTML = `<div class="panel">
    <button class="text-btn" data-act="hx-back">← Past workouts</button>
    <h2 style="margin-top:8px">${esc(s.day || 'Workout')}</h2>
    <p class="muted small">${esc(hxFmt(s.date))}${s.plan ? ` · ${esc(s.plan.trim())}` : ''}</p>
    <div class="field"><label for="hxDate">Date</label><input id="hxDate" type="date" data-hx="date" value="${esc(c.date)}"></div>
    ${body}
    <button class="btn ghost block" data-act="hx-add-ex" style="margin-top:14px">+ Add exercise</button>
    <button class="btn block" data-act="hx-save" style="margin-top:10px">${n ? `Save ${n} change${n === 1 ? '' : 's'}` : 'Save changes'}</button>
    <button class="btn ghost block hx-danger" data-act="hx-del-all" style="margin-top:10px">Delete this workout</button>
  </div>`;
}
function hxChanges() {
  const c = HX.cur; if (!c) return 0;
  let n = c.del.size + c.added.length + (c.date !== hxIso(hxDate(c.s.date) || new Date(0)) ? 1 : 0);
  c.s.rows.forEach(r => { if (!c.del.has(r.sheetRow) && hxChanged(r, c.vals.get(r.sheetRow))) n++; });
  return n;
}
// The next set number for an exercise: after its saved sets (deleted ones too, so numbers don't repeat) and the new ones.
function hxAddSet(ex, cat) {
  const c = HX.cur, nums = [...c.s.rows.filter(r => norm(r.exercise) === norm(ex)).map(r => parseInt(r.set) || 0), ...c.added.filter(a => norm(a.exercise) === norm(ex)).map(a => a.set)];
  const last = c.added.filter(a => norm(a.exercise) === norm(ex)).pop() || [...c.s.rows].reverse().find(r => norm(r.exercise) === norm(ex) && !c.del.has(r.sheetRow));
  const lv = last ? (last.sheetRow ? c.vals.get(last.sheetRow) : last) : null;
  c.added.push({ id: ++c.seq, exercise: ex, category: cat, set: Math.max(0, ...nums) + 1, reps: '', wgt: isCardioCat(cat) ? '' : (lv?.wgt || ''), notes: '', type: '' });
  renderWorkout();
  document.querySelector(`[data-hx="reps"][data-n="${c.seq}"]`)?.focus();
}
function hxPickExercise() {
  const m = state.model, cats = m.categories;
  if (!m.library.length) return toast('The Settings library is empty.');
  const start = HX.cur.s.day === OTHER && cats.find(isCardioCat) || cats[0];
  openModal(`<h3>Add an exercise</h3>
    <p class="muted small" style="margin-top:-6px">It's added to ${esc(HX.cur.s.day || 'this workout')} on ${esc(hxFmt(HX.cur.date))}.</p>
    <div class="field"><label for="hxCat">Category</label><select id="hxCat">${cats.map(c => `<option ${c === start ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select></div>
    <div class="field"><label for="hxEx">Exercise</label><select id="hxEx"></select></div>
    <div class="row"><button class="btn" data-act="hx-add-ex-ok">Add</button><button class="btn ghost" data-act="close">Cancel</button></div>`);
  const fill = () => { const c = norm($('#hxCat').value); $('#hxEx').innerHTML = m.library.map((it, i) => ({ it, i })).filter(x => norm(x.it.category) === c).sort((a, b) => a.it.exercise.localeCompare(b.it.exercise)).map(x => `<option value="${x.i}">${esc(x.it.exercise)}</option>`).join(''); };
  $('#hxCat').addEventListener('change', fill); fill();
}

/* ----------------------------------- saving ----------------------------------- */
const hxHasVideo = r => /^https?:\/\//i.test(r.video || '');
// Deleting a set that carries the exercise's video: the video and the PT's comment move to another set of that
// exercise. With none left, the video goes too (lost) → Drive trash.
function hxVideoMoves(del, added) {
  const s = HX.cur.s, moves = [], lost = [], used = new Set();
  s.rows.filter(r => del.has(r.sheetRow) && hxHasVideo(r)).forEach(r => {
    const ok = x => norm(x.exercise) === norm(r.exercise) && !used.has(x) && !hxHasVideo(x);
    const to = s.rows.find(x => !del.has(x.sheetRow) && ok(x)) || added.find(ok);
    if (to) { used.add(to); moves.push({ from: r, to }); } else lost.push(r);
  });
  return { moves, lost };
}
const hxLostText = lost => `The ${lost.map(r => `<b>${esc(cap(r.exercise))}</b>`).join(', ')} video${lost.length > 1 ? 's go' : ' goes'} to the Google Drive trash${lost.some(r => r.ptComment) ? ', and the PT\'s comment is deleted' : ''}.`;
async function hxSave({ deleteAll = false, sure = false } = {}) {
  const c = HX.cur; if (!c || HX.busy) return;
  const s = c.s, M = state.model.history.map, H = state.model.history;
  const del = deleteAll ? new Set(s.rows.map(r => r.sheetRow)) : new Set(c.del);
  const added = deleteAll ? [] : c.added;
  const dateChanged = !deleteAll && c.date !== hxIso(hxDate(s.date) || new Date(0));
  if (!deleteAll) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(c.date) || !hxDate(c.date)) return toast('Pick a date for this workout');
    const check = (label, v, isNew) => {
      const rp = hxNum(v.reps), wg = hxNum(v.wgt);
      if (hxBad(rp) || hxBad(wg)) return `${label}: use numbers only`;
      if (rp === '' && wg === '') return `${label} is empty. ${isNew ? 'Fill it in or remove it (✕).' : 'Delete the set instead.'}`;
    };
    for (const r of s.rows) { if (del.has(r.sheetRow)) continue; const e = check(`${cap(r.exercise)}, set ${r.set}`, c.vals.get(r.sheetRow)); if (e) return toast(e, 3500); }
    for (const a of added) { const e = check(`${cap(a.exercise)}, new set ${a.set}`, a, true); if (e) return toast(e, 3500); }
  }
  const upd = s.rows.filter(r => !del.has(r.sheetRow)).filter(r => dateChanged || hxChanged(r, c.vals.get(r.sheetRow)));
  if (!upd.length && !del.size && !added.length) return toast('Nothing changed');
  const { moves, lost } = hxVideoMoves(del, added);
  if (lost.length && !deleteAll && !sure) {
    return openModal(`<h3>Delete the video too?</h3><p>No sets are left for ${lost.length > 1 ? 'these exercises' : 'this exercise'}. ${hxLostText(lost)}</p>
      <button class="btn danger block" data-act="hx-save-sure">Save and delete</button>
      <button class="btn ghost block" data-act="close" style="margin-top:10px">Go back</button>`);
  }
  HX.busy = true;
  openModal(`<div class="center" style="padding:18px 0"><div class="spinner"></div><b>${deleteAll ? 'Deleting the workout…' : 'Saving changes…'}</b><p class="muted small">Keep this page open.</p></div>`, { locked: true });
  try {
    // 1. Has anything moved since the workout was shown?
    const fresh = rawAsText(await hxRaw(`${q(H.title)}!A1:Z`));
    const moved = s.rows.some(r => hxPrint(fresh[r.sheetRow - 1] || [], M) !== r.print);
    if (moved) {
      openModal(`<div class="result err"><div class="r-icon" aria-hidden="true">!</div><h3>Nothing was changed</h3>
        <p>Historical Data changed since you opened this workout (a new save, or an edit in the sheet), so the rows might not line up any more.</p>
        <button class="btn block" data-act="hx-reload">Reload past workouts</button></div>`, { locked: true });
      return;
    }
    // 2. Edits (rows don't move), then new sets at the end of the tab, then deletions from the bottom up.
    if (!('setType' in M) && upd.some(r => c.vals.get(r.sheetRow).type)) {
      const meta = await state.ds.meta(state.sheet.id);
      await ensureSetTypeCol(state.sheet.id, meta.sheets.find(t => t.sheetId === H.sheetId));
    }
    const cols = Object.values(M), minCol = Math.min(...cols), maxCol = Math.max(...cols);
    const data = upd.map(r => {
      const v = c.vals.get(r.sheetRow), row = Array(maxCol - minCol + 1).fill(null);
      row[M.date - minCol] = c.date; row[M.actualReps - minCol] = hxNum(v.reps); row[M.actualWgt - minCol] = hxNum(v.wgt); row[M.notes - minCol] = asText(v.notes);
      if ('setType' in M) row[M.setType - minCol] = v.type || '';
      return { range: `${q(H.title)}!${colLetter(minCol)}${r.sheetRow}:${colLetter(maxCol)}${r.sheetRow}`, values: [row] };
    });
    moves.filter(m => m.to.sheetRow).forEach(m => {
      const put = (k, v) => k in M && data.push({ range: `${q(H.title)}!${colLetter(M[k])}${m.to.sheetRow}:${colLetter(M[k])}${m.to.sheetRow}`, values: [[v]] });
      put('video', m.from.video); put('ptComment', asText(m.from.ptComment));
    });
    if (data.length) await hxWriteMany(data);
    if (added.length) {
      const plan = state.model.plan || [];
      await writeRows(added.map(a => {
        const p = plan.find(x => norm(x.day) === norm(s.day) && norm(x.exercise) === norm(a.exercise));
        const wgt = hxNum(a.wgt), cardio = isCardioCat(a.category), mv = moves.find(m => m.to === a)?.from;
        return { ...(mv && { video: mv.video, ptComment: mv.ptComment }), date: c.date, day: s.day, category: a.category, exercise: a.exercise, set: a.set, targetReps: p ? num(p.reps) : '',
          actualReps: hxNum(a.reps), targetWgt: cardio ? '' : wgt, actualWgt: cardio ? '' : wgt, notes: a.notes.trim(), plan: s.plan, setType: cardio ? '' : a.type || '' };
      }));
    }
    if (del.size) await state.ds.deleteRows(state.sheet.id, H.sheetId, [...del]);
    const trash = await Promise.all(lost.map(r => trashFile(driveIdOf(r.video))));
    const vNote = trash.includes('foreign') ? ' Its video couldn\'t be deleted from this Google account: if the link still opens, delete it in Google Drive.' : trash.includes('later') ? ' Its video goes to the Drive trash the next time you open the app.' : '';
    await hxRefreshModel();
    const bits = [upd.length && `${upd.length} updated`, added.length && `${added.length} added`, del.size && `${del.size} deleted`].filter(Boolean);
    closeModal(); toast((deleteAll ? 'Workout deleted.' : `Saved: ${bits.join(', ')}.`) + vNote, vNote ? 6000 : 3000);
    if (deleteAll || (del.size === s.rows.length && !added.length)) return renderPastWorkouts(true);
    await renderPastWorkouts(true);
    // reopen the same workout (its rows have new numbers after a deletion)
    const k = HX.sessions.findIndex(x => x.date === c.date && norm(x.day) === norm(s.day) && norm(x.plan) === norm(s.plan));
    if (k >= 0) hxOpen(k);
  } catch (e) {
    const auth = e instanceof AuthError;
    openModal(`<div class="result err"><div class="r-icon" aria-hidden="true">!</div><h3>Not saved</h3>
      <p>${auth ? 'Your Google sign-in expired (it lasts about an hour).' : `Something went wrong: <span class="muted">${esc(e.message)}</span>`}</p>
      <p class="muted small">Reload past workouts to see what's in the sheet now before trying again.</p>
      ${auth ? `<button class="btn block" data-act="hx-reauth">Sign in again</button>` : ''}
      <button class="btn ${auth ? 'ghost ' : ''}block" data-act="hx-reload" style="margin-top:10px">Reload past workouts</button></div>`, { locked: true });
  } finally { HX.busy = false; }
}
async function hxWriteMany(data) {
  if (state.ds.batchUpdateValues) return state.ds.batchUpdateValues(state.sheet.id, data);
  for (const d of data) await state.ds.update(state.sheet.id, d.range, d.values);
}
// Logging, "Previous", the hints and Insights all read the model: reload it after a change.
async function hxRefreshModel() {
  const r = await fetchModel(state.sheet.id);
  state.model = r.model; state.checks = r.checks;
  if (typeof INS !== 'undefined') INS.data = null;
  if (state.day && (state.day === OTHER || state.model.days.includes(state.day)) && !store.get(draftKey(state.day))) state.entries = entriesForDay(state.day);
}

/* =================================== Body measurements =================================== */
const BX_COLS = { date: /^date$/, chest: /^chest/, waist: /^waist/, lleg: /^left leg/, rleg: /^right leg/, larm: /^left arm/, rarm: /^right arm/,
  neck: /^neck/, weight: /^weight/, hips: /^hips?\b/ };
const BX_OUT = { bmi: /^bmi/, bf: /body ?fat/ };
const BX_LABEL = { weight: 'Weight (kg)', waist: 'Waist (cm)', neck: 'Neck (cm)', hips: 'Hips (cm)', chest: 'Chest (cm)', larm: 'Left arm', rarm: 'Right arm', lleg: 'Left leg', rleg: 'Right leg' };
const BX_RANGE = { weight: [25, 300] };    // everything else is centimetres

async function bxLoad() {
  const tab = state.model.bodyTab;
  if (!tab) return null;
  const rows = await hxRaw(`${q(tab.title)}!A1:Z`);
  let hr = -1, map = {}, out = {};
  for (let r = 0; r < Math.min(rows.length, 30); r++) {
    const row = rows[r] || [], m = {};
    for (const [k, re] of Object.entries(BX_COLS)) { const i = row.findIndex(c => re.test(norm(c))); if (i >= 0) m[k] = i; }
    if ('date' in m && 'weight' in m) { hr = r; map = m; for (const [k, re] of Object.entries(BX_OUT)) { const i = row.findIndex(c => re.test(norm(c))); if (i >= 0) out[k] = i; } break; }
  }
  if (hr < 0) return { tab, ok: false };
  const label = re => { const r = rows.slice(0, hr).find(x => (x || []).some(c => re.test(norm(c)))); if (!r) return ''; const i = r.findIndex(c => re.test(norm(c))); return String(r[i + 1] ?? '').trim(); };
  const filled = r => ['date', 'weight'].some(k => String(r?.[map[k]] ?? '').trim() !== '');
  let last = hr;
  const entries = [];
  rows.forEach((r, i) => { if (i <= hr || !filled(r)) return; last = i; entries.push({ sheetRow: i + 1, row: r }); });
  return { tab, ok: true, rows, hr, map, out, last, entries, female: /^f/i.test(label(/biological sex|^sex$|gender/)) };
}
const bxVal = (e, k) => { if (!e || !(k in BX.info.map)) return ''; const v = e.row[BX.info.map[k]]; return k === 'date' ? (hxDate(v) ? hxIso(hxDate(v)) : '') : hxClean(v); };

async function renderBody() {
  setChrome({ menu: true });
  renderLoading('Reading your body measurements…');
  try { BX.info = await bxLoad(); }
  catch (e) { if (e instanceof AuthError) return renderSignin(e.message); $('#app').innerHTML = `<div class="panel"><h2>Couldn't read Body Data</h2><p class="muted">${esc(e.message)}</p><button class="btn" data-act="hx-body">Try again</button> <button class="text-btn" data-act="back-to-log">← Back to logging</button></div>`; return; }
  BX.edit = null;
  bxRender();
}
function bxRender() {
  const I = BX.info;
  if (!I || !I.ok) {
    $('#app').innerHTML = `<div class="panel"><button class="text-btn" data-act="back-to-log">← Back to logging</button>
      <h2 style="margin-top:8px">Body measurements</h2>
      <p class="muted">${I ? `Couldn't find the measurements table (a header row with Date and Weight) in “${esc(I.tab.title)}”.` : 'This sheet has no “Body Data” tab, so measurements can\'t be saved from the app.'}</p></div>`;
    return;
  }
  const last = I.entries[I.entries.length - 1], ed = BX.edit;
  const need = ['weight', 'waist', 'neck', ...(I.female ? ['hips'] : [])].filter(k => k in I.map);
  const field = k => !(k in I.map) ? '' : `<div class="field"><label for="bx-${k}">${esc(BX_LABEL[k])}${need.includes(k) ? ' *' : ''}</label>
    <input id="bx-${k}" data-bx="${k}" inputmode="decimal" value="${esc(ed ? bxVal(ed, k) : '')}" placeholder="${esc(ed ? '' : bxVal(last, k))}"></div>`;
  const recent = I.entries.slice(-6).reverse().map(e => {
    const bf = I.out.bf !== undefined ? Number(e.row[I.out.bf]) : NaN, w = bxVal(e, 'weight');
    return `<button class="hx-item" data-act="bx-edit" data-r="${e.sheetRow}"><span><b>${esc(hxFmt(bxVal(e, 'date')))}</b><small>${w ? `${esc(w)} kg` : ''}${Number.isFinite(bf) ? ` · ${(bf < 1 ? bf * 100 : bf).toFixed(1)}% body fat` : ''}</small></span><span aria-hidden="true">✎</span></button>`;
  }).join('');
  $('#app').innerHTML = `<div class="panel">
    <button class="text-btn" data-act="back-to-log">← Back to logging</button>
    <h2 style="margin-top:8px">${ed ? 'Fix a measurement' : 'Body measurements'}</h2>
    <p class="muted small">${ed ? `Editing the entry from ${esc(hxFmt(bxVal(ed, 'date')))}.` : last ? `Last entry ${esc(hxFmt(bxVal(last, 'date')))}. Grey numbers are last time's.` : 'Your first entry.'} Fields with * are needed for the body-fat calculation.</p>
    <div class="field"><label for="bx-date">Date</label><input id="bx-date" type="date" data-bx="date" value="${esc(ed ? bxVal(ed, 'date') : hxIso(new Date()))}"></div>
    <div class="d-row2">${['weight', 'waist', 'neck', 'hips'].map(field).join('')}</div>
    <div class="d-row2">${['chest'].map(field).join('')}</div>
    <div class="d-row2">${['larm', 'rarm', 'lleg', 'rleg'].map(field).join('')}</div>
    <p class="bx-err small" id="bxErr" hidden></p>
    <button class="btn block" data-act="bx-save">${ed ? 'Save correction' : 'Save measurements'}</button>
    ${ed ? `<button class="btn ghost block" data-act="bx-cancel" style="margin-top:10px">Cancel</button>` : ''}
    ${recent && !ed ? `<div class="hx-month" style="margin-top:18px">Recent · tap to fix</div>${recent}` : ''}
  </div>`;
}
async function bxSave() {
  const I = BX.info, ed = BX.edit; if (!I?.ok || BX.busy) return;
  const v = {}; document.querySelectorAll('[data-bx]').forEach(el => v[el.dataset.bx] = el.value.trim());
  const err = msg => { const el = $('#bxErr'); el.textContent = msg; el.hidden = false; el.scrollIntoView({ block: 'center' }); };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v.date || '')) return err('Pick a date.');
  const need = ['weight', 'waist', 'neck', ...(I.female ? ['hips'] : [])].filter(k => k in I.map);
  const miss = need.filter(k => v[k] === '');
  if (miss.length) return err(`Fill in ${miss.map(k => BX_LABEL[k].replace(/ \(.*\)/, '').toLowerCase()).join(', ')}: the body-fat formula needs ${miss.length === 1 ? 'it' : 'them'}.`);
  for (const k of Object.keys(BX_LABEL)) {
    if (!(k in v) || v[k] === '') continue;
    const n = hxNum(v[k]), [lo, hi] = BX_RANGE[k] || [10, 250];
    if (!Number.isFinite(n) || n < lo || n > hi) return err(`${BX_LABEL[k]} looks wrong (${v[k]}). Use a number between ${lo} and ${hi}.`);
  }
  BX.busy = true;
  openModal(`<div class="center" style="padding:18px 0"><div class="spinner"></div><b>Saving measurements…</b></div>`, { locked: true });
  try {
    const fresh = await bxLoad();
    if (!fresh?.ok || JSON.stringify(fresh.map) !== JSON.stringify(I.map)) throw new Error('The Body Data columns changed. Reload and try again.');
    let row;
    if (ed) {
      const now = fresh.rows[ed.sheetRow - 1] || [];
      if (bxVal({ row: now }, 'date') !== bxVal(ed, 'date') || hxClean(now[I.map.weight]) !== hxClean(ed.row[I.map.weight])) throw new Error('That entry changed in the sheet since you opened it. Reload and try again.');
      row = ed.sheetRow;
    } else {
      row = fresh.last + 2;                                   // the row under the last entry
      const meta = await state.ds.meta(state.sheet.id), tab = meta.sheets.find(s => s.sheetId === I.tab.sheetId);
      if (tab && row > tab.rowCount) await state.ds.addRows(state.sheet.id, tab.sheetId, row - tab.rowCount + 20);
    }
    // Only the typed columns; a null leaves a cell alone (so formulas in between stay).
    const cols = Object.values(I.map), minCol = Math.min(...cols), maxCol = Math.max(...cols);
    const vals = Array(maxCol - minCol + 1).fill(null);
    for (const [k, i] of Object.entries(I.map)) vals[i - minCol] = k === 'date' ? v.date : (v[k] === undefined ? null : hxNum(v[k]));
    await state.ds.update(state.sheet.id, `${q(I.tab.title)}!${colLetter(minCol)}${row}:${colLetter(maxCol)}${row}`, [vals]);
    await hxRefreshModel();
    BX.info = await bxLoad(); BX.edit = null;
    const saved = BX.info.entries.find(e => e.sheetRow === row), bf = saved && BX.info.out.bf !== undefined ? Number(saved.row[BX.info.out.bf]) : NaN;
    const bmi = saved && BX.info.out.bmi !== undefined ? Number(saved.row[BX.info.out.bmi]) : NaN;
    bxRender(); window.scrollTo({ top: 0 });
    try { navigator.vibrate?.(60); } catch {}
    openModal(`<div class="result ok"><div class="r-icon" aria-hidden="true">✓</div><h3>${ed ? 'Correction saved' : 'Measurements saved'}</h3>
      <p>${esc(hxFmt(v.date))} · <b>${esc(v.weight)} kg</b>${Number.isFinite(bmi) ? ` · BMI ${bmi.toFixed(1)}` : ''}${Number.isFinite(bf) ? ` · body fat ${(bf < 1 ? bf * 100 : bf).toFixed(1)}%` : ''}</p>
      <button class="btn block" data-act="close">Done</button></div>`, { locked: true });
  } catch (e) {
    const auth = e instanceof AuthError;
    openModal(`<div class="result err"><div class="r-icon" aria-hidden="true">!</div><h3>Not saved</h3>
      <p>${auth ? 'Your Google sign-in expired (it lasts about an hour).' : esc(e.message)}</p>
      <p class="muted small">What you typed is still on the screen.</p>
      ${auth ? `<button class="btn block" data-act="hx-reauth">Sign in again</button>` : ''}
      <button class="btn ${auth ? 'ghost ' : ''}block" data-act="close" style="margin-top:10px">OK</button></div>`, { locked: true });
  } finally { BX.busy = false; }
}

/* ----------------------------------- events ----------------------------------- */
document.addEventListener('click', async ev => {
  const t = ev.target.closest('[data-act]'); if (!t) return;
  switch (t.dataset.act) {
    case 'hx-open': hxOpen(Number(t.dataset.k)); break;
    case 'hx-more': HX.shown += 15; renderPastWorkouts(true); break;
    case 'hx-back': renderPastWorkouts(true); window.scrollTo({ top: 0 }); break;
    case 'hx-reload': closeModal(); renderPastWorkouts(); break;
    case 'hx-reauth': try { await requestToken(); closeModal(); toast('Signed in again, tap Save'); } catch (e) { toast(e.message); } break;
    case 'hx-del': { const c = HX.cur, r = Number(t.dataset.r); if (!c) break; c.del.has(r) ? c.del.delete(r) : c.del.add(r); renderWorkout(); break; }
    case 'hx-save': hxSave(); break;
    case 'hx-save-sure': hxSave({ sure: true }); break;
    case 'hx-add-set': hxAddSet(t.dataset.ex, t.dataset.cat); break;
    case 'hx-unadd': { const c = HX.cur; if (!c) break; c.added = c.added.filter(a => a.id !== Number(t.dataset.n)); renderWorkout(); break; }
    case 'hx-add-ex': hxPickExercise(); break;
    case 'hx-add-ex-ok': {
      const it = state.model.library[Number($('#hxEx').value)]; if (!it) break;
      closeModal(); hxAddSet(it.exercise, it.category); break;
    }
    case 'hx-del-all': {
      const s = HX.cur?.s; if (!s) break;
      const vids = s.rows.filter(hxHasVideo);
      openModal(`<h3>Delete this workout?</h3><p>${esc(s.day)} on ${esc(hxFmt(s.date))}: <b>${s.rows.length} row${s.rows.length === 1 ? '' : 's'}</b> will be removed from Historical Data.${vids.length ? ' ' + hxLostText(vids) : ''}</p>
        <p class="muted small">This can't be undone from the app. The sheet's version history (File → Version history in Google Sheets) can still bring it back.</p>
        <button class="btn danger block" data-act="hx-del-yes">Delete workout</button>
        <button class="btn ghost block" data-act="close" style="margin-top:10px">Keep it</button>`);
      break;
    }
    case 'hx-del-yes': hxSave({ deleteAll: true }); break;
    case 'bx-save': bxSave(); break;
    case 'bx-edit': BX.edit = BX.info.entries.find(e => e.sheetRow === Number(t.dataset.r)) || null; bxRender(); window.scrollTo({ top: 0 }); break;
    case 'bx-cancel': BX.edit = null; bxRender(); break;
  }
});
document.addEventListener('input', ev => {
  const t = ev.target;
  if (t.dataset.bx) { const el = $('#bxErr'); if (el) el.hidden = true; return; }
  const k = t.dataset.hx, c = HX.cur; if (!k || !c) return;
  if (k === 'date') c.date = t.value;
  else if (t.dataset.n) { const a = c.added.find(x => x.id === Number(t.dataset.n)); if (a) a[k] = t.value.trim(); }
  else {
    // update this row in place (a redraw would eat the tap on the next field)
    const sr = Number(t.dataset.r), v = c.vals.get(sr), r = c.s.rows.find(x => x.sheetRow === sr), rowEl = t.closest('.hx-set');
    v[k] = t.value.trim();
    const ch = hxChanged(r, v), cardio = isCardioCat(r.category);
    rowEl.classList.toggle('chg', ch);
    let was = rowEl.querySelector('.hx-was');
    if (ch && !was) { was = document.createElement('small'); was.className = 'hx-was'; rowEl.appendChild(was); }
    if (was) ch ? was.textContent = hxWas(r, cardio) : was.remove();
  }
  const n = hxChanges(), b = document.querySelector('[data-act="hx-save"]');
  if (b) b.textContent = n ? `Save ${n} change${n === 1 ? '' : 's'}` : 'Save changes';
});
