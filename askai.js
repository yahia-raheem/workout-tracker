/* =====================================================================================
   Ask AI: no AI is called from here. The window takes the person's question and puts it,
   with the history that matters for it, into text to copy or share into any AI app
   (ChatGPT, Claude, Gemini…). Nothing about the person (name, email, sheet) is included.
   Places: an exercise card, today's workout (both for the trainee, when the PT has turned it
   on), and the PT's Targets screen. Loaded only when Ask AI is opened.
   ===================================================================================== */
const ASK = { kind: '', i: -1, q: '' };

const ASK_OPEN_T = "I'm training with a plan from my personal trainer and want some help.";
const ASK_RULES_T = 'Ground rules: my trainer designed this plan, so explain and suggest, but don\'t replace it, and tell me to check with my trainer before changing anything. ' +
  'If I mention pain or injury, tell me to stop and see a professional. Weights are in kg; "W" = warm-up set, "D" = drop set, "F" = set to failure.';
const ASK_OPEN_PT = "I'm a personal trainer setting per-set targets for a trainee's next session. Suggest targets with a one-line reason each, and keep progression conservative. " +
  'Weights are in kg; "W" = warm-up set, "D" = drop set, "F" = set to failure.';

const ASK_CHIPS = {
  ex: ['Should I go heavier?', 'How do I do this with good form?', "The machine is busy: what's a good alternative?", 'Why have I stalled?'],
  day: ['How should I warm up for this?', 'I only have 40 minutes: what should I prioritise?', 'How hard should today feel?'],
  tg: ['Suggest targets for each exercise', 'Which exercises are ready to progress?', 'Is anything stalling?'],
};

const askDate = d => { const x = typeof toDay === 'function' ? toDay(d) : null; return x && !isNaN(x) ? `${x.getFullYear()}-${pad(x.getMonth() + 1)}-${pad(x.getDate())}` : String(d || ''); };
const askNum = v => { const t = String(v ?? '').trim(); const n = Number(t.replace(',', '.')); return t === '' ? '' : Number.isFinite(n) ? String(+n.toFixed(2)) : t; };
const askSet = (r, cardio) => cardio ? `${askNum(r.reps) || '–'} min${r.notes ? ` (${r.notes})` : ''}`
  : `${typeLetter(r.type) ? typeLetter(r.type) + ' ' : ''}${askNum(r.reps) || '–'}×${askNum(r.wgt) || 0}`;
const askRest = r => str(r) ? `, rest ${fmtRest(r)}` : '';

// The last n sessions of an exercise, newest first: [{ date, rows }]
function askSessions(exercise, n = 8) {
  const by = new Map();
  state.model.historyRows.filter(r => norm(r.exercise) === norm(exercise)).forEach(r => {
    const k = `${askDate(r.date)}|${norm(r.day)}`;
    if (!by.has(k)) by.set(k, { date: askDate(r.date), rows: [] });
    by.get(k).rows.push(r);
  });
  return [...by.values()].sort((a, b) => b.date.localeCompare(a.date)).slice(0, n);
}
function askSessionLine(s, cardio) {
  const notes = [...new Set(s.rows.map(r => String(r.notes || '').split(' · ').filter(x => x && x !== 'PT target' && !/^instead of /.test(x))).flat())];
  return `- ${s.date}: ${s.rows.map(r => askSet({ ...r, notes: cardio ? r.notes : '' }, cardio)).join('; ')}${!cardio && notes.length ? ` (note: ${notes.join('; ')})` : ''}`;
}

/* ----------------------------------- what's shared ----------------------------------- */
function askContext() {
  const m = state.model, L = [];
  if (ASK.kind === 'ex') {
    const e = state.entries[ASK.i], cardio = isCardio(e), u = unitOf(e);
    L.push(`Exercise: ${e.exercise} (${e.category || '—'})${e.swappedFrom ? `, doing it today instead of ${e.swappedFrom.exercise}` : ''}`);
    if (!e.adhoc) L.push(`Today's plan: ${e.sets.length} ${cardio ? 'round' : 'set'}${e.sets.length === 1 ? '' : 's'}${str(e.targetReps) ? ` × ${e.targetReps} ${cardio ? 'min' : 'reps'}` : ''}${askRest(e.rest)}`);
    if (e.notes) L.push(`Plan note: ${e.notes}`);
    const tg = typeof targetFor === 'function' ? targetFor(e) : null;
    if (tg) {
      const ts = tg.sets.filter(tgtFilled).map(s => tgtText(s, 'kg'));
      const tn = tg.sets.map(s => str(s.note)).filter(Boolean);
      if (ts.length) L.push(`Trainer's targets today: ${ts.join(', ')}${tn.length ? ` (note: ${tn.join('; ')})` : ''}`);
    }
    const done = e.sets.map((s, j) => ({ s, j })).filter(x => isFilled(x.s))
      .map(x => askSet({ reps: x.s.reps, wgt: cardio ? '' : setKg(e, x.j), type: x.s.type, notes: x.s.note }, cardio));
    if (done.length) L.push(`Logged so far today: ${done.join('; ')}`);
    const ss = askSessions(e.exercise);
    L.push('', ss.length ? `Previous sessions (newest first${cardio ? '' : ', reps × kg'}):` : 'No previous sessions of this exercise yet.');
    ss.forEach(s => L.push(askSessionLine(s, cardio)));
  } else if (ASK.kind === 'day') {
    L.push(`Today's workout: ${state.day}`);
    state.entries.forEach(e => {
      const cardio = isCardio(e), last = askSessions(e.exercise, 1)[0];
      L.push(`- ${e.exercise}${e.swappedFrom ? ` (instead of ${e.swappedFrom.exercise})` : ''}: ${e.sets.length} × ${str(e.targetReps) ? e.targetReps : '—'}${cardio ? ' min' : ''}${askRest(e.rest)}` +
        (last ? ` (last time ${last.rows.map(r => askSet({ ...r, notes: '' }, cardio)).join(', ')})` : ''));
    });
    const lastDay = m.historyRows.filter(r => norm(r.day) === norm(state.day)).reduce((a, r) => !a || String(r.date) >= String(a.date) ? r : a, null);
    if (lastDay) L.push(`Last time I did this day: ${askDate(lastDay.date)}`);
    const w = cardioWeek(), dates = new Set();
    m.historyRows.forEach(r => { const d = typeof toDay === 'function' ? toDay(r.date) : null; if (d && d >= w.start && d <= w.end) dates.add(`${askDate(r.date)}|${norm(r.day)}`); });
    L.push(`This week (Sat–Fri): ${dates.size} workout${dates.size === 1 ? '' : 's'} so far${w.target ? `; cardio ${Math.round(w.done)} of ${w.target} min` : ''}`);
  } else if (ASK.kind === 'tg') {
    L.push(`Day: ${TG.day}`);
    TG.ex.forEach(x => {
      const cardio = isCardioCat(x.category), ss = askSessions(x.exercise, 4);
      L.push(`- ${x.exercise} (plan ${x.planSets || '—'} × ${x.planReps || '—'}${cardio ? ' min' : ''}): ${ss.length ? ss.map(s => s.rows.map(r => askSet({ ...r, notes: '' }, cardio)).join(', ')).join(' · ') : 'no history yet'}`);
      const typed = x.sets.filter(tgtFilled).map(s => tgtText(s, 'kg'));
      if (typed.length) L.push(`  targets so far: ${typed.join(', ')}`);
    });
    L.push('(Sessions newest first, separated by "·"; sets are reps × kg.)');
  }
  return L.join('\n');
}
function askText() {
  const q = ASK.q.trim() || (ASK.kind === 'tg' ? 'Please review this and suggest targets.' : 'Please look at this and give me feedback.');
  const pt = ASK.kind === 'tg';
  return [pt ? ASK_OPEN_PT : ASK_OPEN_T, `My question: ${q}`, '', ...(pt ? [] : [ASK_RULES_T, '']), askContext()].join('\n');
}

/* ----------------------------------- the window ----------------------------------- */
function openAsk(kind, i = -1) {
  ASK.kind = kind; ASK.i = i; ASK.q = '';
  const title = kind === 'ex' ? state.entries[i]?.exercise : kind === 'day' ? `today's ${state.day}` : `targets for ${TG.day}`;
  const canShare = typeof navigator.share === 'function';
  openModal(`<h3>Ask AI · ${esc(title || '')}</h3>
    <p class="muted small" style="margin-top:-6px">Write your question, then ${canShare ? 'copy it or share it' : 'copy it'} into any AI app (ChatGPT, Claude, Gemini…). ${kind === 'tg' ? "The trainee's" : 'Your'} history goes with it.</p>
    <textarea id="askQ" rows="3" placeholder="Your question" dir="auto"></textarea>
    <div class="ask-chips">${ASK_CHIPS[kind].map(c => `<button data-act="ask-chip">${esc(c)}</button>`).join('')}</div>
    <details class="ask-share"><summary>What will be shared</summary><pre id="askPre"></pre></details>
    <div class="ask-btns${canShare ? '' : ' one'}"><button class="btn ghost" data-act="ask-copy">Copy</button>${canShare ? '<button class="btn" data-act="ask-share">Share</button>' : ''}</div>
    <p class="muted small" style="margin:8px 0 0">No name or email is included. ${kind === 'tg' ? '' : 'The AI is told your trainer\'s plan comes first.'}</p>`);
  askPreview();
}
function askPreview() { const p = $('#askPre'); if (p) p.textContent = askText(); }

async function askCopy() {
  const text = askText();
  try { await navigator.clipboard.writeText(text); }
  catch {                                   // older browsers: copy from a hidden text box
    const ta = Object.assign(document.createElement('textarea'), { value: text });
    ta.style.cssText = 'position:fixed;opacity:0'; document.body.appendChild(ta); ta.select();
    try { document.execCommand('copy'); } finally { ta.remove(); }
  }
  toast('Copied. Paste it into any AI app.', 3000);
}
async function askShare() {
  try { await navigator.share({ text: askText() }); }
  catch (e) { if (e?.name !== 'AbortError') askCopy(); }      // share sheet closed: nothing to do
}

document.addEventListener('click', ev => {
  const t = ev.target.closest('[data-act]'); if (!t) return;
  switch (t.dataset.act) {
    case 'ask-chip': { const q = $('#askQ'); if (!q) break; q.value = t.textContent; ASK.q = q.value; askPreview(); break; }
    case 'ask-copy': askCopy(); break;
    case 'ask-share': askShare(); break;
  }
});
document.addEventListener('input', ev => { if (ev.target.id === 'askQ') { ASK.q = ev.target.value; askPreview(); } });
