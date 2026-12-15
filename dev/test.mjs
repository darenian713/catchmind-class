// End-to-end test against the Firebase emulators (database + anonymous auth, security rules on).
import { createRequire } from 'node:module'; const { chromium } = createRequire(import.meta.url)('playwright');
import http from 'node:http';
import { readFileSync } from 'node:fs';

const HTML_PATH = process.argv[2];
const N = Number(process.argv[3] || 25);
const NM = 'node_modules/firebase/'; // run from dev/ after npm install

const server = http.createServer((req, res) => {
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  res.end(readFileSync(HTML_PATH));
}).listen(8080, '127.0.0.1');

const CONFIG = JSON.stringify({
  apiKey: 'fake-api-key', authDomain: 'demo-catchmind.firebaseapp.com',
  databaseURL: 'https://demo-catchmind-default-rtdb.firebaseio.com', projectId: 'demo-catchmind', appId: '1:1:web:1'
});

const browser = await chromium.launch();
const errors = [];
const adRequests = { teacher: 0, student: 0 };

async function newPage(tag) {
  const ctx = await browser.newContext({ viewport: tag === 'teacher' ? { width: 1400, height: 900 } : { width: 1024, height: 700 } });
  await ctx.addInitScript(c => { window.__firebase_config = c; }, CONFIG);
  await ctx.route('**/*', route => {
    const url = route.request().url();
    if (url.startsWith('http://127.0.0.1')) return route.continue();
    const m = url.match(/^https:\/\/www\.gstatic\.com\/(?:firebasejs\/10\.12\.2|__local)\/(firebase-[a-z]+\.js)$/);
    if (m) {
      const isLocal = url.includes('/__local/');
      const file = (!isLocal && (m[1] === 'firebase-auth.js' || m[1] === 'firebase-database.js')) ? 'shim/' + m[1] : NM + m[1];
      return route.fulfill({ status: 200, contentType: 'application/javascript', body: readFileSync(file) });
    }
    if (url.includes('googlesyndication')) adRequests[tag === 'teacher' ? 'teacher' : 'student']++;
    return route.abort();
  });
  const page = await ctx.newPage();
  page.on('pageerror', e => errors.push(`[${tag}] pageerror ${e.message}`));
  page.on('console', m => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(`[${tag}] ${m.text()}`); });
  return { ctx, page };
}

const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`); };

// Count non-white pixels in a canvas
const inkCount = (page, id) => page.evaluate(id => {
  const c = document.getElementById(id);
  if (!c.width) return -1;
  const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
  let n = 0; for (let i = 0; i < d.length; i += 4) if (d[i] < 200 || d[i + 1] < 200 || d[i + 2] < 200) n++;
  return n;
}, id);

// Raw DB access from inside a page (same app instance/auth as the page)
const dbTry = (page, op, path, value) => page.evaluate(async ({ op, path, value }) => {
  const { getApp } = await import('https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js');
  const dbm = await import('https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js');
  const db = dbm.getDatabase(getApp());
  try {
    if (op === 'get') { const s = await dbm.get(dbm.ref(db, path)); return { ok: true, val: s.val() }; }
    await dbm.set(dbm.ref(db, path), value); return { ok: true };
  } catch (e) { return { ok: false, err: String(e.message || e) }; }
}, { op, path, value });

try {
  // ---------- teacher creates room ----------
  const T = await newPage('teacher');
  await T.page.goto('http://127.0.0.1:8080/');
  await T.page.click('#btn-create-room');
  await T.page.waitForSelector('#view-teacher:not(.hidden)', { timeout: 15000 });
  const code = (await T.page.textContent('#teacher-room-code-display')).trim();
  check('teacher creates room', /^\d{4}$/.test(code), code);
  const qrSvg = await T.page.$$eval('#teacher-qr-large svg rect, #teacher-qr-large svg path', els => els.length);
  check('QR code rendered on TV', qrSvg > 0);
  const qrUrl = (await T.page.textContent('#placeholder-join-url')).trim();
  check('QR join URL contains room', qrUrl === `http://127.0.0.1:8080/?room=${code}`, qrUrl);
  await T.page.screenshot({ path: 'shot-teacher-waiting.png' });

  // ---------- N students join via the QR URL, all at once ----------
  const S = [];
  for (let i = 0; i < N; i++) S.push(await newPage('student'));
  const t0 = Date.now();
  await Promise.all(S.map(async (s, i) => {
    await s.page.goto(qrUrl);
    await s.page.fill('#input-join-name', `학생${String(i + 1).padStart(2, '0')}`);
    await s.page.fill('#input-join-pin', String(1000 + i));
    await s.page.click('#btn-join-room');
    await s.page.waitForSelector('#view-student:not(.hidden)', { timeout: 20000 });
  }));
  check(`${N} students joined concurrently via QR URL`, true, `${Date.now() - t0}ms`);
  check('QR lobby hides teacher card', await S[0].page.isHidden('#card-teacher'));
  await T.page.waitForFunction(n => document.getElementById('teacher-student-count').textContent === String(n), N, { timeout: 10000 });
  check('teacher sees all students', true);
  await S[0].page.screenshot({ path: 'shot-student-waiting.png' });

  // ---------- start round: painter = 학생01 ----------
  const painter = S[0].page;
  await T.page.click('#btn-open-round-modal');
  await T.page.fill('#input-secret-word', '코끼리');
  const painterSid = await T.page.$eval('#select-painter-student', sel => [...sel.options].find(o => o.textContent.startsWith('학생01')).value);
  await T.page.selectOption('#select-painter-student', painterSid);
  await T.page.click('#btn-confirm-start-round');
  await painter.waitForSelector('#student-painter-screen:not(.hidden)', { timeout: 10000 });
  await painter.waitForFunction(() => document.getElementById('painter-word-display').textContent === '코끼리', null, { timeout: 10000 });
  check('painter sees secret word', true);
  await S[1].page.waitForSelector('#student-guesser-screen:not(.hidden)', { timeout: 10000 });

  // ---------- security: guesser cannot read the word / answers / pins, cannot change score ----------
  const g = S[1].page;
  const sec = await dbTry(g, 'get', `roomSecrets/${code}`);
  check('guesser CANNOT read secret word', !sec.ok, sec.err);
  const st = await dbTry(g, 'get', `rooms/${code}/state`);
  check('room state has no word during drawing', st.ok && !JSON.stringify(st.val).includes('코끼리'));
  const pins = await dbTry(g, 'get', `roomPins/${code}`);
  check('student CANNOT read PINs', !pins.ok);
  const g1sid = await g.evaluate(() => JSON.parse(localStorage.getItem('cm_student_session')).sid);
  const cheat = await dbTry(g, 'set', `rooms/${code}/students/${g1sid}/score`, 999);
  check('student CANNOT change own score', !cheat.ok);
  const fakeDraw = await dbTry(g, 'set', `drawings/${code}/x/hack`, { c: '#000', s: 5, p: [0, 0] });
  check('non-painter CANNOT draw', !fakeDraw.ok);

  // ---------- live drawing: viewers see ink BEFORE the painter lifts the pen ----------
  const box = await painter.$eval('#painter-canvas', c => { const r = c.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; });
  await painter.mouse.move(box.x + box.w * 0.2, box.y + box.h * 0.3);
  await painter.mouse.down();
  for (let k = 0; k <= 30; k++) {
    await painter.mouse.move(box.x + box.w * (0.2 + 0.02 * k), box.y + box.h * (0.3 + 0.01 * k));
    await painter.waitForTimeout(15);
  }
  await painter.waitForTimeout(600);
  const midTeacher = await inkCount(T.page, 'teacher-canvas');
  const midGuesser = await inkCount(S[5].page, 'guesser-canvas');
  check('stroke streams live while pen is still down', midTeacher > 50 && midGuesser > 50, `teacher ink=${midTeacher}, guesser ink=${midGuesser}`);
  await painter.mouse.up();
  // second stroke (circle)
  await painter.mouse.move(box.x + box.w * 0.7, box.y + box.h * 0.5);
  await painter.mouse.down();
  for (let k = 0; k <= 40; k++) {
    const a = (k / 40) * Math.PI * 2;
    await painter.mouse.move(box.x + box.w * (0.7 + 0.1 * Math.cos(a)), box.y + box.h * (0.5 + 0.16 * Math.sin(a)));
  }
  await painter.mouse.up();
  await painter.waitForTimeout(800);
  const pInk = await inkCount(painter, 'painter-canvas');
  const tInk = await inkCount(T.page, 'teacher-canvas');
  check('teacher canvas matches painter (ink present)', tInk > 0.5 * pInk * (await T.page.$eval('#teacher-canvas', c => c.width)) / (await painter.$eval('#painter-canvas', c => c.width)), `painter=${pInk}, teacher=${tInk}`);
  await T.page.screenshot({ path: 'shot-teacher-drawing.png' });
  await painter.screenshot({ path: 'shot-painter.png' });

  // ---------- reconnect: a guesser reloads mid-round → same identity, drawing restored ----------
  const r = S[3].page;
  const scoreBefore = await r.textContent('#student-my-score');
  await r.reload();
  await r.waitForSelector('#student-guesser-screen:not(.hidden)', { timeout: 15000 });
  await r.waitForTimeout(800);
  check('reload auto-resumes same student', (await r.textContent('#student-my-name')) === '학생04' && (await r.textContent('#student-my-score')) === scoreBefore);
  check('drawing restored after reload', (await inkCount(r, 'guesser-canvas')) > 100);

  // ---------- answering: everyone submits; auto-grade when all done ----------
  await T.page.click('#btn-force-end');
  await S[1].page.waitForSelector('#modal-answer-popup:not(.hidden)', { timeout: 10000 });
  check('answer popup opens for guessers', true);
  check('painter gets no answer popup', await painter.isHidden('#modal-answer-popup'));
  const correctN = Math.floor((N - 1) / 2); // > 1/3 → success
  const t1 = Date.now();
  await Promise.all(S.slice(1).map(async (s, j) => {
    await s.page.fill('#input-answer-text', j < correctN ? (j % 2 ? '코 끼 리' : '코끼리') : '<img src=x onerror=alert(1)>');
    await s.page.click('#btn-submit-answer');
  }));
  await T.page.waitForSelector('#modal-round-result:not(.hidden)', { timeout: 15000 });
  check('auto-graded once all submitted', true, `${Date.now() - t1}ms for ${N - 1} answers`);
  const title = await T.page.textContent('#result-rule-title');
  check('1/3 rule result correct', title.includes(`${correctN}/${N - 1}`) && title.includes('성공'), title.trim());
  const xssImgs = await T.page.$$eval('#result-answers-grid img', e => e.length);
  check('answers rendered as text (no HTML injection)', xssImgs === 0);
  await T.page.screenshot({ path: 'shot-teacher-result.png' });

  await S[1].page.waitForSelector('#modal-student-result:not(.hidden)', { timeout: 10000 });
  await S[1].page.waitForFunction(() => document.getElementById('student-res-total-score').textContent === '10점', null, { timeout: 5000 });
  check('correct guesser +10', true);
  const wrong = S[N - 1].page;
  await wrong.waitForSelector('#modal-student-result:not(.hidden)');
  check('wrong guesser 0', (await wrong.textContent('#student-res-badge')).includes('0점'));
  await painter.waitForFunction(() => document.getElementById('student-my-score').textContent === '10점', null, { timeout: 5000 });
  check('painter +10 on success', true);
  await S[1].page.screenshot({ path: 'shot-student-result.png' });
  const late = await dbTry(S[2].page, 'set', `roomAnswers/${code}/whatever/x`, { text: 'a' });
  check('cannot submit outside answering phase', !late.ok);

  // ---------- device switch: same name, wrong PIN then right PIN ----------
  const D = await newPage('student');
  await D.page.goto(qrUrl);
  await D.page.fill('#input-join-name', '학생03');
  await D.page.fill('#input-join-pin', '9999');
  await D.page.click('#btn-join-room');
  await D.page.waitForTimeout(1500);
  check('wrong PIN rejected on new device', await D.page.isHidden('#view-student'));
  await D.page.fill('#input-join-pin', '1002');
  await D.page.click('#btn-join-room');
  await D.page.waitForSelector('#view-student:not(.hidden)', { timeout: 10000 });
  check('right PIN restores on new device', (await D.page.textContent('#student-my-score')) === '10점', await D.page.textContent('#student-my-score'));

  // ---------- next round resets, kick works ----------
  await T.page.click('#btn-close-result-modal');
  await S[2].page.waitForSelector('#student-waiting-screen:not(.hidden)', { timeout: 10000 });
  check('back to waiting for everyone', true);
  T.page.once('dialog', d => d.accept());
  const kickSid = await T.page.$eval('#teacher-student-list', el => {
    const row = [...el.children].find(r => r.textContent.includes(`학생${String(document.querySelectorAll('#teacher-student-list > div').length).padStart(2, '0')}`));
    return row.querySelector('[data-kick-id]').dataset.kickId;
  });
  const kicked = S[N - 1].page;
  kicked.once('dialog', d => d.accept());
  await T.page.click(`[data-kick-id="${kickSid}"]`);
  await kicked.waitForSelector('#card-student:not(.hidden)', { timeout: 10000 });
  check('kicked student returns to lobby', true);
  await T.page.waitForTimeout(800);
  check('teacher list shrinks after kick', (await T.page.textContent('#teacher-student-count')) === String(N - 1));

  // ---------- presence: closing a tablet shows offline ----------
  await S[4].ctx.close();
  await T.page.waitForFunction(() => document.querySelectorAll('#teacher-student-list .opacity-50').length >= 1, null, { timeout: 15000 });
  check('closed tablet shows as offline', true);

  // ---------- teacher refresh → resume ----------
  await T.page.reload();
  await T.page.waitForSelector('#resume-box:not(.hidden)');
  await T.page.click('#btn-resume');
  await T.page.waitForSelector('#view-teacher:not(.hidden)', { timeout: 10000 });
  check('teacher resumes room after refresh', (await T.page.textContent('#teacher-room-code-display')) === code);

  check('no ad script on student tablets', adRequests.student === 0, `teacher=${adRequests.teacher}, student=${adRequests.student}`);
} catch (e) {
  console.log('TEST ERROR', e);
  results.push({ name: 'exception', ok: false });
} finally {
  const unexpected = errors.filter(e => !/PERMISSION_DENIED|permission_denied|Permission denied/i.test(e));
  console.log('\nconsole errors (excluding expected permission denials):', unexpected.length);
  unexpected.slice(0, 15).forEach(e => console.log('  ', e));
  const failed = results.filter(r => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} passed`);
  await browser.close();
  server.close();
}
