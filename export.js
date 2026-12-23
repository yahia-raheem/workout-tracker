/* =====================================================================================
   Download my data: one JSON file with everything in the sheet, for moving to Workout Log v2.
   Opened from ☰ (trainee and PT); loaded only when used. It only ever reads the sheet. (Workouts still
   waiting on this phone are sent first, by the normal outbox, because the file has to include them.)

   The format is fixed: v2's import expects exactly this (kind "export", version 1). Don't rename or
   restructure anything here without changing the version and v2's import.
   Anything that can't go in the file as it should is either an error (no file) or listed on the summary.
   ===================================================================================== */
const XP = { busy: false, data: null, file: '' };

/* ----------------------------------- cells ----------------------------------- */
const xpText = v => String(v ?? '').trim();
const xpNum = v => typeof v === 'number' ? v : num(v);            // a number if it is one, '' if empty, otherwise the text as saved
const xpLink = v => /^https?:\/\//i.test(xpText(v)) ? xpText(v) : '';
// A date cell (serial number or text) → YYYY-MM-DD, or '' if it isn't a real date.
function xpDate(v) {
  if (typeof v === 'number' || /^\d{5}(\.\d+)?$/.test(xpText(v))) { const d = toDay(Number(v)); return d && !isNaN(d) ? toSheetDate(d) : ''; }
  const s = xpText(v); let m, y, mo, d;
  if ((m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?!\d)/))) [y, mo, d] = [+m[1], +m[2], +m[3]];
  else if ((m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})(?!\d)/))) [y, mo, d] = [+m[3], +m[1], +m[2]];      // M/D/YYYY, as everywhere in the app
  else return '';
  const x = new Date(y, mo - 1, d);
  return x.getFullYear() === y && x.getMonth() === mo - 1 && x.getDate() === d ? toSheetDate(x) : '';
}
// A date and time: the app writes these as text; if Sheets made it a serial number, turn it back.
function xpStamp(v, secs) {
  if (typeof v !== 'number') return xpText(v);
  const d = new Date(Math.round((v - 25569) * 86400) * 1000), t = d.toISOString();
  return `${t.slice(0, 10)} ${t.slice(11, secs ? 19 : 16)}`;
}
// Text and rep ranges that Sheets turned into something else ("8-10" → a date): a serial number means
// nothing, so take what the sheet shows.
const xpShown = (raw, shown) => typeof raw === 'string' ? raw.trim() : xpText(shown ?? raw);
const xpValue = (raw, shown) => typeof raw === 'number' && raw > 20000 && xpText(shown) !== String(raw) ? xpText(shown) : xpNum(raw);
// Rest in seconds; old plans hold small numbers for minutes. Same rule as restToSec() in planner.js, which trainees don't load.
const xpRest = v => { const n = xpNum(v); return typeof n === 'number' && n > 0 && n <= 5 ? n * 60 : n; };
const xpRows = (list, max = 8) => `row${list.length === 1 ? '' : 's'} ${list.slice(0, max).join(', ')}${list.length > max ? ` and ${list.length - max} more` : ''}`;

/* ----------------------------------- reading ----------------------------------- */
async function xpBuild() {
  const id = state.sheet.id, ds = state.ds, warn = [];
  const meta = await ds.meta(id), tab = name => meta.sheets.find(s => norm(s.title) === norm(name)) || null;
  const T = { plan: tab(SCHEMA.plan.tab), settings: tab(SCHEMA.settings.tab), history: tab(SCHEMA.history.tab), archive: tab('Plan Archive'), body: tab('Body Data'),
    foods: tab('Foods'), dietPlan: tab('Diet Plan'), dietLog: tab('Diet Log'), targets: tab(TGT_TAB) };
  const range = t => `${q(t.title)}!A1:${colLetter(Math.max(26, t.columnCount || 26) - 1)}`;
  const shownKeys = ['plan', 'settings', 'history', 'archive'].filter(k => T[k]);
  const rawKeys = ['history', 'archive', 'body', 'foods', 'dietPlan', 'dietLog', 'targets'].filter(k => T[k]);
  for (const k of ['plan', 'settings', 'history']) if (!T[k]) throw new Error(`The sheet has no “${SCHEMA[k].tab}” tab.`);
  const [a, b] = await Promise.all([ds.batchGet(id, shownKeys.map(k => range(T[k]))), (ds.batchGetRaw || ds.batchGet).call(ds, id, rawKeys.map(k => range(T[k])))]);
  if (a.length !== shownKeys.length || b.length !== rawKeys.length) throw new Error('Google sent only part of the sheet.');
  const shown = {}, raw = {};
  shownKeys.forEach((k, i) => { shown[k] = a[i] || []; }); rawKeys.forEach((k, i) => { raw[k] = b[i] || []; });

  const m = parseWorkbook(meta, { plan: shown.plan, settings: shown.settings, history: rawAsText(raw.history) }, T).model;
  if (!m.planMeta) throw new Error(`The table in the “${T.plan.title}” tab couldn't be read.`);
  if (!m.history) throw new Error(`The table in the “${T.history.title}” tab couldn't be read.`);
  const lib = ex => m.libByName.get(norm(ex));
  const video = (own, ex) => xpText(own) || xpText(lib(ex)?.video);

  const out = {
    app: 'workout-log', kind: 'export', version: 1, exportedAt: new Date().toISOString(),
    plan: { name: m.planName.trim(), cardioMinPerWeek: m.cardioTarget || null, askAi: m.askAi === true, videos: m.videos === true,
      days: m.days.map(d => ({ name: d, exercises: m.plan.filter(p => p.day === d).map(p => ({ exercise: p.exercise, category: p.category, sets: xpNum(p.sets), reps: xpNum(p.reps),
        restSec: xpRest(p.rest), comment: p.notes || '', video: video(p.video, p.exercise) })) })) },
  };
  if (T.archive) out.archive = xpArchive(raw.archive, shown.archive, lib, video, warn);
  out.library = m.library.map(x => ({ category: xpText(x.category), exercise: xpText(x.exercise), video: xpText(x.video) }));
  out.history = xpHistory(raw.history, shown.history, m.history, warn);
  if (T.body) { const x = xpBody(raw.body, warn); if (x) out.measurements = x; }
  if (T.foods || T.dietPlan) await loadDiet();                    // the diet tabs' own parsers
  if (T.foods) { const x = xpFoods(raw.foods, warn); if (x) out.foods = x; }
  const dp = T.dietPlan ? xpDietPlan(raw.dietPlan) : null;
  if (dp) { out.diet = { plan: dp }; if (T.dietLog) { const x = xpDietLog(raw.dietLog, warn); if (x) out.diet.log = x; } }
  else if (T.dietLog && raw.dietLog.slice(1).some(r => (r || []).some(c => xpText(c)))) warn.push('The Diet Log has entries, but there is no diet plan, so the log isn\'t in the file.');
  if (T.targets) out.targets = [...parseTargets(raw.targets).values()].map(t => ({ day: t.day, plan: t.plan, savedAt: xpStamp(xpSerial(t.savedAt)), usedOn: t.usedOn ? xpDate(t.usedOn) || t.usedOn : '',
    items: [...t.items.values()].map(it => ({ exercise: it.exercise, sets: it.sets.map(s => ({ reps: xpNum(s.reps), wgt: xpNum(s.wgt), note: s.note })) })) }));
  return { out, warn };
}
const xpSerial = s => /^\d{5}(\.\d+)?$/.test(s) ? Number(s) : s;       // parseTargets makes every cell text

function xpHistory(raw, shown, H, warn) {
  const M = H.map, list = [], noDate = [], noEx = [];
  // Read twice (as numbers and as shown): a save in between would put the two out of step.
  if (shown.slice(raw.length).some(r => xpText(r?.[M.exercise]))) throw new Error('The sheet changed while it was being read.');
  raw.forEach((r, i) => {
    if (i <= H.headerRow || !r) return;
    const s = shown[i] || [], t = k => k in M ? xpShown(r[M[k]], s[M[k]]) : '', v = k => k in M ? xpValue(r[M[k]], s[M[k]]) : '';
    const exercise = t('exercise');
    if (exercise !== xpText(s[M.exercise])) throw new Error('The sheet changed while it was being read.');
    if (!exercise) { if (v('actualReps') !== '' || v('actualWgt') !== '') noEx.push(i + 1); return; }
    const date = xpDate(r[M.date]);
    if (!date) { noDate.push(i + 1); return; }
    list.push({ date, day: t('day'), category: t('category'), exercise, set: xpNum(r[M.set]), targetReps: v('targetReps'), reps: v('actualReps'), targetWgt: v('targetWgt'), wgt: v('actualWgt'),
      notes: t('notes'), plan: t('plan'), type: 'setType' in M ? setTypeOf(r[M.setType]) : '', video: 'video' in M ? xpLink(r[M.video]) : '', ptComment: t('ptComment') });
  });
  if (noDate.length) warn.push(`Historical Data ${xpRows(noDate)}: no readable date, so not in the file. Fix the date in the sheet and download again to include ${noDate.length === 1 ? 'it' : 'them'}.`);
  if (noEx.length) warn.push(`Historical Data ${xpRows(noEx)}: no exercise name, so not in the file.`);
  return list;
}
function xpArchive(raw, shown, lib, video, warn) {
  const head = (raw[0] || []).map(norm), col = re => head.findIndex(h => re.test(h));
  const C = { when: col(/^archived/), plan: col(/^plan( name)?$/), day: col(/^day$/), cat: col(/^category$/), ex: col(/^exercise$/),
    sets: col(/sets?$/), reps: col(/^target reps?$/), rest: col(/^rest/), notes: col(/^notes?$/), video: col(/video/), cardio: col(/^weekly cardio/) };
  if (C.plan < 0 || C.day < 0 || C.ex < 0) { if (raw.length > 1) warn.push('The Plan Archive tab couldn\'t be read, so the old plans aren\'t in the file.'); return []; }
  const list = []; let last = null, cur = null;
  raw.slice(1).forEach((r, i) => {
    const s = shown[i + 1] || [], t = k => C[k] >= 0 ? xpShown((r || [])[C[k]], s[C[k]]) : '', v = k => C[k] >= 0 ? xpValue((r || [])[C[k]], s[C[k]]) : '';
    const ex = t('ex'); if (!ex) return;
    const name = t('plan'), archivedAt = C.when >= 0 ? xpStamp(r[C.when], true) : '', key = `${name}|${archivedAt}`;
    if (key !== last) { const cardio = v('cardio'); list.push(cur = { name, archivedAt, cardioMinPerWeek: cardio > 0 ? cardio : null, days: [] }); last = key; }
    const dn = t('day'); let d = cur.days.find(x => x.name === dn); if (!d) cur.days.push(d = { name: dn, exercises: [] });
    d.exercises.push({ exercise: ex, category: t('cat') || xpText(lib(ex)?.category), sets: v('sets'), reps: v('reps'), restSec: xpRest(v('rest')), comment: t('notes'), video: video(t('video'), ex) });
  });
  return list;
}
const XP_BODY = { date: /^date$/, weight: /^weight/, waist: /^waist/, neck: /^neck/, hips: /^hips?\b/, chest: /^chest/, larm: /^left arm/, rarm: /^right arm/, lleg: /^left leg/, rleg: /^right leg/ };
function xpBody(rows, warn) {
  let hr = -1, M = {};
  for (let r = 0; r < Math.min(rows.length, 30) && hr < 0; r++) {
    const map = {}; for (const [k, re] of Object.entries(XP_BODY)) { const i = (rows[r] || []).findIndex(c => re.test(norm(c))); if (i >= 0) map[k] = i; }
    if ('date' in map && 'weight' in map) { hr = r; M = map; }
  }
  if (hr < 0) { if (rows.some(r => (r || []).some(c => xpText(c)))) warn.push('The Body Data tab couldn\'t be read, so body measurements aren\'t in the file.'); return null; }
  if (rows.slice(0, hr).some(r => (r || []).some(c => /^imperial/i.test(xpText(c))))) warn.push('Body Data is set to Imperial. The numbers are in the file as they are, but v2 reads them as kg and cm.');
  const list = [], noDate = [];
  rows.forEach((r, i) => {
    if (i <= hr || !['date', 'weight'].some(k => xpText(r?.[M[k]]))) return;
    const date = xpDate(r[M.date]); if (!date) { noDate.push(i + 1); return; }
    const x = { date }; for (const k of Object.keys(XP_BODY)) if (k !== 'date') x[k] = k in M ? xpNum(r[M[k]]) : '';
    list.push(x);
  });
  if (noDate.length) warn.push(`Body Data ${xpRows(noDate)}: no readable date, so not in the file.`);
  return list;
}
function xpFoods(rows, warn) {
  const M = headerMap(rows[0], { name: /^(food|name)/, group: /^group/, kcal: /^(kcal|cal)/, p: /^protein/, c: /^carb/, f: /^fat/, unit: /^unit/, gpu: /^grams? per/ });
  if (M.name < 0) { if (rows.length > 1) warn.push('The Foods tab couldn\'t be read, so the food list isn\'t in the file.'); return null; }
  const g = (r, k) => M[k] >= 0 ? r?.[M[k]] : '';
  return rows.slice(1).filter(r => xpText(g(r, 'name'))).map(r => ({ name: xpText(g(r, 'name')), group: xpText(g(r, 'group')).toLowerCase(), kcal: xpNum(g(r, 'kcal')), p: xpNum(g(r, 'p')), c: xpNum(g(r, 'c')), f: xpNum(g(r, 'f')),
    unit: xpText(g(r, 'unit')), gpu: xpNum(g(r, 'gpu')) || 0 }));
}
function xpDietPlan(rows) {
  if (!rows.some(r => norm(r?.[0]) === 'plan' && xpText(r?.[2]))) return null;        // no diet plan set up
  const P = parseDietPlan(rows.map(r => r || [])), lim = l => ({ kcal: l?.kcal || null, p: l?.p || null, c: l?.c || null, f: l?.f || null });
  return { name: P.name, start: P.start, daily: lim(P.daily), cheat: P.cheat, water: P.water, supps: P.supps.map(s => ({ ...s, amount: xpNum(s.amount) })),
    meals: P.meals.map(x => ({ name: x.name, limits: lim(x.limits), planned: x.planned, allowed: x.allowed })) };
}
function xpDietLog(rows, warn) {
  const M = headerMap(rows[0], { date: /^date/, meal: /^meal/, status: /^status/, food: /^food/, amount: /^amount/, unit: /^unit/, grams: /^grams/, kcal: /^(kcal|cal)/, p: /^protein/, c: /^carb/, f: /^fat/, notes: /^notes?/ });
  if (M.date < 0 || M.meal < 0) { if (rows.length > 1) warn.push('The Diet Log tab couldn\'t be read, so it isn\'t in the file.'); return null; }
  const list = [], bad = [];
  rows.slice(1).forEach((r, i) => {
    if (!(r || []).some(c => xpText(c))) return;                     // blanked rows are normal here
    const g = k => M[k] >= 0 ? r[M[k]] : '', date = xpDate(g('date')), meal = xpText(g('meal'));
    if (!date || !meal) { bad.push(i + 2); return; }
    list.push({ date, meal, status: norm(g('status')), food: xpText(g('food')), amount: xpNum(g('amount')), unit: xpText(g('unit')), grams: xpNum(g('grams')), kcal: xpNum(g('kcal')), p: xpNum(g('p')), c: xpNum(g('c')), f: xpNum(g('f')), notes: xpText(g('notes')) });
  });
  if (bad.length) warn.push(`Diet Log ${xpRows(bad)}: no readable date or meal, so not in the file.`);
  return list;
}

/* ----------------------------------- the screen ----------------------------------- */
const xpBusy = msg => openModal(`<div class="center" style="padding:18px 0"><div class="spinner"></div><b>${esc(msg)}</b><p class="muted small">Keep this page open.</p></div>`, { locked: true });
const xpStop = (title, text) => openModal(`<div class="result err"><div class="r-icon" aria-hidden="true">!</div><h3>${esc(title)}</h3><p>${text}</p><p class="muted small">No file was made.</p>
  <button class="btn block" data-act="xp-start">Try again</button><button class="btn ghost block" data-act="close" style="margin-top:10px">Close</button></div>`, { locked: true });
async function exportData() {
  if (XP.busy || !state.sheet) return;
  XP.busy = true; XP.data = null;
  try {
    if (!navigator.onLine || (DEMO && state.offline)) return xpStop('You\'re offline', 'Downloading your data needs a connection.');
    if (!DEMO && !tokenValid()) {
      if (!state.tokenClient) { initGoogle().catch(() => {}); return xpStop('Not connected to Google yet', 'Wait a few seconds, then try again.'); }
      return xpStop('Sign in needed', 'Your Google sign-in has expired. Tap Try again to sign in.');
    }
    xpBusy('Reading your sheet…');
    const wasOffline = state.offline; goOnline();                  // opened from the offline copy, signed in since
    // Workouts waiting on this phone go to the sheet first, so they're in the file.
    const used = outbox().filter(x => x.usedTargets).map(x => ({ day: x.day, when: x.when }));
    if (outbox().length) {
      xpBusy('Sending the workouts waiting on this phone…');
      for (let k = 0; obFlushing && k < 120; k++) await sleep(250);  // already being sent
      if (outbox().length) await flushOutbox();
      const left = outbox().length;
      if (left) return xpStop(`${left} workout${left === 1 ? '' : 's'} not sent yet`, `${left === 1 ? 'A workout is' : 'Workouts are'} still waiting on this phone and couldn't be sent to your sheet, so the file would be missing ${left === 1 ? 'it' : 'them'}.`);
      xpBusy('Reading your sheet…');
    }
    const { out, warn } = await xpBuild();
    // "Used on" is stamped just after a workout is sent, and may not be in the sheet yet.
    (out.targets || []).forEach(t => { const u = used.find(x => norm(x.day) === norm(t.day)); if (u && !t.usedOn) t.usedOn = u.when; });
    if (wasOffline) refreshModelQuiet();
    XP.data = out; XP.file = `workout-log-export-${fileSlug(state.sheet.name, 'sheet')}-${toSheetDate(new Date())}.json`;
    xpSummary(out, warn);
  } catch (e) {
    XP.data = null;
    if (e instanceof AuthError) return xpStop('Sign in needed', 'Your Google sign-in has expired. Tap Try again to sign in.');
    xpStop('Couldn\'t read your sheet', isNetErr(e) ? 'The connection dropped.' : esc(e.message));
  } finally { XP.busy = false; }
}
function xpSummary(d, warn) {
  const workouts = new Set(d.history.map(r => `${r.date}|${norm(r.day)}|${norm(r.plan)}`)).size, n = x => x.toLocaleString('en-GB');
  const drafts = [...new Set([...d.plan.days.map(x => x.name), OTHER])].filter(x => store.get(draftKey(x))?.entries?.some(e => e.sets.some(isFilled)));
  const notes = [...warn,
    ...(drafts.length ? [`Not saved yet, so not in the file: what's typed in for ${drafts.join(', ')}.`] : []),
    ...(ptActive() ? ['Only the sheet is read. If the trainee has workouts waiting to send on their own phone, they need to send them first.'] : [])];
  const row = (l, v) => `<li><span>${l}</span><b>${v}</b></li>`;
  openModal(`<h3>Your data is ready</h3>
    <p class="small muted" style="margin-top:-6px">Compare these numbers with the import screen in the new app.</p>
    <ul class="summary xp-sum">${row('Workouts', n(workouts))}${row('Sets', n(d.history.length))}${row('Body measurements', n((d.measurements || []).length))}</ul>
    ${notes.map(x => `<div class="miss" role="alert"><span class="small">⚠ ${esc(x)}</span></div>`).join('')}
    <p class="small">This file holds personal data. Send it only to your PT.</p>
    <button class="btn block" data-act="xp-save">Save the file</button>
    <button class="btn ghost block" data-act="close" style="margin-top:10px">Close</button>`, { locked: true });
}
document.addEventListener('click', ev => {
  if (ev.target.closest('[data-act="xp-save"]') && XP.data) shareJSON(XP.data, XP.file, 'Workout Log data');   // from the tap: the share sheet needs it
});
