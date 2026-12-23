#!/usr/bin/env python3
"""Workout Log regression tests (demo mode, phone-sized browser).

    pip install playwright && playwright install chromium
    python3 tests/run.py            # all tests
    python3 tests/run.py diet       # tests whose name contains "diet"

Starts a local web server for the repo, runs each journey in a fresh browser,
fails on any page error. Screenshots go to tests/out/ (not committed).
"""
import json, os, socket, subprocess, sys, time, traceback
from contextlib import contextmanager
from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, 'tests', 'out'); os.makedirs(OUT, exist_ok=True)
PHONE = 'iPhone 13'
TESTS = []
def test(fn): TESTS.append(fn); return fn

def free_port():
    s = socket.socket(); s.bind(('127.0.0.1', 0)); p = s.getsockname()[1]; s.close(); return p

class Env:
    def __init__(self, pw, base): self.pw, self.base, self.browser = pw, base, pw.chromium.launch()
    @contextmanager
    def page(self, query='?demo', phone=True, cont=True, **kw):
        opts = dict(self.pw.devices[PHONE]) if phone else {'viewport': {'width': 1100, 'height': 900}}
        opts.update(timezone_id='Africa/Cairo', accept_downloads=True, **kw)
        ctx = self.browser.new_context(**opts); pg = ctx.new_page(); errs = []
        pg.on('pageerror', lambda e: errs.append(str(e)))
        # network failures (e.g. Google's scripts unreachable from a test machine) aren't app errors
        pg.on('console', lambda m: m.type == 'error' and 'favicon' not in m.text and 'net::ERR' not in m.text and errs.append(m.text))
        if query is not None:
            pg.goto(self.base + query)
            if cont: pg.wait_for_selector('.checks'); pg.click('[data-act=continue]'); pg.wait_for_timeout(500)
        try:
            yield pg
            assert not errs, f'page errors: {errs}'
        finally: ctx.close()

def shot(pg, name, full=False): pg.screenshot(path=os.path.join(OUT, name + '.png'), full_page=full)
def book(pg, tab): return pg.evaluate(f"window.__demoBook.tabs[{json.dumps(tab)}]")
def loaded(pg, f): return pg.evaluate(f"performance.getEntriesByType('resource').some(r => r.name.includes('{f}'))")

# ------------------------------------------------------------------ trainee
@test
def trainee_loads_no_pt_code(E):
    with E.page('?demo') as pg:
        pg.wait_for_selector('.card'); pg.wait_for_selector('.log-hint', timeout=8000)
        assert pg.evaluate('typeof renderInsights') == 'undefined'
        for f in ('insights.js', 'planner.js', 'targets.js', 'dietpt.js'): assert not loaded(pg, f), f
        assert not loaded(pg, 'diet.js'), 'diet.js should wait for the Diet tab'
        assert pg.inner_text('.tabs') .replace('\n', ' ') == 'Log workout Diet'
    with E.page('?demo&nodiet') as pg:
        pg.wait_for_selector('.card')
        assert pg.query_selector('.tabs') is None, 'no diet plan → no tab bar'

@test
def history_read_once(E):
    count = """window.__reads = []; for (const k of ['batchGet', 'batchGetRaw']) { const f = DemoSource[k]; DemoSource[k] = async (id, r) => { window.__reads.push(...r); return f.call(DemoSource, id, r); }; } 0"""
    hist = "window.__reads.filter(r => r.includes('Historical')).length"
    with E.page('?demo') as pg:
        pg.wait_for_selector('.log-hint', timeout=8000)
        assert pg.evaluate('!!state.model.rawData'), 'history kept from the first read'
        pg.evaluate(count); pg.evaluate('INS.data = null; prefetchInsights(); 0'); pg.wait_for_timeout(600)
        assert pg.evaluate(hist) == 0, 'hints must not re-read Historical Data'
        assert pg.evaluate("state.model.historyRows.every(r => /^\\d{4}-\\d{2}-\\d{2}$/.test(r.date))")
        pg.fill('input[data-f=reps][data-i="1"][data-j="0"]', '8'); pg.click('#saveBtn'); pg.click('[data-act=confirm-save]'); pg.wait_for_selector('.result.ok')
        pg.click('[data-act=close]'); pg.wait_for_timeout(800)
        assert pg.evaluate(hist) >= 1, 'after a save the hints re-read the sheet'

@test
def logging_save_and_errors(E):
    def fill(pg):
        pg.fill('input[data-f=reps][data-i="1"][data-j="0"]', '12'); pg.fill('input[data-f=wgt][data-i="1"][data-j="0"]', '20')
        pg.fill('input[data-f=reps][data-i="1"][data-j="1"]', '10'); pg.fill('input[data-f=wgt][data-i="1"][data-j="1"]', '20')
    hl = lambda pg: len(book(pg, 'Historical Data'))
    with E.page('?demo') as pg:
        pg.wait_for_selector('.card'); day0 = pg.evaluate('state.day'); n0 = hl(pg)
        fill(pg); pg.click('#saveBtn'); pg.click('[data-act=confirm-save]'); pg.wait_for_selector('.result.ok')
        rows = book(pg, 'Historical Data')[n0:]
        assert len(rows) == 2 and all(len(str(r[1])) == 10 for r in rows), rows      # date only, YYYY-MM-DD
        pg.mouse.click(10, 60); assert pg.is_visible('.result.ok'), 'result must stay until closed'
        pg.click('.result [data-act=close]')
        assert pg.evaluate('state.day') == day0 and pg.input_value('input[data-f=reps][data-i="1"][data-j="0"]') == ''
        # sign-in expired during save → Sign in & save
        n1 = hl(pg)
        pg.evaluate("window.__upd = DemoSource.update; let once = true; DemoSource.update = async (...a) => { if (once) { once = false; throw new AuthError('expired'); } return __upd(...a); }; 0")
        fill(pg); pg.click('#saveBtn'); pg.click('[data-act=confirm-save]'); pg.wait_for_selector('.result.err')
        assert pg.input_value('input[data-f=reps][data-i="1"][data-j="0"]') == '12'
        pg.click('[data-act=reauth-save]'); pg.wait_for_selector('.result.ok'); assert hl(pg) - n1 == 2
        pg.click('.result [data-act=close]'); n2 = hl(pg)
        # network error after the write landed → retry must not duplicate
        pg.evaluate("let once2 = true; DemoSource.update = async (...a) => { const r = await __upd(...a); if (once2) { once2 = false; throw new Error('Network connection lost'); } return r; }; 0")
        fill(pg); pg.click('#saveBtn'); pg.click('[data-act=confirm-save]'); pg.wait_for_selector('.result.err')
        pg.click('[data-act=retry-save]'); pg.wait_for_selector('.result.ok'); assert hl(pg) - n2 == 2

@test
def save_warns_about_unlogged_exercises(E):
    with E.page('?demo') as pg:
        pg.wait_for_selector('.card'); pg.click('[data-act=day][data-day="upper B"]'); pg.wait_for_timeout(300)
        pg.fill('input[data-f=reps][data-i="1"][data-j="0"]', '10')
        pg.click('[data-act=adhoc]'); pg.select_option('#ahCat', label='cardio'); pg.select_option('#ahEx', label='incline treadmill'); pg.click('[data-act=adhoc-add]')
        n = pg.evaluate('state.entries.length') - 1
        pg.fill(f'input[data-f=note][data-i="{n}"][data-j="0"]', '30 min')          # minutes typed in the wrong box
        pg.click('#saveBtn'); pg.wait_for_selector('.miss')
        txt = pg.inner_text('.miss'); shot(pg, 'save_warning')
        assert "won't be saved" in txt and 'details but no minutes' in txt and 'of 3 sets logged' in txt, txt
        pg.click(f'.miss [data-act=goto-card][data-i="{n}"]'); pg.wait_for_timeout(500)
        assert pg.evaluate("document.activeElement.dataset.f") == 'reps' and pg.evaluate("document.activeElement.dataset.i") == str(n)
        pg.keyboard.type('30'); pg.click('#saveBtn'); pg.wait_for_selector('[data-act=confirm-save]')
        assert 'incline treadmill' not in pg.inner_text('.miss').lower()
        pg.click('[data-act=confirm-save]'); pg.wait_for_selector('.result.ok')
        assert book(pg, 'Historical Data')[-1][4] == 'incline treadmill'

@test
def next_day_after_save(E):
    with E.page('?demo') as pg:
        pg.wait_for_selector('.card'); days = pg.evaluate('state.model.days'); d = pg.evaluate('state.day')
        pg.evaluate("localStorage.clear()")
        pg.fill('input[data-f=reps][data-i="1"][data-j="0"]', '8'); pg.click('#saveBtn'); pg.click('[data-act=confirm-save]'); pg.wait_for_selector('.result.ok')
        # (a reload would regenerate the demo data, so ask the app directly)
        assert pg.evaluate('nextPlanDay().day') == days[(days.index(d) + 1) % len(days)]
        assert pg.evaluate('suggestDay().day') == days[(days.index(d) + 1) % len(days)]

@test
def rest_timer_and_install(E):
    with E.page('?demo') as pg:
        pg.wait_for_selector('.card'); pg.click('[data-act=day][data-day="lower A"]'); pg.wait_for_timeout(200)
        assert pg.query_selector('#installBanner') is not None
        pg.click('[data-act=done][data-i="2"][data-j="0"]')
        assert pg.input_value('input[data-f=reps][data-i="2"][data-j="0"]') != '' and pg.inner_text('[data-act=done][data-i="2"][data-j="0"]') == '✓'
        pg.wait_for_timeout(1200); t1 = pg.inner_text('#restTime'); pg.click('[data-act=rest-add]'); assert pg.inner_text('#restTime') != t1
        pg.evaluate("REST.t.endAt = Date.now() + 600; scheduleEnd(); 0"); pg.wait_for_timeout(1300)
        assert 'over' in (pg.get_attribute('#restBar', 'class') or '')
        pg.click('[data-act=rest-skip]'); assert pg.is_hidden('#restBar')
        assert pg.evaluate("fetch('manifest.webmanifest').then(r => r.json()).then(j => j.name)")

@test
def other_cardio_session(E):
    with E.page('?demo') as pg:
        pg.wait_for_selector('#cardioMeter .cm'); nxt = pg.evaluate('state.day')
        pg.click('[data-act=other]'); pg.wait_for_selector('#ahCat')
        assert pg.evaluate('state.day') == 'Other' and 'cardio' in pg.eval_on_selector('#ahCat', 'e => e.value')
        pg.select_option('#ahEx', label='incline treadmill'); pg.click('[data-act=adhoc-add]'); pg.wait_for_selector('#card-0')
        pg.fill('input[data-f=reps][data-i="0"][data-j="0"]', '30'); pg.fill('input[data-f=note][data-i="0"][data-j="0"]', '2.7 km, incline 8')
        assert 'With today' in pg.inner_text('#cardioMeter')
        pg.click('[data-act=done][data-i="0"][data-j="0"]'); pg.wait_for_timeout(200)
        assert not pg.evaluate("!!document.getElementById('restBar') && !document.getElementById('restBar').hidden"), 'no rest timer after cardio'
        pg.click('#saveBtn'); pg.click('[data-act=confirm-save]'); pg.wait_for_selector('.result.ok')
        last = book(pg, 'Historical Data')[-1]
        assert last[2] == 'Other' and last[3] == 'cardio' and str(last[7]) == '30' and last[8] == '' and last[10] == '2.7 km, incline 8', last
        pg.click('[data-act=close]'); assert pg.evaluate('state.day') == nxt

@test
def insights_next_up_ignores_other(E):
    with E.page('?demo&pt') as pg:
        pg.wait_for_selector('.card'); nxt = pg.evaluate('nextPlanDay().day')
        pg.click('[data-act=other]'); pg.wait_for_selector('#ahCat'); pg.select_option('#ahEx', label='bike'); pg.click('[data-act=adhoc-add]')
        pg.fill('input[data-f=reps][data-i="0"][data-j="0"]', '20'); pg.click('#saveBtn'); pg.click('[data-act=confirm-save]'); pg.wait_for_selector('.result.ok'); pg.click('[data-act=close]')
        pg.click('[data-act=tab][data-tab=insights]'); pg.wait_for_selector('.nextup b', timeout=10000)
        assert pg.inner_text('.nextup b') == nxt, (pg.inner_text('.nextup b'), nxt)

# ------------------------------------------------------------------ PT
@test
def pt_unlock(E):
    with E.page(None, cont=False) as pg:
        pg.goto(E.base); pg.wait_for_selector('#ptCheck', timeout=20000)
        pg.check('#ptCheck'); pg.fill('#ptPw', 'wrong'); pg.click('[data-act=pt-unlock]'); pg.wait_for_timeout(1500)
        assert pg.evaluate("localStorage.getItem('wl:pt')") is None
        pg.fill('#ptPw', 'wPT_555'); pg.press('#ptPw', 'Enter'); pg.wait_for_timeout(2000)
        assert pg.evaluate("localStorage.getItem('wl:pt')") is not None
        pg.reload(); pg.wait_for_selector('.pt-box', timeout=20000)
        pg.click('[data-act=pt-exit]'); pg.wait_for_selector('#ptCheck', timeout=20000)
        assert pg.evaluate("localStorage.getItem('wl:pt')") is None

@test
def pt_insights(E):
    with E.page('?demo&pt') as pg:
        assert pg.inner_text('.tabs').replace('\n', ' ') == 'Log Diet Targets Insights Plan'
        pg.click('[data-act=tab][data-tab=insights]'); pg.wait_for_selector('#exCat'); pg.wait_for_selector('#chCardio svg', timeout=10000)
        assert pg.evaluate("document.querySelectorAll('#app svg').length") >= 4
        shot(pg, 'insights', full=True)

@test
def plan_editor_and_archive(E):
    rows = "__demoBook.tabs['Plan'].slice(3).filter(r => r && r[1]).map(r => r.slice(1, 9))"
    with E.page('?demo&pt') as pg:
        pg.click('[data-tab=plan]'); pg.click('[data-act=pl-edit]'); pg.wait_for_selector('#plCards')
        pg.click('[data-act=pl-day][data-i="1"]'); pg.fill('input[data-pf=sets][data-i="2"]', '4')
        pg.fill('#plCardio', '90')
        pg.click('[data-act=pl-review]'); pg.wait_for_selector('[data-act=pl-save]')
        assert 'Weekly cardio target' in pg.inner_text('#modalBody')
        pg.click('[data-act=pl-save]'); pg.wait_for_selector('.result.ok', timeout=10000); pg.click('.result [data-act=close]')
        assert pg.evaluate('state.model.cardioTarget') == 90
        assert any(r[0] == 'lower A' and str(r[3]) == '4' for r in pg.evaluate(rows))
        # create a new plan from empty, archiving the old one
        pg.click('[data-act=pl-new]'); pg.fill('#plNewName', 'Strength block Dec'); pg.click('input[value=empty]'); pg.click('[data-act=pl-create-go]'); pg.wait_for_selector('.days')
        pg.click('[data-act=pl-add]'); pg.select_option('#plCat', 'legs'); pg.select_option('#plEx', label='romanian deadlift'); pg.click('[data-act=pl-pick-ok]')
        pg.click('[data-act=pl-review]'); pg.click('[data-act=pl-save]'); pg.wait_for_selector('.result.ok', timeout=10000)
        arc = book(pg, 'Plan Archive'); assert len(arc) > 10 and arc[0][10] == 'Weekly Cardio (min)'
        assert pg.evaluate("__demoBook.tabs['Plan'][2][2]") == 'Strength block Dec'

@test
def plan_file_roundtrip(E):
    with E.page('?demo&pt', phone=False) as pg:
        pg.click('[data-tab=plan]')
        with pg.expect_download() as dl: pg.click('[data-act=pl-export]')
        path = os.path.join(OUT, dl.value.suggested_filename); dl.value.save_as(path)
        data = json.load(open(path)); assert data['kind'] == 'plan' and data['cardioMinPerWeek']
        pg.click('[data-act=pl-new]'); pg.wait_for_timeout(300); pg.click('input[value=file]', no_wait_after=True)
        pg.set_input_files('#plFile', path); pg.wait_for_timeout(300)
        pg.fill('#plNewName', 'Imported copy'); pg.click('[data-act=pl-create-go]'); pg.wait_for_selector('.days')
        pg.click('[data-act=pl-review]'); pg.click('[data-act=pl-save]'); pg.wait_for_selector('.result.ok')
        assert pg.evaluate('state.model.planName') == 'Imported copy'

@test
def pt_targets(E):
    with E.page('?demo&pt') as pg:
        pg.click('[data-act=tab][data-tab=targets]'); pg.wait_for_selector('#tgBar')
        nxt = pg.evaluate("TG.day"); i = pg.evaluate("TG.ex.findIndex(x => !isCardioCat(x.category) && x.sets.length >= 3)")
        for j, (r, w) in enumerate([('12', '40'), ('10', '42.5'), ('8', '45')]):
            pg.fill(f'[data-tf=reps][data-i="{i}"][data-j="{j}"]', r); pg.fill(f'[data-tf=wgt][data-i="{i}"][data-j="{j}"]', w)
        pg.click('#tgBar [data-act=tg-save]'); pg.wait_for_selector('.result.ok'); pg.click('[data-act=close]')
        pg.click('[data-act=tab][data-tab=log]'); pg.wait_for_selector('#cards')
        assert pg.evaluate('state.day') == nxt
        ci = pg.evaluate("state.entries.findIndex(e => targetFor(e))"); assert ci >= 0
        pg.click(f'[data-act=done][data-i="{ci}"][data-j="0"]')
        assert pg.evaluate(f"state.entries[{ci}].sets[0].wgt") == '40'
        pg.click('#saveBtn'); pg.click('[data-act=confirm-save]'); pg.wait_for_selector('.result.ok'); pg.wait_for_timeout(800)
        assert all(str(r[8]) for r in book(pg, 'PT Targets')[1:] if r and r[0]), 'targets marked used'
        assert any('PT target' in str(r[10]) for r in book(pg, 'Historical Data')[-6:])
        pg.click('[data-act=close]'); pg.click('[data-act=tab][data-tab=targets]'); pg.click(f'[data-act=tg-day][data-day="{nxt}"]')
        pg.wait_for_selector('[data-act=tg-reuse]'); pg.click('[data-act=tg-reuse]'); pg.click('[data-act=tg-plus]')
        assert pg.evaluate(f"TG.ex[{i}].sets[0].wgt") == '42.5'

# ------------------------------------------------------------------ diet
@test
def diet_trainee(E):
    with E.page('?demo') as pg:
        pg.click('[data-act=tab][data-tab=diet]'); pg.wait_for_selector('.d-nav')
        assert loaded(pg, 'diet.js') and not loaded(pg, 'dietpt.js')
        assert pg.evaluate('DT.open') == 'Breakfast'
        pg.click('[data-act=d-status][data-s=planned]'); pg.click('[data-act=d-save]'); pg.wait_for_timeout(700)
        if not pg.locator('.d-meal.open [data-meal="Lunch"]').count(): pg.click('[data-act=d-meal][data-meal="Lunch"]')
        pg.click('[data-act=d-status][data-s=adjusted]'); pg.fill('[data-df=amt][data-k="1"]', '250')
        assert 'over' in pg.inner_text('#dTot')
        pg.click('[data-act=d-swap][data-k="0"]'); pg.wait_for_selector('#dPickList')
        pg.click('[data-act=d-pick][data-food="tuna (in water)"]'); pg.click('[data-act=d-save]'); pg.wait_for_timeout(700)
        pg.click('[data-act=d-meal][data-meal="Dinner"]'); pg.click('[data-act=d-status][data-s=cheat]'); pg.fill('#dNotes', 'burger')
        pg.click('[data-act=d-save]'); pg.wait_for_timeout(700)
        pg.click('[data-act=d-sup][data-name="Creatine"]'); pg.wait_for_timeout(500)
        pg.click('[data-act=d-water][data-d="1"]'); pg.click('[data-act=d-water][data-d="1"]'); pg.wait_for_timeout(1800)
        today = pg.evaluate('isoDay(new Date())'); rows = [r for r in book(pg, 'Diet Log') if r and r[0] == today]
        st = {(r[1], r[2]) for r in rows}
        assert ('Breakfast', 'planned') in st and ('Lunch', 'adjusted') in st and ('Dinner', 'cheat') in st and ('Supplement', 'taken') in st, st
        assert any(r[1] == 'Water' and str(r[4]) == '2' for r in rows) and any(r[3] == 'tuna (in water)' for r in rows)
        shot(pg, 'diet_today', full=True)
        pg.click('[data-act=d-day][data-d="-1"]'); assert pg.inner_text('.d-nav b') == 'Yesterday'

@test
def diet_pt_planner_and_new_plan(E):
    with E.page('?demo&pt') as pg:
        pg.click('[data-act=tab][data-tab=plan]'); pg.click('[data-act=dp-view][data-v=diet]'); pg.wait_for_selector('#dpName')
        pg.fill('[data-dpf=meal-val][data-m=c][data-i="0"]', '55')
        pg.click('[data-act=dp-it-add][data-i="0"]'); pg.click('[data-act=dp-pick][data-v="banana"]')
        pg.click('#dpBar [data-act=dp-save]'); pg.wait_for_selector('.result.ok', timeout=8000); pg.click('[data-act=close]')
        assert [r for r in book(pg, 'Diet Plan') if r[0] == 'Meal'][0][7] == 'max 55'
        n = len([r for r in book(pg, 'Diet Log')[1:] if any(c != '' for c in r)]); assert n > 20
        pg.click('[data-act=dp-newask]'); pg.click('[data-act=dp-new-copy]'); pg.fill('#dpName', 'Cut – Dec')
        pg.click('#dpBar [data-act=dp-save]'); pg.wait_for_selector('[data-act=dp-save-go]', timeout=8000)
        assert 'deletes all' in pg.inner_text('.modal')
        pg.click('[data-act=dp-save-go]'); pg.wait_for_selector('.result.ok', timeout=8000)
        assert not [r for r in book(pg, 'Diet Log')[1:] if any(c != '' for c in r)]
        assert book(pg, 'Diet Plan')[1][2] == 'Cut – Dec'

@test
def diet_insights(E):
    with E.page('?demo&pt') as pg:
        pg.click('[data-act=tab][data-tab=insights]'); pg.wait_for_selector('[data-act=di-view]', timeout=10000)
        pg.click('[data-act=di-view][data-v=diet]'); pg.wait_for_selector('#chDietK svg', timeout=10000)
        assert 'Meals on target' in pg.inner_text('#app'); shot(pg, 'diet_insights', full=True)

@test
def foods_files(E):
    with E.page('?demo&pt') as pg:
        pg.click('[data-act=tab][data-tab=plan]'); pg.click('[data-act=dp-view][data-v=foods]'); pg.wait_for_selector('[data-act=df-export]')
        with pg.expect_download() as dl: pg.click('[data-act=df-export]')
        data = json.load(open(dl.value.path())); assert data['kind'] == 'foods' and len(data['foods']) >= 20
        f2 = dict(app='workout-log', kind='foods', version=1, foods=[dict(data['foods'][1], kcal=999), {'name': 'Labneh', 'group': 'dairy', 'kcal': 180, 'p': 6, 'c': 4, 'f': 16}])
        p2 = os.path.join(OUT, 'f2.json'); json.dump(f2, open(p2, 'w'))
        pg.set_input_files('#dfFile', p2); pg.click('[data-act=df-import-go]'); pg.wait_for_timeout(800)
        foods = book(pg, 'Foods'); egg = [r for r in foods if r[0] == data['foods'][1]['name']][0]
        assert foods[-1][0] == 'Labneh' and egg[2] != 999, 'existing foods are skipped'
        # a diet file overrides food values
        pg.click('[data-act=dp-view][data-v=diet]'); pg.wait_for_selector('#dpName')
        with pg.expect_download() as dl: pg.click('[data-act=dp-export]')
        dd = json.load(open(dl.value.path()))
        for f in dd['foods']:
            if f['name'] == 'egg': f['kcal'] = 155
        p3 = os.path.join(OUT, 'd2.json'); json.dump(dd, open(p3, 'w'), ensure_ascii=False)
        pg.set_input_files('#dpFile', p3); pg.wait_for_selector('[data-act=dp-import-go]'); pg.click('[data-act=dp-import-go]'); pg.wait_for_timeout(800)
        assert [r for r in book(pg, 'Foods') if r[0] == 'egg'][0][2] == 155 and pg.evaluate('DPT.draft.mode') == 'new'

@test
def all_tabs_smoke(E):
    with E.page('?demo&pt') as pg:
        for t in ['insights', 'plan', 'targets', 'diet', 'log', 'insights', 'log']:
            pg.click(f'[data-act=tab][data-tab={t}]'); pg.wait_for_timeout(900)
        pg.set_viewport_size({'width': 360, 'height': 780}); pg.wait_for_timeout(200)

# ------------------------------------------------------------------ caching
@test
def version_stamp_current(E):
    r = subprocess.run([sys.executable, os.path.join(ROOT, 'tools', 'stamp.py'), '--check'], capture_output=True, text=True)
    assert r.returncode == 0, 'index.html version is stale: run python3 tools/stamp.py'

@test
def works_offline_after_first_visit(E):
    with E.page('?demo') as pg:
        pg.evaluate("navigator.serviceWorker.ready.then(() => 0)"); pg.reload(); pg.wait_for_selector('.checks')
        assert pg.evaluate("!!navigator.serviceWorker.controller"), 'service worker controls the page'
        pg.click('[data-act=continue]'); pg.click('[data-act=tab][data-tab=diet]'); pg.wait_for_selector('.d-nav')
        cached = pg.evaluate("caches.open('workout-log-v1').then(c => c.keys()).then(k => k.map(r => new URL(r.url).pathname + new URL(r.url).search))")
        assert any(c.startswith('/progress.js?v=') for c in cached) and any(c.startswith('/diet.js?v=') for c in cached), cached
        pg.context.set_offline(True)
        pg.reload(); pg.wait_for_selector('.checks', timeout=10000); pg.click('[data-act=continue]'); pg.wait_for_selector('.card')
        pg.click('[data-act=tab][data-tab=diet]'); pg.wait_for_selector('.d-nav')
        pg.context.set_offline(False)

def open_menu_item(pg, act):
    pg.click('#menuBtn'); pg.click(f'[data-act={act}]')

@test
def past_workouts_edit_and_delete(E):
    with E.page('?demo') as pg:
        pg.wait_for_selector('.card')
        open_menu_item(pg, 'hx-workouts'); pg.wait_for_selector('.hx-item'); shot(pg, 'past_workouts')
        n0 = len(book(pg, 'Historical Data'))
        # open the newest weights workout (skip cardio-only sessions)
        k = pg.evaluate("HX.sessions.findIndex(s => s.rows.some(r => !isCardioCat(r.category)) && s.rows.length >= 3)")
        if k >= HX_SHOWN: pg.click('[data-act=hx-more]')
        pg.click(f'[data-act=hx-open][data-k="{k}"]'); pg.wait_for_selector('.hx-set input')
        rows = pg.evaluate(f"HX.sessions[{k}].rows.filter(r => !isCardioCat(r.category)).map(r => r.sheetRow)")
        r1, r2 = rows[0], rows[1]
        pg.fill(f'input[data-hx=reps][data-r="{r1}"]', '99')
        assert 'was' in pg.inner_text(f'.hx-set:has(input[data-r="{r1}"]) .hx-was')
        pg.click(f'[data-act=hx-del][data-r="{r2}"]'); shot(pg, 'past_workout_edit')
        assert pg.inner_text('[data-act=hx-save]') == 'Save 2 changes'
        pg.click('[data-act=hx-save]'); pg.wait_for_timeout(100); pg.wait_for_function("!HX.busy")
        pg.wait_for_selector('.hx-set input'); assert not pg.is_visible('.result.err'), pg.inner_text('#modal')
        h = book(pg, 'Historical Data')
        assert len(h) == n0 - 1 and str(h[r1 - 1][7]) == '99', (len(h), n0, h[r1 - 1])
        # the logger's "Previous" comes from the reloaded sheet
        assert pg.evaluate("state.model.historyRows.length") == n0 - 1 - 4
        # guard: if the sheet changes underneath, nothing is written
        pg.evaluate(f"__demoBook.tabs['Historical Data'][{r1 - 1}][7] = 55")
        pg.fill(f'input[data-hx=reps][data-r="{r1}"]', '12'); pg.click('[data-act=hx-save]')
        pg.wait_for_selector('.result.err'); assert 'Nothing was changed' in pg.inner_text('.result.err')
        assert str(book(pg, 'Historical Data')[r1 - 1][7]) == '55'
        # add a set and a new exercise to an old workout
        pg.click('[data-act=hx-reload]'); pg.wait_for_selector('.hx-item')
        k = pg.evaluate("HX.sessions.findIndex(s => s.day === 'upper A')")
        while not pg.is_visible(f'[data-act=hx-open][data-k="{k}"]'): pg.click('[data-act=hx-more]')
        pg.click(f'[data-act=hx-open][data-k="{k}"]'); pg.wait_for_selector('.hx-set input')
        date = pg.evaluate("HX.cur.date"); n2 = len(book(pg, 'Historical Data'))
        ex0 = pg.evaluate("HX.cur.s.rows[1].exercise"); sets0 = pg.evaluate(f"HX.cur.s.rows.filter(r => r.exercise === {json.dumps(ex0)}).length")
        pg.click(f'[data-act=hx-add-set][data-ex="{ex0}"]'); pg.keyboard.type('8')
        pg.click('[data-act=hx-add-ex]'); pg.select_option('#hxCat', label='core'); pg.select_option('#hxEx', label='plank'); pg.click('[data-act=hx-add-ex-ok]')
        pg.click('[data-act=hx-save]'); assert 'empty' in pg.inner_text('#toast') if pg.is_visible('#toast') else True
        n = pg.evaluate("HX.cur.seq"); pg.fill(f'input[data-hx=reps][data-n="{n}"]', '45'); shot(pg, 'past_workout_add')
        assert pg.inner_text('[data-act=hx-save]') == 'Save 2 changes'
        pg.click('[data-act=hx-save]'); pg.wait_for_timeout(100); pg.wait_for_function("!HX.busy"); pg.wait_for_selector('.hx-set input')
        h = book(pg, 'Historical Data'); new = h[-2:]
        assert len(h) == n2 + 2, (len(h), n2)
        assert new[0][1] == date and new[0][2] == 'upper A' and new[0][4] == ex0 and new[0][5] == sets0 + 1 and new[0][7] == 8, new[0]
        assert new[1][4] == 'plank' and new[1][5] == 1 and new[1][7] == 45 and new[1][11] == pg.evaluate("HX.cur.s.plan"), new[1]
        assert pg.evaluate("HX.cur.s.rows.length") >= 2 and pg.evaluate("HX.cur.s.rows.some(r => r.exercise === 'plank')")
        # delete the whole workout
        pg.click('[data-act=hx-back]'); pg.wait_for_selector('.hx-item')
        pg.click('[data-act=hx-open][data-k="0"]'); pg.wait_for_selector('.hx-set')
        cnt = pg.evaluate("HX.cur.s.rows.length"); n1 = len(book(pg, 'Historical Data'))
        pg.click('[data-act=hx-del-all]'); pg.click('[data-act=hx-del-yes]'); pg.wait_for_timeout(100); pg.wait_for_function("!HX.busy"); pg.wait_for_selector('.hx-item')
        assert len(book(pg, 'Historical Data')) == n1 - cnt

HX_SHOWN = 15

@test
def save_checks_values_repeats_and_failed_video(E):
    with E.page('?demo') as pg:
        pg.wait_for_selector('.card'); pg.click('[data-act=day][data-day="upper A"]'); pg.wait_for_timeout(300)
        n0 = len(book(pg, 'Historical Data'))
        # not a number / negative: no save, the field is shown
        pg.fill('input[data-f=reps][data-i="1"][data-j="0"]', '-5'); pg.fill('input[data-f=wgt][data-i="1"][data-j="0"]', '20')
        pg.click('#saveBtn'); assert not pg.is_visible('#modal.open') and 'valid number of reps' in pg.inner_text('#toast')
        assert pg.evaluate("document.activeElement.dataset.f") == 'reps'
        # unusually high: warned, still saves
        pg.fill('input[data-f=reps][data-i="1"][data-j="0"]', '10'); pg.fill('input[data-f=wgt][data-i="1"][data-j="0"]', '450')
        pg.evaluate("state.model.videos = true; renderLogger()"); pg.evaluate("window.__demoUploadFail = true")
        attach_video(pg, 2); pg.wait_for_timeout(500)
        pg.click('#saveBtn'); m = pg.inner_text('#modal')
        assert 'Unusually high' in m and '450 kg' in m and "video didn't upload" in m and 'already saved' not in m, m
        pg.click('[data-act=confirm-save]'); pg.wait_for_selector('.result.ok')
        assert 'was added' in pg.inner_text('.result.ok') or 'were added' in pg.inner_text('.result.ok')
        # the same day again today: warned
        pg.click('[data-act=close]'); pg.click('[data-act=day][data-day="upper A"]'); pg.wait_for_timeout(300)
        pg.fill('input[data-f=reps][data-i="1"][data-j="0"]', '10')
        pg.click('#saveBtn'); assert 'You already saved' in pg.inner_text('#modal')
        pg.keyboard.press('Escape'); assert not pg.is_visible('#modal.open')                     # Escape closes it

@test
def warmup_only_session_and_typed_set_types(E):
    with E.page('?demo') as pg:
        pg.wait_for_selector('.card'); pg.click('[data-act=day][data-day="upper A"]'); pg.wait_for_timeout(300)
        before = pg.evaluate("nextPlanDay().day")
        pg.click('#card-1 [data-act=note][data-j="0"]'); pg.click('#card-1 [data-act=set-type][data-j="0"][data-t="warm-up"]')
        pg.fill('input[data-f=reps][data-i="1"][data-j="0"]', '15'); pg.click('#saveBtn'); pg.click('[data-act=confirm-save]'); pg.wait_for_selector('.result.ok')
        assert 'was added' in pg.inner_text('.result.ok')
        assert pg.evaluate("nextPlanDay().day") == before, 'one warm-up set alone does not move the rotation'
        r = pg.evaluate("['Warm Up', 'w', 'Drop set', 'D', 'to failure', 'F', 'normal', ''].map(setTypeOf)")
        assert r == ['warm-up', 'warm-up', 'drop', 'drop', 'failure', 'failure', '', ''], r

@test
def discard_uses_app_popup(E):
    with E.page('?demo') as pg:
        pg.wait_for_selector('.card'); pg.click('[data-act=day][data-day="upper A"]'); pg.wait_for_timeout(300)
        pg.fill('input[data-f=reps][data-i="1"][data-j="0"]', '10')
        pg.click('[data-act=day][data-day="lower A"]'); pg.click('[data-act=day][data-day="upper A"]'); pg.wait_for_selector('[data-act=discard]')
        pg.click('[data-act=discard]'); assert 'discard these entries?' in pg.inner_text('#modal').lower()
        pg.click('[data-act=discard][data-sure="1"]'); pg.wait_for_timeout(300)
        assert pg.evaluate("state.entries[1].sets[0].reps") == '' and not pg.evaluate("store.get(draftKey('upper A'))")

@test
def lazy_screens_cached_for_offline(E):
    with E.page('?demo') as pg:
        pg.wait_for_selector('.card'); pg.evaluate("navigator.serviceWorker.ready")
        pg.wait_for_function("navigator.serviceWorker.controller", timeout=10000) if pg.evaluate("!navigator.serviceWorker.controller") else None
        pg.evaluate("prefetchLazy()"); pg.wait_for_timeout(1500)
        pg.context.set_offline(True)
        pg.evaluate("state.model.askAi = true; renderLogger()")
        pg.click('#card-1 [data-act=ask-ex]'); pg.wait_for_selector('#askQ', timeout=5000)        # loads from the phone's cache
        pg.click('.modal-x'); open_menu_item(pg, 'hx-workouts'); pg.wait_for_timeout(300)
        assert 'needs a connection' in pg.inner_text('#toast')

@test
def video_unsaved_clip_cases(E):
    with E.page('?demo') as pg:
        pg.on('dialog', lambda d: d.accept())
        pg.wait_for_selector('.card'); pg.click('[data-act=day][data-day="upper A"]'); pg.wait_for_timeout(300)
        pg.evaluate("state.model.videos = true; window.__demoTrashed = []; renderLogger()")
        i = 1; clip = lambda: pg.evaluate(f"state.entries[{i}].clip")
        done = lambda: pg.wait_for_function(f"state.entries[{i}].clip?.state === 'done'", timeout=10000)
        trashed = lambda: pg.evaluate("window.__demoTrashed")
        # 1. cancel while uploading: nothing kept, nothing left behind
        pg.evaluate("window.__demoUploadStepMs = 400"); attach_video(pg, i); pg.wait_for_selector(f'#vid-{i} [data-act=vid-cancel]')
        pg.click(f'#vid-{i} [data-act=vid-cancel]'); pg.wait_for_timeout(2500)
        assert clip() is None and trashed() == [], (clip(), trashed())
        # 2. finished, switch day and back: still attached
        pg.evaluate("window.__demoUploadStepMs = 60"); attach_video(pg, i); done(); id1 = clip()['fileId']
        pg.click('[data-act=day][data-day="lower A"]'); pg.click('[data-act=day][data-day="upper A"]'); pg.wait_for_timeout(200)
        assert clip()['state'] == 'done' and clip()['fileId'] == id1
        # 3. replace: the old clip goes to the trash once the new one is in
        attach_video(pg, i, name='second.mp4'); pg.click('[data-act=vid-big-ok]'); done(); id2 = clip()['fileId']
        assert id2 != id1 and trashed() == [id1], trashed()
        # 4. remove before saving: asks, then trashes
        pg.click(f'#vid-{i} [data-act=vid-remove]'); assert 'Drive trash' in pg.inner_text('#modal')
        pg.click('[data-act=vid-remove-yes]'); pg.wait_for_timeout(200)
        assert clip() is None and trashed() == [id1, id2], trashed()
        # 5. discard the day's entries: its clip is trashed too
        attach_video(pg, i); done(); id3 = clip()['fileId']
        pg.click('[data-act=day][data-day="lower A"]'); pg.click('[data-act=day][data-day="upper A"]'); pg.wait_for_selector('[data-act=discard]')
        pg.click('[data-act=discard]'); assert 'Drive trash' in pg.inner_text('#modal'); pg.click('[data-act=discard][data-sure="1"]'); pg.wait_for_timeout(300)
        assert clip() is None and id3 in trashed(), trashed()
        # 6. switch day while it's uploading: it lands on the right card, and saving works
        pg.evaluate("window.__demoUploadStepMs = 300"); attach_video(pg, i); pg.wait_for_selector(f'#vid-{i} .vid-bar')
        pg.click('[data-act=day][data-day="lower A"]'); pg.wait_for_timeout(3000)
        assert pg.evaluate("store.get(draftKey('upper A')).entries[1].clip.state") == 'done'
        pg.click('[data-act=day][data-day="upper A"]'); pg.wait_for_timeout(200)
        assert clip()['state'] == 'done'; link = clip()['link']
        pg.fill(f'input[data-f=reps][data-i="{i}"][data-j="0"]', '10'); pg.fill(f'input[data-f=wgt][data-i="{i}"][data-j="0"]', '20')
        n0 = len(book(pg, 'Historical Data'))
        pg.click('#saveBtn'); pg.click('[data-act=confirm-save]'); pg.wait_for_selector('.result.ok')
        col = pg.evaluate("state.model.history.map.video"); assert book(pg, 'Historical Data')[n0][col] == link
        # a failed replacement keeps the earlier clip
        pg.click('[data-act=close]'); pg.evaluate("window.__demoUploadStepMs = 60"); pg.click('[data-act=day][data-day="lower A"]'); pg.wait_for_timeout(200)
        attach_video(pg, i); done(); keep = clip()['fileId']
        pg.evaluate("window.__demoUploadFail = true"); attach_video(pg, i, name='third.mp4'); pg.click('[data-act=vid-big-ok]'); pg.wait_for_timeout(500)
        assert clip()['fileId'] == keep and 'still attached' in pg.inner_text('#toast')

@test
def my_videos_view_and_delete(E):
    with E.page('?demo') as pg:
        pg.wait_for_selector('.card'); pg.click('[data-act=day][data-day="upper A"]'); pg.wait_for_timeout(300)
        pg.click('#menuBtn'); assert pg.locator('[data-act=my-videos]').count() == 0; pg.click('.modal-x')    # off until the PT turns it on
        pg.evaluate("state.model.videos = true; renderLogger()")
        i = 1; attach_video(pg, i); pg.wait_for_function(f"state.entries[{i}].clip?.state === 'done'", timeout=10000)
        pg.fill(f'input[data-f=reps][data-i="{i}"][data-j="0"]', '10'); pg.fill(f'input[data-f=wgt][data-i="{i}"][data-j="0"]', '20')
        pg.click('#saveBtn'); pg.click('[data-act=confirm-save]'); pg.wait_for_selector('.result.ok'); pg.click('[data-act=close]')
        pg.click('#menuBtn'); pg.click('[data-act=my-videos]'); pg.wait_for_selector('.vr-item')
        assert 'Waiting for your PT' in pg.inner_text('.vr-item') and pg.locator('.vr-item').count() == 1; shot(pg, 'my_videos')
        pg.click('[data-act=my-vid-del][data-k="0"]'); assert 'Drive trash' in pg.inner_text('#modal')
        pg.click('[data-act=my-vid-del-yes]'); pg.wait_for_function("!VR.busy && !document.querySelector('.vr-item')", timeout=10000)
        col = pg.evaluate("state.model.history.map.video")
        assert any(len(r) > col and r[col] == 'deleted by trainee' for r in book(pg, 'Historical Data'))
        assert pg.evaluate("vrLoad().then(x => x.length)") == 0                    # gone from the PT's list too

def attach_video(pg, i, size=4096, name='clip.mp4'):
    with pg.expect_file_chooser() as fc:
        pg.click(f'#card-{i} [data-act=vid-pick]')
    fc.value.set_files({'name': name, 'mimeType': 'video/mp4', 'buffer': b'\0' * size})

@test
def exercise_video_upload_and_save(E):
    with E.page('?demo') as pg:
        pg.wait_for_selector('.card'); pg.click('[data-act=day][data-day="upper A"]'); pg.wait_for_timeout(300)
        assert pg.locator('[data-act=vid-pick]').count() == 0                       # off until the PT turns it on
        pg.evaluate("state.model.videos = true; renderLogger()")
        # cards with a demo video (▶) show no upload box until a clip is added
        assert pg.evaluate("state.entries.some(e => e.video)"), 'demo plan should have demo videos'
        assert pg.evaluate("[...document.querySelectorAll('[id^=vid-]')].every(el => el.innerHTML.trim() === '')")
        i = 1
        # Drive full: nothing attached, clear message
        pg.evaluate("window.__demoDriveFree = 1000")
        attach_video(pg, i); pg.wait_for_selector('.result.err'); assert 'Drive is full' in pg.inner_text('#modal')
        assert pg.evaluate(f"state.entries[{i}].clip") is None
        pg.click('[data-act=close]'); pg.evaluate("window.__demoDriveFree = null")
        # upload with progress, then saving is blocked while it runs
        attach_video(pg, i); pg.wait_for_selector(f'#vid-{i} .vid-bar')
        pg.fill(f'input[data-f=reps][data-i="{i}"][data-j="0"]', '10'); pg.fill(f'input[data-f=wgt][data-i="{i}"][data-j="0"]', '20')
        pg.click('#saveBtn'); assert 'still uploading' in pg.inner_text('#toast') and not pg.is_visible('#modal')
        pg.wait_for_function(f"state.entries[{i}].clip?.state === 'done'", timeout=10000); shot(pg, 'video_uploaded')
        link = pg.evaluate(f"state.entries[{i}].clip.link")
        pg.wait_for_function(f"store.get(draftKey(state.day))?.entries[{i}]?.clip?.link === {json.dumps(link)}", timeout=5000)
        pg.fill(f'input[data-f=reps][data-i="{i}"][data-j="1"]', '9'); pg.fill(f'input[data-f=wgt][data-i="{i}"][data-j="1"]', '20')
        n0 = len(book(pg, 'Historical Data'))
        pg.click('#saveBtn'); pg.click('[data-act=confirm-save]'); pg.wait_for_selector('.result.ok')
        H = pg.evaluate("({ hr: state.model.history.headerRow, col: state.model.history.map.video })")
        h = book(pg, 'Historical Data')
        assert h[H['hr']][H['col']] == 'Video' and h[n0][H['col']] == link and (len(h[n0 + 1]) <= H['col'] or h[n0 + 1][H['col']] in ('', None)), (h[n0], h[n0 + 1])

@test
def exercise_video_pt_switch_review_and_comment(E):
    with E.page('?demo&pt') as pg:
        pg.wait_for_selector('.card'); pg.click('[data-act=tab][data-tab=plan]'); pg.wait_for_selector('[data-act=pl-videos]')
        pg.click('[data-act=pl-videos]'); pg.wait_for_function("state.model.videos === true")
        top = book(pg, 'Plan')[2]; assert top[top.index('Exercise videos (trainee):') + 1] == 'On', top
        # a saved workout with a video
        pg.click('[data-act=tab][data-tab=log]'); pg.wait_for_selector('.card'); pg.click('[data-act=day][data-day="upper A"]'); pg.wait_for_timeout(300)
        i = 1; ex = pg.evaluate(f"state.entries[{i}].exercise")
        attach_video(pg, i); pg.wait_for_function(f"state.entries[{i}].clip?.state === 'done'", timeout=10000)
        pg.fill(f'input[data-f=reps][data-i="{i}"][data-j="0"]', '10'); pg.fill(f'input[data-f=wgt][data-i="{i}"][data-j="0"]', '20')
        pg.click('#saveBtn'); pg.click('[data-act=confirm-save]'); pg.wait_for_selector('.result.ok'); pg.click('[data-act=close]')
        # the PT's review list
        pg.click('#menuBtn'); pg.click('[data-act=vid-review]'); pg.wait_for_selector('.vr-item')
        assert 'New' in pg.inner_text('.vr-item >> nth=0') and ex.lower() in pg.inner_text('.vr-item >> nth=0').lower()
        pg.fill('[data-vr="0"]', 'Knees caving in, go 10 kg lighter.'); pg.click('[data-act=vr-save][data-k="0"]')
        pg.wait_for_function("VR.items[0]?.comment && document.querySelector('.vr-tag.ok')", timeout=10000); shot(pg, 'video_review')
        H = pg.evaluate("({ hr: state.model.history.headerRow, c: state.model.history.map.ptComment, v: state.model.history.map.video })")
        h = book(pg, 'Historical Data'); assert h[H['hr']][H['c']] == 'PT Comment'
        row = next(r for r in h[H['hr'] + 1:] if len(r) > H['v'] and r[H['v']])
        assert row[H['c']] == 'Knees caving in, go 10 kg lighter.', row
        # the trainee sees it on that exercise's card
        pg.wait_for_function("state.model.historyRows.some(r => r.ptComment)", timeout=10000)
        pg.click('[data-act=back-to-log]'); pg.click('[data-act=day][data-day="upper A"]'); pg.wait_for_timeout(300)
        assert 'Knees caving in' in pg.inner_text(f'#card-{i} .pt-vnote')
        # and in Past workouts
        open_menu_item(pg, 'hx-workouts'); pg.wait_for_selector('.hx-item'); pg.click('[data-act=hx-open][data-k="0"]'); pg.wait_for_selector('.hx-set')
        assert '▶ Watch video' in pg.inner_text('#app') and 'Knees caving in' in pg.inner_text('#app')
        # deleting the video (My videos) clears the comment too, so the card no longer shows it
        pg.evaluate("renderMyVideos()"); pg.wait_for_selector('[data-act=my-vid-del]')
        pg.click('[data-act=my-vid-del][data-k="0"]'); assert 'comment on it is deleted too' in pg.inner_text('#modal')
        pg.click('[data-act=my-vid-del-yes]'); pg.wait_for_function("!VR.busy && !document.querySelector('.vr-item')", timeout=10000)
        h = book(pg, 'Historical Data'); assert row[H['c']] and all((len(r) <= H['c'] or not r[H['c']]) for r in h[H['hr'] + 1:])
        pg.wait_for_function("!state.model.historyRows.some(r => r.ptComment)", timeout=8000)
        pg.click('[data-act=back-to-log]'); pg.click('[data-act=day][data-day="upper A"]'); pg.wait_for_timeout(300)
        assert pg.locator(f'#card-{i} .pt-vnote').count() == 0

CAPTURE_COPY = "window.__copied = null; navigator.clipboard.writeText = async t => { window.__copied = t; };"

@test
def ask_ai_trainee_off_by_default_then_copies_context(E):
    with E.page('?demo') as pg:
        pg.wait_for_selector('.card'); pg.click('[data-act=day][data-day="upper A"]'); pg.wait_for_timeout(300)
        assert pg.evaluate("state.model.askAi") is None and pg.locator('[data-act=ask-ex]').count() == 0 and pg.locator('[data-act=ask-day]').count() == 0
        pg.evaluate("state.model.askAi = true; renderLogger()")                              # as if the PT turned it on
        assert pg.locator('[data-act=ask-ex]').count() == pg.evaluate("state.entries.length") and pg.is_visible('[data-act=ask-day]')
        i = 1; ex = pg.evaluate(f"state.entries[{i}].exercise")
        pg.fill(f'input[data-f=reps][data-i="{i}"][data-j="0"]', '10'); pg.fill(f'input[data-f=wgt][data-i="{i}"][data-j="0"]', '20')
        pg.click(f'#card-{i} [data-act=ask-ex]'); pg.wait_for_selector('#askQ')
        pg.click('.ask-chips button >> nth=0'); pg.click('.ask-share summary'); shot(pg, 'ask_ai_exercise')
        pg.evaluate(CAPTURE_COPY); pg.click('[data-act=ask-copy]'); pg.wait_for_function("window.__copied")
        t = pg.evaluate("window.__copied")
        assert t.startswith("I'm training with a plan from my personal trainer") and 'My question: Should I go heavier?' in t
        assert 'Ground rules:' in t and f'Exercise: {ex}' in t and 'Logged so far today: 10×20' in t and 'Previous sessions (newest first' in t, t
        assert t.count('\n- 20') <= 8 and pg.evaluate("state.sheet.name") not in t
        assert t == pg.inner_text('#askPre')
        # today's workout
        pg.click('[data-act=close]') if pg.is_visible('[data-act=close]') else pg.evaluate('closeModal()')
        pg.click('[data-act=ask-day]'); pg.wait_for_selector('#askQ'); pg.fill('#askQ', 'How long will this take?')
        t = pg.evaluate("askText()")
        assert "Today's workout: upper A" in t and 'My question: How long will this take?' in t and 'This week (Sat–Fri):' in t and 'cardio' in t, t
        # the ✕ closes it
        pg.click('.modal-x'); assert not pg.is_visible('#modal')
        # a tap on the dark background closes it, and a tap straight after doesn't press what's underneath
        pg.click(f'#card-{i} [data-act=ask-ex]'); pg.wait_for_selector('#askQ')
        pg.mouse.click(20, 20); assert not pg.is_visible('#modal')
        pg.evaluate("document.querySelector('[data-act=day][data-day=\"lower A\"]').click()")
        assert pg.evaluate("state.day") == 'upper A', 'a tap right after closing must not change the day'
        pg.wait_for_timeout(500); pg.click('[data-act=day][data-day="lower A"]'); assert pg.evaluate("state.day") == 'lower A'

@test
def ask_ai_pt_switch_and_targets(E):
    with E.page('?demo&pt') as pg:
        pg.wait_for_selector('.card'); pg.click('[data-act=tab][data-tab=plan]'); pg.wait_for_selector('[data-act=pl-askai]')
        assert pg.inner_text('[data-act=pl-askai]') == 'Off'
        pg.click('[data-act=pl-askai]'); pg.wait_for_function("state.model.askAi === true")
        top = book(pg, 'Plan')[2]
        assert 'Ask AI (trainee):' in top and top[top.index('Ask AI (trainee):') + 1] == 'On' and 'Weekly Cardio (min):' in top, top
        pg.click('[data-act=pl-askai]'); pg.wait_for_function("state.model.askAi === false")
        top = book(pg, 'Plan')[2]; assert top[top.index('Ask AI (trainee):') + 1] == 'Off' and top.count('Ask AI (trainee):') == 1
        # the PT's Targets screen
        pg.click('[data-act=tab][data-tab=targets]'); pg.wait_for_selector('[data-act=ask-tg]')
        pg.click('[data-act=ask-tg]'); pg.wait_for_selector('#askQ')
        t = pg.evaluate("askText()")
        assert t.startswith("I'm a personal trainer") and 'Ground rules' not in t and 'Day: ' in t and '(plan ' in t, t

@test
def set_types_tag_save_and_column(E):
    with E.page('?demo') as pg:
        pg.wait_for_selector('.card'); pg.click('[data-act=day][data-day="upper A"]'); pg.wait_for_timeout(300)
        H = pg.evaluate("({ hr: state.model.history.headerRow, map: state.model.history.map })")
        assert 'setType' not in H['map']
        # something already sits in the first column after Plan Name → the header must skip it
        plan_col = H['map']['plan']
        pg.evaluate(f"__demoBook.tabs['Historical Data'][{H['hr'] + 3}][{plan_col + 1}] = 'dashboard helper'")
        i = 1
        pg.click(f'#card-{i} [data-act=note][data-j="0"]'); pg.click(f'#card-{i} [data-act=set-type][data-j="0"][data-t="warm-up"]')
        assert pg.inner_text(f'#card-{i} [data-act=done][data-j="0"]') == 'W' and pg.inner_text(f'#card-{i} [data-act=done][data-j="1"]') == '1'
        planned = pg.evaluate(f"state.entries[{i}].planSets")
        assert pg.evaluate(f"state.entries[{i}].sets.length") == planned + 1, 'a working set is added back'
        # untagging takes the added (empty) set away again; tagging again adds it back
        pg.click(f'#card-{i} [data-act=set-type][data-j="0"][data-t=""]'); assert pg.evaluate(f"state.entries[{i}].sets.length") == planned
        pg.click(f'#card-{i} [data-act=set-type][data-j="0"][data-t="warm-up"]'); assert pg.evaluate(f"state.entries[{i}].sets.length") == planned + 1
        shot(pg, 'set_types_card')
        pg.click(f'#card-{i} [data-act=rmset]') if pg.is_visible(f'#card-{i} [data-act=rmset]') else None   # back to 1 warm-up + 2 working
        assert pg.evaluate(f"state.entries[{i}].sets.length") == planned
        for j, (r, w) in enumerate([('15', '10'), ('10', '20'), ('10', '20')]):
            pg.fill(f'input[data-f=reps][data-i="{i}"][data-j="{j}"]', r); pg.fill(f'input[data-f=wgt][data-i="{i}"][data-j="{j}"]', w)
        n0 = len(book(pg, 'Historical Data'))
        pg.click('#saveBtn'); pg.click('[data-act=confirm-save]'); pg.wait_for_selector('.result.ok')
        h = book(pg, 'Historical Data'); col = plan_col + 2
        assert h[H['hr']][col] == 'Set Type' and h[H['hr']][plan_col + 1] in ('', None), h[H['hr']]
        assert h[H['hr'] + 3][plan_col + 1] == 'dashboard helper'
        mine = h[n0:n0 + 3]; assert [r[col] for r in mine] == ['warm-up', '', ''], [r[col] for r in mine]
        # next session: the first (untagged) set's Previous is last time's first working set, not the warm-up
        pg.click('[data-act=close]'); pg.click('[data-act=day][data-day="upper A"]'); pg.wait_for_timeout(300)
        p0 = pg.evaluate(f"prevOf(state.entries[{i}], 0)"); assert p0['reps'] == '10' and p0['wgt'] == '20', p0
        # tag set 0 as warm-up again → its Previous is last time's warm-up
        pg.click(f'#card-{i} [data-act=note][data-j="0"]'); pg.click(f'#card-{i} [data-act=set-type][data-j="0"][data-t="warm-up"]')
        assert 'W 15 @ 10' in pg.inner_text(f'#card-{i}')
        # hints and Insights leave the warm-up out
        n_sets = pg.evaluate(f"(async () => {{ await loadInsightsData(); const ex = INS.data.exByKey.get(norm(state.entries[{i}].exercise)); return ex.last.sets; }})()")
        assert n_sets == 2, n_sets

@test
def set_type_changed_in_past_workouts(E):
    with E.page('?demo') as pg:
        pg.wait_for_selector('.card')
        open_menu_item(pg, 'hx-workouts'); pg.wait_for_selector('.hx-item')
        k = pg.evaluate("HX.sessions.findIndex(s => s.rows.some(r => !isCardioCat(r.category)))")
        while not pg.is_visible(f'[data-act=hx-open][data-k="{k}"]'): pg.click('[data-act=hx-more]')
        pg.click(f'[data-act=hx-open][data-k="{k}"]'); pg.wait_for_selector('.hx-type')
        r1 = pg.evaluate("HX.cur.s.rows.find(r => !isCardioCat(r.category)).sheetRow")
        pg.select_option(f'select[data-hx=type][data-r="{r1}"]', 'drop')
        assert pg.inner_text('[data-act=hx-save]') == 'Save 1 change'
        pg.click('[data-act=hx-save]'); pg.wait_for_timeout(100); pg.wait_for_function("!HX.busy"); pg.wait_for_selector('.hx-type')
        col = pg.evaluate("state.model.history.map.setType"); h = book(pg, 'Historical Data')
        assert h[pg.evaluate('state.model.history.headerRow')][col] == 'Set Type' and h[r1 - 1][col] == 'drop', h[r1 - 1]

@test
def swap_exercise_for_one_session(E):
    with E.page('?demo') as pg:
        pg.wait_for_selector('.card'); pg.click('[data-act=day][data-day="upper A"]'); pg.wait_for_timeout(300)
        i = 1; orig = pg.evaluate(f"state.entries[{i}]"); nsets = len(orig['sets'])
        pg.fill(f'input[data-f=reps][data-i="{i}"][data-j="0"]', '10')
        pg.click(f'#card-{i} [data-act=swap]'); pg.wait_for_selector('#swEx')
        assert 'will be cleared' in pg.inner_text('#modal')
        cat = pg.evaluate("state.model.categories.find(c => state.model.library.filter(x => norm(x.category) === norm(c) && !state.entries.some(e => norm(e.exercise) === norm(x.exercise))).length)")
        pg.select_option('#swCat', label=cat); new = pg.evaluate("$('#swEx').selectedOptions[0].textContent")
        pg.click('[data-act=swap-ok]'); pg.wait_for_timeout(200); shot(pg, 'swapped_card')
        e = pg.evaluate(f"state.entries[{i}]")
        assert e['exercise'] == new and e['swappedFrom']['exercise'] == orig['exercise'] and len(e['sets']) == nsets and not any(s['reps'] for s in e['sets'])
        assert f"Instead of {orig['exercise']}".lower() in pg.inner_text(f'#card-{i}').lower()
        # the draft keeps the swap
        pg.wait_for_timeout(400); assert pg.evaluate("store.get(draftKey(state.day)).entries[1].swappedFrom.exercise") == orig['exercise']
        # undo, then swap again and save
        pg.click(f'#card-{i} [data-act=unswap]'); assert pg.evaluate(f"state.entries[{i}].exercise") == orig['exercise']
        pg.click(f'#card-{i} [data-act=swap]'); pg.select_option('#swCat', label=cat); pg.click('[data-act=swap-ok]'); pg.wait_for_timeout(200)
        pg.fill(f'input[data-f=reps][data-i="{i}"][data-j="0"]', '11'); pg.fill(f'input[data-f=wgt][data-i="{i}"][data-j="0"]', '20')
        n0 = len(book(pg, 'Historical Data'))
        pg.click('#saveBtn'); assert orig['exercise'] not in pg.inner_text('.miss') if pg.is_visible('.miss') else True
        pg.click('[data-act=confirm-save]'); pg.wait_for_selector('.result.ok')
        r = book(pg, 'Historical Data')[n0]
        assert r[4] == new and r[7] == 11 and f"instead of {orig['exercise']}" in r[10], r
        # next session is back to the plan
        pg.click('[data-act=close]'); pg.click('[data-act=day][data-day="upper A"]'); pg.wait_for_timeout(300)
        assert pg.evaluate(f"state.entries[{i}].exercise") == orig['exercise'] and not pg.evaluate(f"state.entries[{i}].swappedFrom")

@test
def offline_save_queues_and_sends(E):
    with E.page('?demo') as pg:
        pg.wait_for_selector('.card'); d = pg.evaluate('state.day'); days = pg.evaluate('state.model.days')
        n0 = len(book(pg, 'Historical Data'))
        pg.fill('input[data-f=reps][data-i="1"][data-j="0"]', '9')
        pg.context.set_offline(True)
        pg.click('#saveBtn'); pg.click('[data-act=confirm-save]'); pg.wait_for_selector('.result.ok')
        assert 'Saved on this phone' in pg.inner_text('.result.ok'); shot(pg, 'offline_saved')
        assert len(book(pg, 'Historical Data')) == n0 and pg.evaluate('outbox().length') == 1
        assert pg.evaluate('nextPlanDay().day') == days[(days.index(d) + 1) % len(days)]      # counted locally
        pg.click('[data-act=close]'); assert 'waiting to send' in pg.inner_text('#outboxBan'); shot(pg, 'offline_banner')
        pg.context.set_offline(False)                                                           # 'online' → sent
        pg.wait_for_function("outbox().length === 0", timeout=10000)
        h = book(pg, 'Historical Data'); assert len(h) == n0 + 1 and h[-1][7] == 9, h[-1]
        pg.wait_for_timeout(200); assert pg.inner_text('#outboxBan').strip() == ''
        # a queued save that already reached the sheet isn't written twice
        last = pg.evaluate(f"(() => {{ const r = __demoBook.tabs['Historical Data'].at(-1); return {{ date: r[1], day: r[2], category: r[3], exercise: r[4], set: r[5], targetReps: r[6], actualReps: r[7], targetWgt: r[8], actualWgt: r[9], notes: r[10], plan: r[11] }}; }})()")
        pg.evaluate(f"store.set(OB_KEY(), [{{ rows: [{json.dumps(last)}], day: {json.dumps(d)}, when: '', at: 0 }}])")
        pg.evaluate("flushOutbox()"); pg.wait_for_function("outbox().length === 0", timeout=10000)
        assert len(book(pg, 'Historical Data')) == n0 + 1

@test
def offline_copy_reads_without_network(E):
    with E.page('?demo') as pg:
        pg.wait_for_selector('.card')
        r = pg.evaluate("""(async () => {
          const c = { meta: null, get: {}, raw: {} };
          const rec = { meta: async i => (c.meta = await DemoSource.meta(i)),
            batchGet: async (i, r) => { const v = await DemoSource.batchGet(i, r); r.forEach((x, k) => c.get[x] = v[k]); return v; },
            batchGetRaw: async (i, r) => { const v = await DemoSource.batchGetRaw(i, r); r.forEach((x, k) => c.raw[x] = v[k]); return v; } };
          await readModel('demo', rec);
          const cs = CachedSource(JSON.parse(JSON.stringify(c)));
          const m = await readModel('demo', cs);
          let refused = '';
          try { await cs.update('demo', "'Historical Data'!A1", [[1]]); } catch (e) { refused = e.constructor.name; }
          return [m.model.historyRows.length, state.model.historyRows.length, m.model.days.join(), state.model.days.join(), refused, JSON.stringify(c).length];
        })()""")
        assert r[0] == r[1] and r[2] == r[3] and r[4] == 'OfflineError', r
        assert r[5] < 1_500_000, f'offline copy is {r[5]} bytes'

@test
def kg_lb_switch_saves_kg(E):
    with E.page('?demo') as pg:
        pg.wait_for_selector('.card'); pg.click('[data-act=day][data-day="upper A"]'); pg.wait_for_timeout(300)
        i = 1; ex = pg.evaluate(f"state.entries[{i}].exercise")
        pk = pg.evaluate(f"prevFor(state.entries[{i}].exercise, 1)?.wgt")
        pg.fill(f'input[data-f=wgt][data-i="{i}"][data-j="1"]', '20')                 # typed in kg, then switched
        pg.click(f'#card-{i} [data-act=unit][data-u=lb]'); pg.wait_for_timeout(100)
        card = pg.inner_text(f'#card-{i}'); shot(pg, 'kg_lb_card')
        lb = str(round(float(pk) / 0.45359237, 1)).rstrip('0').rstrip('.')
        assert 'LB' in card.split('\n') and f'@ {lb}' in card, (lb, card)                     # Previous shown in lb
        assert pg.input_value(f'input[data-f=wgt][data-i="{i}"][data-j="1"]') == '44.1'
        pg.fill(f'input[data-f=reps][data-i="{i}"][data-j="0"]', '10'); pg.fill(f'input[data-f=wgt][data-i="{i}"][data-j="0"]', '100')
        pg.fill(f'input[data-f=reps][data-i="{i}"][data-j="1"]', '8')
        assert pg.evaluate(f"localStorage.getItem('wl:unit:' + norm({json.dumps(ex)}))") == '"lb"'
        n0 = len(book(pg, 'Historical Data'))
        pg.click('#saveBtn'); pg.click('[data-act=confirm-save]'); pg.wait_for_selector('.result.ok')
        h = book(pg, 'Historical Data')[n0:]
        assert [r[9] for r in h] == [45.36, 20], [r[9] for r in h]                  # kg in the sheet
        # the next session opens in lb for that exercise, with last time's 45.36 kg shown as 100 lb
        pg.click('[data-act=close]'); pg.click('[data-act=day][data-day="upper A"]'); pg.wait_for_timeout(300)
        assert '10 @ 100' in pg.inner_text(f'#card-{i}'), pg.inner_text(f'#card-{i}')

@test
def body_measurements_add_and_fix(E):
    with E.page('?demo') as pg:
        pg.wait_for_selector('.card')
        open_menu_item(pg, 'hx-body'); pg.wait_for_selector('#bx-weight')
        n0 = len(book(pg, 'Body Data'))
        pg.fill('#bx-weight', '66.4'); pg.click('[data-act=bx-save]')
        assert 'waist' in pg.inner_text('#bxErr').lower() and len(book(pg, 'Body Data')) == n0
        pg.fill('#bx-waist', '79'); pg.fill('#bx-neck', '38'); pg.fill('#bx-chest', '980'); pg.click('[data-act=bx-save]')
        assert 'chest' in pg.inner_text('#bxErr').lower()
        pg.fill('#bx-chest', '98'); pg.click('[data-act=bx-save]'); pg.wait_for_selector('.result.ok'); shot(pg, 'body_saved')
        b = book(pg, 'Body Data'); last = b[-1]
        assert len(b) == n0 + 1 and last[9] == 66.4 and last[3] == 79 and last[2] == 98, last
        assert len(last) <= 11, 'only the typed columns (B–K) are written'
        assert pg.evaluate("state.model.rawData.body.length") == n0 + 1
        # fix it
        pg.click('[data-act=close]'); row = len(b)
        pg.click(f'[data-act=bx-edit][data-r="{row}"]'); pg.wait_for_selector('[data-act=bx-cancel]')
        assert pg.input_value('#bx-weight') == '66.4'
        pg.fill('#bx-weight', '66.9'); pg.click('[data-act=bx-save]'); pg.wait_for_selector('.result.ok')
        b = book(pg, 'Body Data'); assert len(b) == n0 + 1 and b[-1][9] == 66.9

# ------------------------------------------------------------------ runner
# ------------------------------------------------------------------ December check: 15 fixes
def day(pg, d='upper A'):
    pg.wait_for_selector('.card'); pg.click(f'[data-act=day][data-day="{d}"]'); pg.wait_for_timeout(300)
def put(pg, i, j, reps, wgt):
    pg.fill(f'input[data-f=reps][data-i="{i}"][data-j="{j}"]', str(reps)); pg.fill(f'input[data-f=wgt][data-i="{i}"][data-j="{j}"]', str(wgt))
def save(pg, date=None, ok='.result.ok'):
    pg.click('#saveBtn'); pg.wait_for_selector('[data-act=confirm-save]')
    if date: pg.fill('#when', date)
    pg.click('[data-act=confirm-save]'); pg.wait_for_selector(ok)
def clip_done(pg, i): pg.wait_for_function(f"state.entries[{i}].clip?.state === 'done'", timeout=10000)
def videos_on(pg): pg.evaluate("state.model.videos = true; window.__demoTrashed = []; window.__demoUploadStepMs = 20; renderLogger()")
def rows_n(pg): return len(book(pg, 'Historical Data'))
def ago(pg, n): return pg.evaluate(f"toSheetDate(new Date(Date.now() - {n} * 864e5))")

@test
def same_numbers_on_another_date_are_saved(E):
    with E.page('?demo') as pg:
        day(pg); put(pg, 1, 0, 10, 20); save(pg, ago(pg, 2)); pg.click('.result [data-act=close]'); n = rows_n(pg)
        # offline, same numbers, today → sent, and only once even if the first try did get through
        pg.context.set_offline(True); put(pg, 1, 0, 10, 20); save(pg); pg.click('.result [data-act=close]')
        pg.evaluate("window.__u = DemoSource.update; let once = true; DemoSource.update = async (...a) => { const r = await __u.apply(DemoSource, a); if (once) { once = false; throw new TypeError('Load failed'); } return r; }; 0")
        pg.context.set_offline(False); pg.wait_for_timeout(2500)
        assert rows_n(pg) == n + 1
        pg.evaluate("flushOutbox()"); pg.wait_for_function("outbox().length === 0"); pg.wait_for_timeout(300); assert rows_n(pg) == n + 1
        # Try again after an error before anything was written, same numbers as the last row, same date
        pg.evaluate("let k = 0; DemoSource.update = async (...a) => { if (!k++) throw new Error('hiccup'); return __u.apply(DemoSource, a); }; 0")
        put(pg, 1, 0, 10, 20); save(pg, ok='.result.err'); pg.click('[data-act=retry-save]'); pg.wait_for_selector('.result.ok')
        assert rows_n(pg) == n + 2

@test
def next_day_goes_by_date(E):
    with E.page('?demo') as pg:
        day(pg); put(pg, 1, 0, 10, 20); save(pg); pg.click('.result [data-act=close]'); nx = pg.evaluate("nextPlanDay().day")
        day(pg, 'upper B'); put(pg, 1, 0, 10, 77); save(pg, ago(pg, 90)); pg.click('.result [data-act=close]')
        assert pg.evaluate("nextPlanDay().day") == nx
        assert pg.evaluate("fetchModel(state.sheet.id).then(r => nextPlanDay(r.model).day)") == nx
        assert pg.evaluate("[...state.model.prev.values()].every(r => String(r.wgt) !== '77')"), 'an old workout is not "last time"'

@test
def full_storage_never_loses_a_workout(E):
    with E.page('?demo') as pg:
        day(pg); put(pg, 1, 0, 11, 21); pg.wait_for_timeout(400); n = rows_n(pg)
        pg.evaluate("window.__s = Storage.prototype.setItem; Storage.prototype.setItem = function (k, v) { if (k.startsWith('wl:outbox') && localStorage.getItem('wl:cache')) throw new Error('full'); return __s.call(this, k, v); }; localStorage.setItem('wl:cache', 'x'); 0")
        pg.context.set_offline(True); save(pg); assert pg.evaluate("outbox().length") == 1, 'the offline copy makes room'
        pg.click('.result [data-act=close]')
        pg.evaluate("Storage.prototype.setItem = function (k, v) { if (k.startsWith('wl:outbox')) throw new Error('full'); return __s.call(this, k, v); }; 0")
        put(pg, 1, 0, 12, 22); save(pg, ok='.result.err'); assert 'storage is full' in pg.inner_text('#modal')
        assert pg.input_value('input[data-f=reps][data-i="1"][data-j="0"]') == '12' and pg.evaluate("!!store.get(draftKey(state.day))")
        pg.evaluate("Storage.prototype.setItem = __s; 0"); pg.context.set_offline(False); pg.wait_for_function("outbox().length === 0"); pg.wait_for_timeout(300)
        pg.click('[data-act=retry-save]'); pg.wait_for_selector('.result.ok'); assert rows_n(pg) == n + 2

@test
def clips_that_are_not_saved_are_said_and_trashed(E):
    with E.page('?demo') as pg:
        day(pg); videos_on(pg); tr = lambda: pg.evaluate("window.__demoTrashed"); fid = lambda i: pg.evaluate(f"state.entries[{i}].clip.fileId")
        # no sets logged for it
        attach_video(pg, 1); clip_done(pg, 1); a = fid(1); put(pg, 2, 0, 10, 20)
        pg.click('#saveBtn'); assert 'no sets logged with it' in pg.inner_text('#modal'); pg.click('[data-act=confirm-save]'); pg.wait_for_selector('.result.ok'); pg.click('.result [data-act=close]')
        assert tr() == [a]
        # swap, then undo after filming the replacement
        day(pg, 'lower A'); attach_video(pg, 1); clip_done(pg, 1); b = fid(1)
        pg.click('[data-act=swap][data-i="1"]'); assert 'Drive trash' in pg.inner_text('#modal'); pg.click('[data-act=swap-ok]'); pg.wait_for_timeout(200); assert tr() == [a, b]
        attach_video(pg, 1); clip_done(pg, 1); c = fid(1)
        pg.click('[data-act=unswap]'); assert 'Drive trash' in pg.inner_text('#modal'); pg.click('[data-act=unswap][data-sure="1"]'); pg.wait_for_timeout(200)
        assert tr() == [a, b, c] and pg.evaluate("state.entries[1].clip") is None
        # removing an added exercise
        pg.click('[data-act=adhoc]'); pg.click('[data-act=adhoc-add]'); n = pg.evaluate('state.entries.length') - 1; pg.wait_for_timeout(600)
        attach_video(pg, n); clip_done(pg, n); d = fid(n)
        pg.click(f'[data-act=rmex][data-i="{n}"]'); pg.click('[data-act=rmex][data-sure="1"]'); pg.wait_for_timeout(200)
        assert tr() == [a, b, c, d] and pg.evaluate('state.entries.length') == n
        # honest when Drive can't be asked
        attach_video(pg, 1); clip_done(pg, 1); pg.evaluate("window.__demoTrashResult = 'later'"); pg.click('#vid-1 [data-act=vid-remove]'); pg.click('[data-act=vid-remove-yes]'); pg.wait_for_timeout(200)
        assert 'next time' in pg.inner_text('#toast')
        # cancel, then pick another straight away: the second one is kept
        pg.evaluate("window.__demoTrashResult = null; window.__demoUploadStepMs = 200")
        attach_video(pg, 1, name='WRONG.mp4'); pg.click('#vid-1 [data-act=vid-cancel]'); attach_video(pg, 1, name='RIGHT.mp4'); clip_done(pg, 1); pg.wait_for_timeout(1500)
        assert pg.evaluate("state.entries[1].clip.name") == 'RIGHT.mp4'

@test
def past_workout_deletes_keep_or_trash_the_video(E):
    with E.page('?demo') as pg:
        day(pg); videos_on(pg); attach_video(pg, 1); clip_done(pg, 1); c = pg.evaluate("state.entries[1].clip")
        put(pg, 1, 0, 10, 20); put(pg, 1, 1, 9, 20); put(pg, 2, 0, 8, 20); save(pg); pg.click('.result [data-act=close]')
        pg.evaluate("(async () => { await ensureHistCol('ptComment'); const M = state.model.history.map, t = __demoBook.tabs['Historical Data']; t.find(r => r[M.video] === '%s')[M.ptComment] = '=good'; })()" % c['link'])
        open_menu_item(pg, 'hx-workouts'); pg.wait_for_selector('.hx-item'); pg.click('[data-act=hx-open][data-k="0"]'); pg.wait_for_selector('.hx-set')
        M = pg.evaluate("state.model.history.map"); mine = lambda: [r for r in book(pg, 'Historical Data')[1:] if len(r) > M['video'] and r[M['video']] == c['link']]
        pg.click('[data-act=hx-del] >> nth=0'); pg.click('[data-act=hx-save]'); pg.wait_for_function("!HX.busy && HX.cur?.s.rows.length === 2", timeout=10000)
        assert len(mine()) == 1 and str(mine()[0][M['actualReps']]) == '9' and mine()[0][M['ptComment']] == '=good', mine()
        assert pg.evaluate("window.__demoTrashed") == []
        pg.click('[data-act=hx-del] >> nth=0'); pg.click('[data-act=hx-save]'); pg.wait_for_selector('[data-act=hx-save-sure]'); assert "comment is deleted" in pg.inner_text('#modal')
        pg.click('[data-act=hx-save-sure]'); pg.wait_for_function("!HX.busy && HX.cur?.s.rows.length === 1", timeout=10000)
        assert mine() == [] and pg.evaluate("window.__demoTrashed") == [c['fileId']]

@test
def foreign_video_and_new_column_and_notes(E):
    with E.page('?demo') as pg:
        day(pg); videos_on(pg); attach_video(pg, 1); clip_done(pg, 1); put(pg, 1, 0, 10, 20)
        pg.click('[data-act=note][data-i="1"][data-j="0"]'); pg.fill('.set-note input[data-i="1"][data-j="0"]', '8-10')
        sent = "window.__sent = []; { const u = DemoSource.update; DemoSource.update = function (...a) { __sent.push(a[2]); return u.apply(this, a); }; } 0"
        pg.evaluate(sent); save(pg); pg.click('.result [data-act=close]')
        assert "'8-10" in [x for v in pg.evaluate("__sent") for r in v for x in r], 'notes go to Sheets as text'
        assert book(pg, 'Historical Data')[-1][pg.evaluate("state.model.history.map.notes")] == '8-10'
        # the app was open before the column existed
        pg.evaluate("delete state.model.history.map.video; 0"); pg.evaluate("renderMyVideos()"); pg.wait_for_selector('.vr-item')
        pg.evaluate("window.__demoTrashResult = 'foreign'"); pg.click('[data-act=my-vid-del]'); pg.click('[data-act=my-vid-del-yes]'); pg.wait_for_selector('[data-act=my-vid-del-force]')
        assert 'another Google account' in pg.inner_text('#modal') and pg.evaluate("vrLoad().then(x => x.length)") == 1; shot(pg, 'video_foreign')
        pg.click('[data-act=my-vid-del-force]'); pg.wait_for_function("!VR.busy && !document.querySelector('.vr-item')", timeout=10000)

@test
def other_link_keeps_last_number_and_lb_is_exact(E):
    with E.page('?demo') as pg:
        day(pg); put(pg, 1, 0, 10, 33); pg.evaluate("document.querySelector('[data-act=other]').click()"); pg.wait_for_timeout(500)
        assert pg.evaluate("store.get(draftKey('upper A')).entries[1].sets[0].wgt") == '33'
        for kg in (2.5, 7.5, 40, 22.5):
            r = pg.evaluate("""kg => { const e = { exercise: 'zz lb', unit: 'lb', sets: [{ reps: '5', wgt: '' }] }; setWgt(e.sets[0], kg, 'lb'); const a = setKg(e, 0);
              state.model.lastSess.set('zz lb', { key: 'k', date: '2026-01-01', rows: [{ exercise: 'zz lb', set: '1', reps: '5', wgt: String(kg), type: '' }] });
              const typed = { ...e, sets: [{ reps: '5', wgt: kgTo(kg, 'lb') }] }, other = { ...e, sets: [{ reps: '5', wgt: '100' }] };
              return [a, setKg(typed, 0), setKg(other, 0)]; }""", kg)
            assert r == [kg, kg, 45.36], r

# The real Drive code, with Google's answers faked inside the page (slow space check, sharing refused twice)
FAKE_DRIVE = r"""state.token = 't'; state.tokenExpiry = Date.now() + 36e5; window.__calls = []; window.__noShare = false;
{ const realFetch = window.fetch, js = (b, st = 200, h = {}) => new Response(JSON.stringify(b), { status: st, headers: h });
  window.fetch = async (u, o = {}) => { u = String(u); if (!u.includes('googleapis.com')) return realFetch(u, o);
    __calls.push((o.method || 'GET') + ' ' + u.split('googleapis.com')[1].split('?')[0]);
    if (u.includes('/about')) { await sleep(700); return js({ storageQuota: {} }); }
    if (u.includes('/permissions')) return __noShare ? js({ error: { message: 'Sharing is off' } }, 403) : js({ id: 'p' });
    if (u.includes('uploadType')) return js({}, 200, { Location: 'https://up.example/s' });
    return js({ id: 'folder', files: [{ id: 'folder' }] }); }; }
let __n = 0; putChunk = async (u, s, f) => { __calls.push('SEND ' + f.name); await sleep(50); __n++; return { id: 'F' + __n, webViewLink: 'https://drive.google.com/file/d/F' + __n + '/view' }; };
demoUpload = (u, f, file) => driveUpload(u, f, file);
trashFile = eval('(' + trashFile.toString().replace(/if \(DEMO\).*\n/, '') + ')'); 0"""

@test
def real_drive_code_cancel_share_and_later_trash(E):
    with E.page('?demo') as pg:
        day(pg); videos_on(pg); pg.evaluate("loadScript('video.js').then(() => 0)"); pg.evaluate(FAKE_DRIVE)
        calls = lambda: pg.evaluate("__calls")
        # cancelled during the first step, another picked: the first is never sent
        attach_video(pg, 1, name='WRONG.mp4'); pg.click('#vid-1 [data-act=vid-cancel]'); attach_video(pg, 1, name='RIGHT.mp4'); clip_done(pg, 1); pg.wait_for_timeout(900)
        assert [c for c in calls() if 'SEND' in c] == ['SEND RIGHT.mp4'] and pg.evaluate("state.entries[1].clip.name") == 'RIGHT.mp4', calls()
        # sharing fails: Retry shares the same file, it isn't sent again
        pg.evaluate("__calls.length = 0; __noShare = true"); attach_video(pg, 2, name='B.mp4'); pg.wait_for_function("state.entries[2].clip?.state === 'error'")
        assert "couldn't be shared" in pg.inner_text('#vid-2'); fid = pg.evaluate("state.entries[2].clip.fileId")
        pg.evaluate("__noShare = false"); pg.click('#vid-2 [data-act=vid-retry]'); clip_done(pg, 2)
        assert sum('SEND' in c for c in calls()) == 1 and pg.evaluate("state.entries[2].clip.fileId") == fid, calls()
        # sign-in expired: said, remembered, and done later
        pg.evaluate("__calls.length = 0; state.tokenExpiry = 0"); pg.click('#vid-2 [data-act=vid-remove]'); pg.click('[data-act=vid-remove-yes]'); pg.wait_for_timeout(200)
        assert 'next time' in pg.inner_text('#toast') and calls() == [] and pg.evaluate("store.get('wl:trash')") == [fid]
        pg.evaluate("state.tokenExpiry = Date.now() + 36e5; flushTrash = eval('(' + flushTrash.toString().replace('DEMO ||', '') + ')'); flushTrash()"); pg.wait_for_timeout(300)
        assert calls() == ['PATCH /drive/v3/files/' + fid] and pg.evaluate("store.get('wl:trash')") is None, calls()

@test
def sign_out_removes_offline_copy(E):
    with E.page('?demo') as pg:
        pg.wait_for_selector('.card'); pg.evaluate("store.set('wl:cache', { id: 'x' }); document.body.insertAdjacentHTML('beforeend', '<button data-act=signout id=so></button>'); document.getElementById('so').click()")
        assert pg.evaluate("localStorage.getItem('wl:cache')") is None

# ------------------------------------------------------------------ Download my data (the file v2 imports)
XP_SEED = r"""(() => { const T = __demoBook.tabs, H = T['Historical Data'], h = H.findIndex(r => r.includes('Exercise')), c = H[h];
  const w = Math.max(...H.map(r => r.length)); c[w] = 'Set Type'; c[w + 1] = 'Video'; c[w + 2] = 'PT Comment';
  const at = n => c.indexOf(n), row = o => { const r = Array(w + 3).fill(''); for (const k in o) r[at(k)] = o[k]; H.push(r); };
  const b = { 'Date': 46350, 'Day': 'upper A', 'Category': 'chest', 'Exercise': 'zz press', 'Target Reps': 46244, 'Plan Name': T.Plan.flat().find(x => /Plan/.test(x) && !/Name/.test(x)) };
  row({ ...b, 'Set': 1, 'Actual Reps': 12, 'Actual Wgt': 7.5, 'Set Type': 'Warm-up' });
  row({ ...b, 'Set': 2, 'Actual Reps': 8, 'Actual Wgt': 22.68, 'Target Wgt': 22.5, 'Notes': '8-10', 'Video': 'https://drive.google.com/file/d/abc/view', 'PT Comment': '=good depth' });
  row({ ...b, 'Set': 3, 'Actual Reps': 6, 'Actual Wgt': '', 'Set Type': 'D', 'Video': 'deleted by trainee' });
  row({ ...b, 'Set': 4, 'Actual Reps': 5, 'Actual Wgt': 20, 'Set Type': 'to failure', 'Date': '11/25/2026' });
  T['Body Data'].push(['', 46350, 101.5, 80, '', '', '', '', 38, 67.25, 95, 25, 0.2]);
  T['Diet Log'] && T['Diet Log'].push([46350, 'Lunch', 'planned', 'rice (cooked)', 1500, 'g', 1500, 1950, 40.5, '', 4.5, 'x', '', '']);
  T['Plan Archive'] = [['Archived on', 'Plan Name', 'Day', 'Category', 'Exercise', '# Sets', 'Target Reps', 'Rest', 'Notes', 'Exercise Video link', 'Weekly Cardio (min)'],
    ['2026-05-01 10:00:00', 'Old plan', 'A', 'chest', 'zz press', 3, 10, 1, 'slow', 'https://youtu.be/x', 90], ['2026-05-01 10:00:00', 'Old plan', 'B', 'legs', 'zz squat', 4, '8-10', 120, '', '', 90],
    ['2026-08-01 09:30:00', 'Second plan', 'A', 'chest', 'zz press', 3, 10, '', '', '', '']];
  T['PT Targets'] = [['Day', 'Exercise', 'Set', 'Reps', 'Weight', 'Note', 'Plan Name', 'Saved at', 'Used on'], ['upper A', 'zz press', 1, 10, 22.5, 'slow', 'P', '2026-11-04 09:00', ''], ['upper A', 'zz press', 3, 8, '', '', 'P', '2026-11-04 09:00', '']];
  const get = DemoSource.batchGet; DemoSource.batchGet = async (id, r) => (await get.call(DemoSource, id, r)).map(t => t.map(x => x.map(v => v === '46244' ? '8-10' : v)));     // as Sheets shows it
  window.__writes = []; for (const k of ['update', 'batchUpdateValues', 'addRows', 'addColumns', 'addSheet', 'deleteRows']) { const f = DemoSource[k]; DemoSource[k] = function (...a) { __writes.push(k); return f.apply(this, a); }; }
})()"""
LOG_KEYS = {'date', 'meal', 'status', 'food', 'amount', 'unit', 'grams', 'kcal', 'p', 'c', 'f', 'notes'}
def xp_open(pg):
    pg.evaluate("Object.defineProperty(navigator, 'canShare', { value: undefined, configurable: true })")
    open_menu_item(pg, 'xp-start'); pg.wait_for_selector('[data-act=xp-save], #modal .result.err', timeout=15000)
def xp_file(pg):
    with pg.expect_download() as d: pg.click('[data-act=xp-save]')
    return d.value.suggested_filename, json.load(open(d.value.path(), encoding='utf-8'))
def xp_check(d):
    """Every date is text, every key is there."""
    iso = lambda s: len(s) == 10 and s[4] == s[7] == '-' and s.replace('-', '').isdigit()
    assert (d['app'], d['kind'], d['version']) == ('workout-log', 'export', 1)
    for r in d['history']:
        assert set(r) == {'date', 'day', 'category', 'exercise', 'set', 'targetReps', 'reps', 'targetWgt', 'wgt', 'notes', 'plan', 'type', 'video', 'ptComment'} and iso(r['date']), r
        assert all(r[k] == '' or isinstance(r[k], (int, float)) for k in ('set', 'reps', 'wgt', 'targetWgt')) and r['type'] in ('', 'warm-up', 'drop', 'failure'), r
    for r in d.get('measurements', []): assert set(r) == {'date', 'weight', 'waist', 'neck', 'hips', 'chest', 'larm', 'rarm', 'lleg', 'rleg'} and iso(r['date']), r
    for r in d.get('diet', {}).get('log', []): assert set(r) == LOG_KEYS and iso(r['date']), r
    for p in [d['plan'], *d.get('archive', [])]:
        for x in [x for y in p['days'] for x in y['exercises']]: assert set(x) == {'exercise', 'category', 'sets', 'reps', 'restSec', 'comment', 'video'}, x

@test
def export_full_file_trainee_and_pt(E):
    files = []
    for query in ('?demo', '?demo&pt'):
        with E.page(query) as pg:
            pg.wait_for_selector('.card'); assert not loaded(pg, 'export.js'), 'loaded only when used'
            pg.evaluate(XP_SEED); before = pg.evaluate("JSON.stringify(__demoBook.tabs)")
            xp_open(pg); txt = pg.inner_text('#modal'); shot(pg, 'export_' + ('pt' if 'pt' in query else 'trainee')); name, d = xp_file(pg); xp_check(d); files.append(d)
            assert pg.evaluate("__writes") == [] and pg.evaluate("JSON.stringify(__demoBook.tabs)") == before, 'read only'
            assert name.startswith('workout-log-export-demo-workout-tracker-20') and name.endswith('.json'), name
            assert 'only to your PT' in txt and ('trainee has workouts waiting' in txt) == ('pt' in query), txt
            n = len({(r['date'], r['day'].lower(), r['plan'].lower()) for r in d['history']})
            assert f"{n:,}" in txt and f"{len(d['history']):,}" in txt and str(len(d['measurements'])) in txt, txt
            assert len(d['history']) == pg.evaluate("__demoBook.tabs['Historical Data'].slice(state.model.history.headerRow + 1).length")
            z = d['history'][-4:]
            assert [r['type'] for r in z] == ['warm-up', '', 'drop', 'failure'] and [r['wgt'] for r in z] == [7.5, 22.68, '', 20] and z[0]['targetReps'] == '8-10', z
            assert z[0]['date'] == '2026-11-24' and z[3]['date'] == '2026-11-25' and z[1]['notes'] == '8-10', z
            assert (z[1]['video'], z[1]['ptComment'], z[2]['video'], z[0]['ptComment']) == ('https://drive.google.com/file/d/abc/view', '=good depth', '', ''), z
            assert d['measurements'][-1] == {'date': '2026-11-24', 'weight': 67.25, 'waist': 80, 'neck': 38, 'hips': 95, 'chest': 101.5, 'larm': '', 'rarm': '', 'lleg': '', 'rleg': ''}
            assert [(a['name'], a['archivedAt'], a['cardioMinPerWeek'], len(a['days'])) for a in d['archive']] == [('Old plan', '2026-05-01 10:00:00', 90, 2), ('Second plan', '2026-08-01 09:30:00', None, 1)]
            a = d['archive'][0]['days']; assert a[0]['exercises'][0]['restSec'] == 60 and a[1]['exercises'][0]['restSec'] == 120 and a[1]['exercises'][0]['reps'] == '8-10' and d['archive'][1]['days'][0]['exercises'][0]['restSec'] == ''
            assert d['targets'] == [{'day': 'upper A', 'plan': 'P', 'savedAt': '2026-11-04 09:00', 'usedOn': '', 'items': [{'exercise': 'zz press', 'sets': [{'reps': 10, 'wgt': 22.5, 'note': 'slow'}, {'reps': '', 'wgt': '', 'note': ''}, {'reps': 8, 'wgt': '', 'note': ''}]}]}]
            assert len(d['foods']) == 20 and d['foods'][1] == {'name': 'egg', 'group': 'protein', 'kcal': 143, 'p': 12.6, 'c': 0.7, 'f': 9.5, 'unit': 'egg', 'gpu': 55} and d['foods'][0]['gpu'] == 0
            P = d['diet']['plan']; assert P['cheat'] == {'n': 1, 'weeks': 2} and P['water'] == 8 and P['daily']['kcal'] == {'mode': 'max', 'val': 2200} and P['supps'][0] == {'name': 'Creatine', 'amount': '5 g', 'when': 'daily'}
            assert P['meals'][0]['planned'][0] == {'food': 'egg', 'amount': 3, 'unit': 'egg'} and 'group: protein' in P['meals'][0]['allowed'] and len(P['meals']) == 4
            L = d['diet']['log']; assert len(L) == pg.evaluate("__demoBook.tabs['Diet Log'].length - 1") and L[-1] == {'date': '2026-11-24', 'meal': 'Lunch', 'status': 'planned', 'food': 'rice (cooked)', 'amount': 1500, 'unit': 'g', 'grams': 1500, 'kcal': 1950, 'p': 40.5, 'c': '', 'f': 4.5, 'notes': 'x'}, L[-1]
            assert any(r['meal'] == 'Supplement' and r['food'] == 'Creatine' for r in L) and any(r['meal'] == 'Water' and isinstance(r['amount'], int) for r in L)
            # the plan: same as the PT's own plan file; the switches; nothing private
            if 'pt' in query:
                f = pg.evaluate("(() => { state.sheet.name = 'x'; return planToFile(); })()"); assert f['days'] == d['plan']['days'] and f['name'] == d['plan']['name'] and f['cardioMinPerWeek'] == d['plan']['cardioMinPerWeek']
            assert d['plan']['askAi'] is False and d['plan']['videos'] is False and len(d['library']) == pg.evaluate("state.model.library.length")
            s = json.dumps(d); assert pg.evaluate("state.sheet.id") not in s and 'Workout Tracker' not in s and 'token' not in s
    for f in files: f.pop('exportedAt')
    assert files[0] == files[1], 'the trainee and the PT get the same file'

@test
def export_without_optional_tabs_and_rest_minutes(E):
    with E.page('?demo&nodiet') as pg:
        pg.wait_for_selector('.card')
        pg.evaluate("""(() => { delete __demoBook.tabs['Body Data']; const P = __demoBook.tabs.Plan, m = state.model.planMeta;
          P[m.headerRow + 1][m.map.rest] = 1; P[m.headerRow + 2][m.map.rest] = '1.5'; P[m.headerRow + 3][m.map.rest] = 90; P[m.headerRow + 1][m.map.video] = ''; const l = __demoBook.tabs.Settings.find(r => r.includes(P[m.headerRow + 1][m.map.exercise])); window.__v = l.find(x => /^http/.test(x)) || ''; })()""")
        xp_open(pg); _, d = xp_file(pg); xp_check(d)
        assert set(d) == {'app', 'kind', 'version', 'exportedAt', 'plan', 'library', 'history'}, set(d)
        x = d['plan']['days'][0]['exercises']; assert [e['restSec'] for e in x[:3]] == [60, 90, 90] and x[0]['video'] == pg.evaluate('__v')
        assert all(r['type'] == '' and r['video'] == '' and r['ptComment'] == '' for r in d['history'])

@test
def export_sends_waiting_workouts_first(E):
    with E.page('?demo') as pg:
        day(pg); put(pg, 1, 0, 13, 23); pg.context.set_offline(True); save(pg); pg.click('.result [data-act=close]')
        pg.evaluate("loadScript('export.js').catch(() => 0)")
        pg.evaluate("window.__u = DemoSource.update; DemoSource.update = async () => { throw new Error('sheet is protected'); }; 0"); pg.context.set_offline(False); pg.wait_for_timeout(1200)
        n = rows_n(pg); xp_open(pg); assert '1 workout not sent' in pg.inner_text('#modal') and 'No file was made' in pg.inner_text('#modal') and pg.evaluate("XP.data") is None; shot(pg, 'export_stop')
        put_day = pg.evaluate("DemoSource.update = __u; 0"); pg.click('[data-act=xp-start]'); pg.wait_for_selector('[data-act=xp-save]', timeout=15000)
        _, d = xp_file(pg); assert rows_n(pg) == n + 1 and pg.evaluate("outbox().length") == 0 and (d['history'][-1]['reps'], d['history'][-1]['wgt']) == (13, 23), d['history'][-1]
        # offline: stops, no file
        pg.click('[data-act=close]'); pg.context.set_offline(True); xp_open(pg); assert 'offline' in pg.inner_text('#modal') and pg.evaluate("XP.data") is None; pg.context.set_offline(False)

@test
def export_failures_and_unreadable_rows(E):
    with E.page('?demo') as pg:
        pg.wait_for_selector('.card'); pg.evaluate("window.__r = DemoSource.batchGetRaw; DemoSource.batchGetRaw = async () => { throw new Error('Quota exceeded'); }; 0")
        xp_open(pg); assert 'Quota exceeded' in pg.inner_text('#modal') and pg.locator('[data-act=xp-save]').count() == 0 and pg.evaluate("XP.data") is None
        # only part of the answer
        pg.evaluate("DemoSource.batchGetRaw = async (id, r) => (await __r.call(DemoSource, id, r)).slice(1); 0"); pg.click('[data-act=xp-start]'); pg.wait_for_function("document.querySelector('#modal').innerText.includes('only part')", timeout=10000)
        # a save lands between the two reads
        pg.evaluate("DemoSource.batchGetRaw = async (id, r) => { const x = await __r.call(DemoSource, id, r); x[0].splice(-1); return x; }; 0"); pg.click('[data-act=xp-start]'); pg.wait_for_function("document.querySelector('#modal').innerText.includes('changed while')", timeout=10000)
        # rows that can't go in are listed, with their row numbers; an unsaved entry is mentioned
        pg.evaluate("DemoSource.batchGetRaw = __r; (() => { const H = __demoBook.tabs['Historical Data'], M = state.model.history.map, r = H[H.length - 1].slice(); r[M.date] = '25/11/2026'; H.push(r); window.__row = H.length; })()")
        pg.click('[data-act=xp-start]'); pg.wait_for_selector('[data-act=xp-save]', timeout=15000); txt = pg.inner_text('#modal')
        assert f"row {pg.evaluate('__row')}" in txt and 'no readable date' in txt, txt
        _, d = xp_file(pg); xp_check(d); assert len(d['history']) == pg.evaluate("__row - state.model.history.headerRow - 2")
        pg.click('[data-act=close]'); day(pg); put(pg, 1, 0, 10, 20); pg.wait_for_timeout(500); xp_open(pg); assert 'typed in for upper A' in pg.inner_text('#modal')

def main():
    want = sys.argv[1:]
    port = free_port()
    srv = subprocess.Popen([sys.executable, '-m', 'http.server', str(port), '--bind', '127.0.0.1'], cwd=ROOT, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    time.sleep(0.8)
    failed = []
    try:
        with sync_playwright() as pw:
            E = Env(pw, f'http://127.0.0.1:{port}/')
            for t in TESTS:
                if want and not any(w in t.__name__ for w in want): continue
                t0 = time.time()
                try: t(E); print(f'  ✓ {t.__name__} ({time.time() - t0:.1f}s)')
                except Exception as e:
                    failed.append(t.__name__); print(f'  ✗ {t.__name__}: {e}'); traceback.print_exc(limit=2)
    finally: srv.terminate()
    print(f"\n{'FAILED: ' + ', '.join(failed) if failed else 'All tests passed.'}")
    sys.exit(1 if failed else 0)

if __name__ == '__main__': main()
