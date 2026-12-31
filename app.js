const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const VERSION = 'english-dictation-7';   // 앱을 새로 올릴 때 sw.js의 이름과 함께 올린다
const TIMES = 5, LEAST = 0, MOST = 5, AGAIN = 5;   // 연습장에 쓰는 횟수의 기본값과 가장 적은 값, 가장 많은 값, 시험이 끝나고 틀린 문장을 쓰는 횟수
const PER_LINE = 28;   // 한 줄에 쓰는 글자 수. 긴 문장은 줄을 늘린다
const WON = 1500;   // 달러를 원으로 어림할 때 쓰는 값

// 다른 앱과 같은 주소에 올려도 섞이지 않게 저장 이름을 다르게 한다.
const Store = (() => {
  const open = new Promise((ok, no) => {
    const r = indexedDB.open('english-dictation', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('kv');
    r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error);
  });
  const run = async (mode, f) => {
    const db = await open;
    return new Promise((ok, no) => {
      const t = db.transaction('kv', mode), q = f(t.objectStore('kv'));
      t.oncomplete = () => ok(q.result); t.onerror = t.onabort = () => no(t.error);
    });
  };
  return { get: k => run('readonly', s => s.get(k)), set: (k, v) => run('readwrite', s => s.put(v, k)), keys: () => run('readonly', s => s.getAllKeys()),
    swap: (gone, put) => run('readwrite', s => { gone.forEach(k => s.delete(k)); let q; for (const [k, v] of put) q = s.put(v, k); return q; }) };
})();

// plans: 아이마다 { start: 처음 할 쪽, times: 처음 쓸 횟수 }. start: 부모님 메뉴에서 바꾼 처음 할 쪽
// base: 부모님이 고친 횟수 { n, at }. 그 뒤에 본 시험부터 다시 더하고 뺀다. early: 다음 것을 미리 열어 준 날짜. use: 달마다 채점 요금(달러)과 횟수
const S = { key: '', pin: '', names: ['첫째'], plans: [], kid: 0, start: {}, base: {}, early: {}, use: {}, backup: 0, sound: { rate: 1, vol: 1 }, sheets: {} };
const pics = {};   // 앱 파일에 함께 담긴 책 쪽 그림. 넣은 문제지의 그림은 pic/번호로 따로 저장하고 볼 때만 꺼낸다
const bundled = new Set();   // 앱 파일에 함께 담긴 문제지. 기기에 다시 저장하지 않는다.
// 기록은 works['아이/쪽']. st: study 연습장에 쓰는 중, test 시험 보는 중, mark 스스로 채점하는 중, end 끝남
// tri: 연습장에 쓸 때 책 쪽 그림에 표시한 세모, ink: 문장마다 글씨, mark: 문장마다 아이의 O/X, res: 문장마다 2차 채점 결과 { r, read, claim }
const works = {};
const view = { page: 'home', unit: null, busy: false, error: '', parent: false, look: null, answers: false };

const sheets = () => Object.values(S.sheets).sort((a, b) => a.id - b.id);
const nameOf = sh => `${Math.floor(sh.id / 100)}권 DAY ${sh.id % 100}`;
const sheet = () => S.sheets[view.unit];
const lines = sh => sh.rows.flatMap(r => r.s || []);   // 문장 번호는 이 순서대로 1부터
const wid = (id = view.unit, kid = S.kid) => kid + '/' + id;
const work = (id, kid) => works[wid(id, kid)];
const newWork = () => ({ st: 'study', ink: {}, mark: {}, res: {} });
const inkOf = (w, n) => w.ink[n] ||= { s: [] };
const markOf = (w, n) => w.mark[n] ||= { s: [], v: null };
const kindOf = text => 'l' + Math.ceil(text.length / PER_LINE);
const begun = w => w.st !== 'study' || w.tri?.length || Object.values(w.ink).some(t => t.s.length);

/* ---------- 오늘 할 것과 쓸 횟수 ---------- */
const dayKey = at => { const d = new Date(at); return [d.getFullYear(), d.getMonth() + 1, d.getDate()].map(n => String(n).padStart(2, '0')).join('-'); };
const dayName = at => { const d = new Date(at); return `${d.getMonth() + 1}월 ${d.getDate()}일`; };
const today = () => dayKey(Date.now());
const startOf = () => S.sheets[S.start[S.kid] ?? S.plans[S.kid]?.start] || sheets()[0];
const next = () => sheets().find(sh => sh.id >= startOf().id && work(sh.id).st !== 'end');
const done = () => sheets().map(sh => ({ sh, w: work(sh.id) })).filter(x => x.w.st === 'end').sort((a, b) => a.w.graded - b.w.graded);
// 한 문장이라도 틀리면 +1, 모두 맞으면 -1. 읽지 못한 문장이 남아 있으면 부모님이 정할 때까지 그대로 둔다.
const stepOf = w => { const all = Object.values(w.res).map(r => r.r); return all.includes('X') ? 1 : all.includes('?') ? 0 : -1; };
const fit = n => Math.min(MOST, Math.max(LEAST, n));
// 횟수는 저장하지 않고 기록에서 셈한다. 부모님이 결과를 바꾸면 횟수도 따라 바뀐다.
function times(before = Infinity) {
  const base = S.base[S.kid] || { n: S.plans[S.kid]?.times ?? TIMES, at: 0 };
  return done().filter(x => x.w.graded > base.at && x.w.graded < before).reduce((n, x) => fit(n + stepOf(x.w)), fit(base.n));
}
// 하루에 한 쪽. 앞의 것을 끝낸 다음 날이 되면 열린다.
function openNow() {
  const last = done().pop();
  return !last || dayKey(last.w.graded) < today() || S.early[S.kid] === today();
}

/* ---------- 저장 ---------- */
const failed = e => { console.error('save', e); say('저장하지 못했어요. 패드의 저장 공간을 확인해 주세요.'); };
const saveWork = (id = wid()) => Store.set('work/' + id, works[id]).catch(failed);
const setOf = () => { const { sheets, ...rest } = S; return rest; };
const saveSet = () => Store.set('set', setOf()).catch(failed);
// 문제지를 저장한다. 저장하지 못하면 화면의 문제지도 바꾸지 않는다.
const keepSheets = async list => { try { await Store.set('sheets', Object.fromEntries(Object.entries({ ...S.sheets, ...Object.fromEntries(list.map(sh => [sh.id, sh])) }).filter(([id]) => !bundled.has(+id) || list.some(sh => String(sh.id) === id)))); } catch (e) { throw Sync.wrong('save', { cause: e }); } };
const loadWorks = () => Promise.all(S.names.flatMap((_, kid) => sheets().map(async sh => { const id = wid(sh.id, kid); works[id] ||= { ...newWork(), ...await Store.get('work/' + id) }; })));
function say(text) { const el = $('#say'); el.textContent = text; el.classList.add('on'); clearTimeout(say.t); say.t = setTimeout(() => el.classList.remove('on'), 4000); }
Grader.onCost(usd => { const u = S.use[today().slice(0, 7)] ||= { usd: 0, n: 0 }; u.usd += usd; u.n++; saveSet(); });
let timer;
Ink.setup(key => view.unit === null ? null : key[0] === 'm' ? markOf(work(), key.slice(1)) : inkOf(work(), key),
  () => { const id = wid(); clearTimeout(timer); timer = setTimeout(saveWork, 300, id); },
  (key, v) => { if (!v) say(`${key.slice(1)}번에 O나 X를 번호 위에 크게 다시 그려 주세요.`); Ink.mount(); progress(); });
Marker.setup(() => view.unit === null ? null : work().tri ||= [], () => { clearTimeout(timer); timer = setTimeout(saveWork, 300, wid()); });

/* ---------- 처음 화면 ---------- */
const count = n => `<p class="count">오늘 연습장에 쓸 횟수 <b>${n}번</b></p>`;
const often = n => n ? `<b>${n}번</b> 써요.` : '<b>쓰지 않고</b> 바로 시험을 봐요.';
function home() {
  const now = next(), can = openNow(), past = done(), last = past[past.length - 1], state = now && { study: '시작하기', test: '이어서 시험 보기', mark: '이어서 채점하기' }[work(now.id).st];
  const why = last && `지난번(${nameOf(last.sh)})에 ${stepOf(last.w) > 0 ? '틀린 문장이 있었어요.' : stepOf(last.w) < 0 ? '모두 맞았어요!' : '부모님이 확인할 문장이 있어요. 확인하면 횟수가 바뀔 수 있어요.'}`;
  return `<div class="home"><h1>영듣쓰</h1>
    ${S.names.length > 1 ? `<div class="kids" role="group" aria-label="이름 고르기">${S.names.map((n, i) => `<button class="sub" data-kid="${i}" aria-pressed="${i === S.kid}">${esc(n)}</button>`).join('')}</div>` : ''}
    ${now ? `<section class="now">${can ? `<h2>${nameOf(now)} <span lang="en">${esc(now.title)}</span></h2>${count(times())}${why ? `<p class="why">${why}</p>` : ''}<button class="main" data-open="${now.id}">${state}</button>`
      : `<h2>오늘 할 것을 다 했어요!</h2><p class="why">${why}</p><p>다음은 <b>${nameOf(now)} <span lang="en">${esc(now.title)}</span></b>이고, 연습장에 ${often(times())} 내일 열려요.</p>`}</section>`
      : sheets().length ? '<p class="end">넣어 둔 것을 모두 끝냈어요!</p>' : '<p>부모님 메뉴에서 문제지 파일을 넣어 주세요.</p>'}
    ${past.length ? `<details class="rest"><summary>끝낸 것 다시 보기</summary>${[...past].reverse().map(({ sh, w }) => `<div class="line"><button class="sub" data-open="${sh.id}">${nameOf(sh)}</button><span lang="en">${esc(sh.title)}</span><span>${dayName(w.graded)}</span></div>`).join('')}</details>` : ''}
    ${Sync.line()}<details class="parent" ${view.parent ? 'open' : ''}><summary>부모님 메뉴</summary>${view.parent ? parent() : ''}</details></div>`;
}

const options = on => sheets().map(sh => `<option value="${sh.id}" ${sh === on ? 'selected' : ''}>${nameOf(sh)} ${esc(sh.title)}</option>`).join('');
function parent() {
  const list = sheets(), past = done(), look = S.sheets[view.look] || past[past.length - 1]?.sh || next() || list[0], u = S.use[today().slice(0, 7)], who = S.names.length > 1 ? ` (${esc(S.names[S.kid])})` : '';
  const key = `<h2>채점 연결 (API 키)</h2><p>${S.key ? '키가 저장되어 있습니다. 새 키를 넣으면 바뀝니다.' : '아직 키가 없습니다. 키가 없으면 글씨를 읽지 못하고, 채점하는 흉내만 냅니다.'} 키는 이 기기에만 저장됩니다.</p>
    <form id="keyform" class="line"><input id="key" type="password" autocomplete="off" placeholder="sk-ant-..." aria-label="API 키"><button class="sub">확인하고 저장</button></form><p id="keymsg" role="status"></p>`;
  return `${S.key ? '' : key}
    ${openNow() || !next() ? '' : '<h2>다음 쪽</h2><p>오늘 할 것을 끝내서 다음 쪽은 내일 열립니다.</p><button class="sub" data-act="early">오늘 바로 열기</button>'}
    ${list.length ? `<h2>쪽별 기록${who}</h2><label class="line">쪽 <select id="look">${options(look)}</select></label>${record(look)}
    <h2>연습장에 쓸 횟수${who}</h2><p>시험을 볼 때마다 저절로 바뀝니다. 틀린 문장이 있으면 1번 늘고, 모두 맞으면 1번 줄며, 가장 적은 횟수는 ${LEAST}번, 가장 많은 횟수는 ${MOST}번입니다.</p><form id="timesform" class="line"><input name="n" type="number" inputmode="numeric" min="${LEAST}" max="${MOST}" value="${times()}" aria-label="연습장에 쓸 횟수" required><button class="sub">저장</button></form>
    <h2>처음 할 쪽${who}</h2><form id="startform" class="line"><select name="start" aria-label="처음 할 쪽">${options(startOf())}</select><button class="sub">저장</button></form>` : ''}
    <h2>이번 달 채점 요금</h2><p><b>약 ${Math.round((u?.usd || 0) * WON).toLocaleString('ko-KR')}원, 채점 ${u?.n || 0}번</b></p><p>1달러를 ${WON.toLocaleString('ko-KR')}원으로 어림한 값입니다. 실제 청구 금액은 Claude Console에서 확인하세요.</p>
    <h2>기록 백업</h2><p>${S.backup ? `마지막 백업: ${dayName(S.backup)}.` : '아직 백업한 적이 없습니다.'} 글씨와 채점 기록만 담기고 API 키와 비밀번호, 문제지는 담기지 않습니다.</p>
    <div class="line"><button class="sub" data-act="backup">백업 파일 저장</button><button class="sub" data-act="restore">백업에서 되살리기</button></div>
    <h2>문제지</h2><p>${list.length ? `${list.length}쪽이 들어 있습니다.` : '받은 문제지 파일을 넣어 주세요.'} 새 파일을 넣어도 기록은 그대로입니다.</p><button class="sub" data-act="pick">문제지 파일 넣기</button>
    ${Sync.menu()}
    ${S.key ? key : ''}
    <h2>비밀번호</h2><button class="sub" data-act="pin">비밀번호 바꾸기</button>
    <p class="ver">앱 버전 ${VERSION.split('-').pop()}</p>`;
}
function record(sh) {
  const w = work(sh.id), all = lines(sh), end = w.st === 'end', slip = n => end && w.res[n].r !== '?' && w.mark[n]?.v !== w.res[n].r, bad = all.map((_, i) => i + 1).filter(slip);
  const row = (text, i) => { const n = i + 1, r = w.res[n], t = w.ink[n];
    return `<li><p><b>${n}.</b> 책: <b lang="en">${esc(text)}</b></p>${end ? `${t?.s.length ? Ink.svg(t, kindOf(text)) : ''}<p>AI가 읽은 글: <span lang="en">${esc(r.read || (t?.s.length ? '읽지 못함' : '안 씀'))}</span></p>
      <div class="line"><span>아이 ${w.mark[n]?.v || '-'}, 결과 <b class="${r.r === 'O' ? 'o' : 'x'}">${r.r}</b></span>${r.claim ? '<mark>아이가 다시 봐도 맞다고 했어요</mark>' : ''}${['O', 'X'].filter(k => k !== r.r).map(k => `<button class="link" data-flip="${sh.id}|${n}|${k}">${k}로 바꾸기</button>`).join('')}</div>` : ''}</li>`; };
  const show = all.map(row).filter((_, i) => view.answers || end && (w.res[i + 1].r !== 'O' || slip(i + 1)));
  const ok = Object.values(w.res).filter(r => r.r === 'O').length, wait = Object.values(w.res).filter(r => r.r === '?').length, at = end ? times(w.graded) : 0;
  return `<p>${end ? `<b>${ok} / ${all.length}</b> 문장 맞음 (${dayName(w.graded)}). 연습장 ${fit(w.times)}번 → 다음번 ${fit(at + stepOf(w))}번. ${wait ? `<b>확인이 필요한 문장 ${wait}개.</b> ` : ''}${bad.length ? `아이의 채점과 다른 번호: ${bad.join(', ')}번.` : ''}` : { study: '아직 시험을 보지 않았습니다.', test: '시험 보는 중입니다.', mark: '아이가 스스로 채점하는 중입니다.' }[w.st]}</p>
    <div class="line"><button class="sub" data-act="answers">${view.answers ? '틀린 것만 보기' : '모든 문장 보기'}</button>${begun(w) ? `<button class="link" data-wipe="${sh.id}">이 쪽 기록 지우고 다시 하기</button>` : ''}</div>
    <ol class="rec">${show.join('')}</ol>`;
}

/* ---------- 쓰기와 시험 ---------- */
const GUIDE = { test: '잘 듣고 오늘 쓴 문장을 처음부터 끝까지 모두 쓰세요. 대문자와 소문자도 구별해요. 다 쓰면 "시험 끝"을 눌러요.', mark: '내가 쓴 글과 지문을 견주어 보고, 문장마다 번호 위에 O나 X를 그려요. 한 글자라도 다르면 X예요. 잘못 그렸으면 그 위에 다시 그리면 돼요.' };
const BUTTON = { test: '시험 끝', mark: '채점 확인하기' };
function paper() {
  const sh = sheet(), w = work(), st = w.st;
  return `<div class="paper st-${st}${view.busy ? ' busy' : ''}">
    <div class="bar"><div class="top"><b class="me">${esc(S.names[S.kid])}</b><button class="back" data-act="home">처음으로</button><div class="right"><div class="dock">${st === 'test' ? Ink.bar() : st === 'study' && sh.pic ? Marker.bar() : ''}</div>${BUTTON[st] ? `<button class="main" data-act="${st}" ${view.busy ? 'disabled' : ''}>${view.busy ? '확인하고 있어요…' : BUTTON[st]}</button>` : ''}</div></div>${Player.bar()}</div>
    ${view.error ? `<p class="msg" role="alert"><strong>${esc(view.error)}</strong></p>` : GUIDE[st] ? `<p class="msg">${GUIDE[st]} <b id="left"></b></p>` : st === 'end' ? result(sh, w) : ''}
    ${st === 'study' ? study(sh) : `<div class="sheet"><h1>${nameOf(sh)} <span lang="en">${esc(sh.title)}</span></h1>${st === 'test' ? '' : '<div class="heads"><b>내가 쓴 글</b><b>지문</b></div>'}${rows(sh, w)}</div>`}</div>`;
}
const study = (sh, n = times()) => `<section class="study"><h1>${nameOf(sh)} <span lang="en">${esc(sh.title)}</span></h1>${count(n)}
  <p class="how">위의 "듣기"를 눌러 들어요. ${n ? `아래 글 전체를 보고 연습장에 <b>${n}번</b> 써요.` : '오늘은 연습장에 쓰지 않아도 돼요.'} 시험을 시작하면 글이 사라져요.${sh.pic ? '<br>외울 단어는 "세모"를 누르고 단어를 톡 누르거나 그어서 표시해요.' : ''}</p>
  ${sh.pic ? `<div class="page"><img data-pic="${sh.id}" width="${sh.pic[0]}" height="${sh.pic[1]}" alt="책의 지문: ${esc(sh.title)}"><svg class="marks" viewBox="0 0 1000 ${sh.pic[1] * 1000 / sh.pic[0]}" aria-hidden="true"></svg></div>` : ''}<details class="book" ${sh.pic ? '' : 'open'}><summary>글자로 보기</summary>${text(sh)}</details><button class="main" data-act="study">${n ? '다 썼어요, 시험 보기' : '시험 보기'}</button></section>`;
// 책의 짜임(소제목, 말하는 사람)대로 문장을 늘어놓는다. line: 문장 하나를 그리는 함수
const layout = (sh, line) => sh.rows.map(r => r.h ? `<h3 class="${r.gap ? 'gap' : ''}" lang="en">${esc(r.h)}</h3>` : `<div class="talk${r.gap ? ' gap' : ''}">${r.who ? `<b class="who" lang="en">${esc(r.who)}</b>` : ''}${r.s.map(line).join('')}</div>`).join('');
// 책 쪽 그림을 꺼내 보여 준다. 그림을 꺼내지 못하면 글자로 보여 준다.
async function showPic() {
  const el = $('.page img'); if (!el) return;
  const id = +el.dataset.pic, src = pics[id] || await Store.get('pic/' + id).catch(() => null);
  const plain = () => { if (el.isConnected) { $('.page').remove(); $('.tools').remove(); $('.book').open = true; } };
  if (!src) return plain();
  el.onerror = plain; el.src = src;
}
// 그림이 흐리거나 없을 때 보고 연습장에 옮겨 쓸 책의 글. 번호는 시험 화면의 문장 번호와 같다.
const text = (sh, n = 0) => layout(sh, s => `<p class="copy"><span>${++n}</span><span lang="en">${esc(s)}</span></p>`);
function rows(sh, w) {
  let n = 0;
  const line = text => {
    const no = ++n, r = w.res[no], v = w.mark[no]?.v, end = w.st === 'end', big = end && (r.r === '?' || r.r !== v);   // 아이의 표시와 다르면 결과를 큰 글자로 바꾸어 보여 준다
    const tell = !end ? '' : r.claim || r.r === '?' ? '<p class="tell">부모님이 확인할 거예요.</p>' : r.r === 'X' ? `<p class="tell">${v === 'X' ? '' : '다시 보세요. '}지문과 한 글자씩 견주어 봐요.${w.ink[no]?.s.length ? ` <button class="link" data-claim="${no}">다시 봐도 맞아요</button>` : ''}</p>` : v === 'X' ? '<p class="tell good">맞았어요!</p>' : '';
    return `<div class="row${end && r.r === 'X' ? ' bad' : ''}" id="q${no}"><div class="no"><span>${no}</span>${w.st === 'test' ? '' : big ? `<i class="${r.r === 'O' ? 'o' : 'x'}">${r.r}</i>` : Ink.html('m' + no, 'mark', `${no}번 채점 칸${v ? ', ' + v : ''}`, w.st !== 'mark')}</div><div class="q">${Ink.html(String(no), kindOf(text), `${no}번 문장 쓰는 칸`, w.st !== 'test')}${w.st === 'test' ? '' : `<p class="answer" lang="en">${esc(text)}</p>`}${tell}</div></div>`;
  };
  return layout(sh, line);
}
function result(sh, w) {
  const all = lines(sh).length, ok = Object.values(w.res).filter(r => r.r === 'O').length, step = stepOf(w), latest = done().pop().w === w,
    wrong = dayKey(w.graded) === today() ? Object.keys(w.res).filter(n => w.res[n].r === 'X') : [];
  return `<div class="note" role="status"><p>${all}문장 가운데 ${ok}문장을 맞혔어요.</p><h2>${step > 0 ? '틀린 문장이 있어요.' : step < 0 ? '모두 맞았어요!' : '부모님이 확인할 문장이 있어요.'}</h2>${wrong.length ? `<p class="again">오늘 틀린 문장은 <b>${AGAIN}번</b> 씁니다. (${wrong.join(', ')}번 문장)</p>` : ''}${latest ? `<p>다음번에는 연습장에 ${often(times())}${step ? '' : ' 부모님이 확인하면 바뀔 수 있어요.'}</p>` : ''}<button class="main" data-act="home">끝내기</button></div>`;
}
function progress() {
  const el = $('#left'), w = work(); if (!el || w.st !== 'mark') return;
  const left = lines(sheet()).filter((_, i) => !w.mark[i + 1]?.v).length; el.textContent = left ? `남은 문장 ${left}개` : '모두 채점했어요.';
}
function render() {
  const at = scrollY, on = view.page === 'paper' ? sheet() : null;
  Player.load(on?.src || '', on ? nameOf(on) : '');
  $('#app').innerHTML = on ? paper() : home();
  Ink.mount(); Player.show(); if (on) { progress(); Marker.show(); showPic(); } scrollTo(0, at); follow();
}
// 화면을 키우면 위쪽 줄이 보이는 곳 밖으로 밀려난다. 그때는 쓰기 도구가 보이는 화면의 오른쪽 위로 따라온다.
function follow() {
  const el = $('.tools'), dock = $('.dock'), v = window.visualViewport; if (!el || !v) return;
  const float = el.classList.contains('float'), r = (float ? dock : el).getBoundingClientRect(), x = v.offsetLeft, y = v.offsetTop, k = 1 / v.scale;
  const seen = r.left >= x - 1 && r.right <= x + v.width + 1 && r.top >= y - 1 && r.bottom <= y + v.height + 1;
  if (!seen && !float) dock.style.cssText = `width:${r.width}px;height:${r.height}px`;   // 떠 있는 동안 원래 자리를 비워 둔다
  if (seen) dock.style.cssText = '';
  el.classList.toggle('float', !seen);
  el.style.cssText = seen ? '' : `left:${x + v.width - (el.offsetWidth + 8) * k}px;top:${y + 8 * k}px;transform:scale(${k})`;
}
let frame = 0;
const later = () => { frame ||= requestAnimationFrame(() => { frame = 0; follow(); }); };
addEventListener('scroll', later, { passive: true }); addEventListener('resize', later);
for (const kind of ['scroll', 'resize']) window.visualViewport?.addEventListener(kind, later);

/* ---------- 진행 ---------- */
function ask(html, yes = '확인', no = '취소', more = '') {
  const d = $('#dlg');
  d.innerHTML = `<form method="dialog">${html}<button class="main" value="ok">${yes}</button>${more}<button class="link" value="" formnovalidate>${no}</button></form>`;
  d.returnValue = ''; d.showModal();
  return new Promise(ok => d.addEventListener('close', () => ok({ how: d.returnValue, text: d.querySelector('input')?.value.trim() || '' }), { once: true }));
}
async function startTest() {
  const n = times();
  if ((await ask(`<h2>${n ? `연습장에 ${n}번 다 썼나요?` : '시험을 시작할까요?'}</h2><p>${n ? '연습장을 덮고 시작해요. ' : ''}시험을 시작하면 글이 사라지고, 끝날 때까지 다시 볼 수 없어요.</p>`, '시험 시작', '아직이에요')).how !== 'ok') return;
  work().st = 'test'; Player.stop(); Player.el.currentTime = 0; await saveWork(); render(); scrollTo(0, 0);
}
async function endTest() {
  Ink.finish();
  const w = work(), all = lines(sheet()).map((_, i) => i + 1), empty = all.filter(n => !w.ink[n]?.s.length);
  if (empty.length === all.length) return say('먼저 문장을 써 주세요.');
  if ((await ask(`<h2>시험을 끝낼까요?</h2>${empty.length ? `<p>아직 쓰지 않은 문장: <b>${empty.join(', ')}번</b>. 쓰지 않은 문장은 틀린 것이 돼요.</p>` : ''}<p>끝내면 지문이 나오고, 쓴 것은 고칠 수 없어요.</p>`, '시험 끝', '더 쓰기')).how !== 'ok') return;
  for (const n of empty) w.mark[n] = { s: [[28, 28, 92, 92], [92, 28, 28, 92]], v: 'X' };
  w.st = 'mark'; Player.stop(); Ink.forget(); await saveWork(); render(); scrollTo(0, 0);
}
const ERRORS = { offline: '인터넷이 연결되지 않았어요. 표시한 것은 그대로 있으니 나중에 다시 눌러 주세요.', timeout: '시간이 너무 오래 걸려요. 잠시 뒤에 다시 눌러 주세요.', busy: '지금은 채점이 밀려 있어요. 잠시 뒤에 다시 눌러 주세요.', credit: '채점 요금이 모자라요. 부모님께 알려 주세요.', key: 'API 키를 확인해야 해요. 부모님께 알려 주세요.' };
async function check() {
  Ink.finish();
  if (view.busy) return;
  const id = wid(), w = work(), all = lines(sheet()).map((a, i) => ({ id: String(i + 1), a })), left = all.filter(c => !w.mark[c.id]?.v);
  if (left.length) { say(`아직 채점하지 않은 문장이 있어요: ${left.map(c => c.id).join(', ')}번`); return $('#q' + left[0].id).scrollIntoView({ block: 'center' }); }
  const list = all.filter(c => w.ink[c.id]?.s.length);
  let how = null;
  if (!S.key) {
    how = (await ask('<h2>채점 흉내 내기</h2><p>API 키가 없어서 글씨를 읽을 수 없습니다. 화면의 흐름을 볼 수 있게 결과를 골라 주세요.</p>', '맞음과 틀림을 섞어서', '그만두기', '<button class="sub" value="all">모두 맞음</button>')).how;
    if (!how) return;
  }
  view.busy = true; view.error = ''; Ink.lock(true); render();
  try {
    const got = how ? Object.fromEntries(list.map(c => [c.id, { r: how === 'all' ? 'O' : c.id === '5' ? '?' : c.id % 3 ? 'O' : 'X', read: '(흉내)' }]))
      : await Grader.read(S.key, list.map(c => ({ ...c, image: Ink.image(w.ink[c.id], kindOf(c.a)) })));
    w.times = times();
    for (const c of all) w.res[c.id] = got[c.id] || { r: 'X', read: '' };   // 쓰지 않은 문장은 틀린 것
    w.st = 'end'; w.graded = Date.now(); clearTimeout(timer); await saveWork(id);
  } catch (e) { console.error(e.code || e, e.detail || ''); view.error = ERRORS[e.code] || '확인하지 못했어요. 다시 한 번 눌러 주세요.'; }
  finally { view.busy = false; Ink.lock(false); render(); scrollTo(0, 0); }
}
function goHome() { Ink.finish(); Ink.forget(); Player.stop(); view.page = 'home'; view.error = ''; render(); scrollTo(0, 0); }

/* ---------- 부모님 ---------- */
const pinBox = type => `<input type="${type}" inputmode="numeric" maxlength="4" pattern="[0-9]{4}" required autocomplete="off" aria-label="비밀번호 숫자 네 자리">`;
async function newPin() {
  const a = await ask(`<h2>부모님 비밀번호 정하기</h2><p>아이가 정답을 보거나 결과를 바꾸지 못하게 합니다. 숫자 네 자리를 넣어 주세요.</p>${pinBox('text')}`);
  if (a.how !== 'ok') return false;
  S.pin = a.text; await saveSet(); return true;
}
async function enterParent() {
  if (!S.pin) return newPin();
  const a = await ask(`<h2>부모님 비밀번호</h2>${pinBox('password')}`, '확인', '취소', S.key ? '<button class="link" value="forgot" formnovalidate>비밀번호를 잊었어요</button>' : '');
  if (a.how === 'forgot') {
    const b = await ask('<h2>비밀번호 다시 정하기</h2><p>이 앱에 넣어 둔 API 키를 넣으면 비밀번호를 다시 정할 수 있습니다.</p><input type="password" required autocomplete="off" aria-label="API 키">');
    if (b.how !== 'ok') return false;
    if (b.text === S.key) return newPin();
    say('저장된 API 키와 달라요.'); return false;
  }
  if (a.how !== 'ok') return false;
  if (a.text !== S.pin) say('비밀번호가 달라요.');
  return a.text === S.pin;
}
// 부모님 메뉴를 열어 둔 채 5분 넘게 자리를 비우면 닫는다.
let away = 0;
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { away = Date.now(); if (view.page === 'paper') Ink.finish(); }
  else if (view.page === 'home') { if (Date.now() - away > 3e5) view.parent = view.answers = false; if (!view.parent) render(); }   // 날짜가 바뀌었을 수 있다
});

async function saveBackup() {
  const data = { kind: 'english-dictation-backup', version: 1, at: Date.now(), start: S.start, base: S.base, use: S.use, works: Object.fromEntries(Object.entries(works).filter(([, w]) => begun(w))) };
  const file = new File([JSON.stringify(data)], `영듣쓰기록_${today()}.json`, { type: 'application/json' });
  let sent = false;
  if (navigator.canShare?.({ files: [file] })) { try { await navigator.share({ files: [file] }); sent = true; } catch (e) { if (e.name === 'AbortError') return; } }
  if (!sent) { const a = document.createElement('a'), url = URL.createObjectURL(file); a.href = url; a.download = file.name; document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 60000); }
  S.backup = Date.now(); await saveSet(); render();
}
function validBackup(b) {
  const map = v => !!v && typeof v === 'object' && !Array.isArray(v), num = Number.isFinite, ink = t => map(t) && Array.isArray(t.s) && t.s.every(p => Array.isArray(p) && p.length > 1 && p.length % 2 === 0 && p.every(num));
  return b?.kind === 'english-dictation-backup' && b.version === 1 && num(b.at) && map(b.start) && Object.values(b.start).every(Number.isInteger) && map(b.base) && Object.values(b.base).every(x => map(x) && Number.isInteger(x.n) && num(x.at)) && map(b.use) && Object.values(b.use).every(u => map(u) && num(u.usd) && num(u.n)) && map(b.works)
    && Object.entries(b.works).every(([id, w]) => /^\d+\/\d+$/.test(id) && map(w) && ['study', 'test', 'mark', 'end'].includes(w.st) && (w.tri === undefined || Array.isArray(w.tri) && w.tri.every(t => Array.isArray(t) && t.length === 4 && t.every(num))) && map(w.ink) && Object.values(w.ink).every(ink) && map(w.mark) && Object.values(w.mark).every(m => ink(m) && [null, 'O', 'X'].includes(m.v))
      && map(w.res) && Object.values(w.res).every(r => map(r) && ['O', 'X', '?'].includes(r.r) && typeof r.read === 'string') && (w.st !== 'end' || num(w.graded) && num(w.times) && (!S.sheets[id.split('/')[1]] || lines(S.sheets[id.split('/')[1]]).every((_, i) => w.res[i + 1]))));
}
async function restoreBackup(file) {
  let b, ok = false;
  try { b = JSON.parse(await file.text()); ok = validBackup(b); } catch (e) { /* 아래에서 안내 */ }
  if (!ok) return say('백업 파일이 아니거나 내용이 깨져 있습니다. 기록은 그대로입니다.');
  if ((await ask(`<h2>${dayName(b.at)} 백업으로 되살리기</h2><p>지금 이 기기에 있는 기록이 백업한 때의 것으로 모두 바뀝니다. 그 뒤에 한 것은 사라집니다.</p>`)).how !== 'ok') return;
  clearTimeout(timer); Object.assign(S, { start: b.start, base: b.base, use: b.use, backup: b.at });
  try { await Store.swap((await Store.keys()).filter(k => String(k).startsWith('work/')), [...Object.entries(b.works).map(([id, w]) => ['work/' + id, w]), ['set', setOf()]]); } catch (e) { return failed(e); }
  location.reload();
}

/* ---------- 누르기 ---------- */
const ACTS = { study: startTest, test: endTest, mark: check, home: goHome, backup: saveBackup, pick: () => $('#file').click(), restore: () => $('#restore').click(),
  early: async () => { S.early[S.kid] = today(); await saveSet(); render(); say('다음 쪽을 열었습니다.'); },
  pin: async () => { if (await newPin()) say('비밀번호를 바꿨습니다.'); }, answers: () => { view.answers = !view.answers; render(); } };
document.addEventListener('click', async e => {
  const sum = e.target.closest('.parent>summary');
  if (sum) { e.preventDefault(); if (!view.parent && !await enterParent()) return; view.parent = !view.parent; view.answers = false; return render(); }
  const b = e.target.closest('#app button');
  if (!b || view.busy) return;
  const d = b.dataset;
  if (d.act) return ACTS[d.act]();
  if (d.open) { Object.assign(view, { page: 'paper', unit: +d.open, parent: false, answers: false, error: '' }); Ink.forget(); Marker.off(); render(); return scrollTo(0, 0); }
  if (d.kid) { S.kid = +d.kid; view.parent = false; view.look = null; await saveSet(); return render(); }
  if (d.claim) { work().res[d.claim].claim = true; await saveWork(); return render(); }
  if (d.flip) { const [id, n, r] = d.flip.split('|'); Object.assign(work(id).res[n], { r, claim: false }); await saveWork(wid(id)); return render(); }
  if (d.wipe && confirm(`${nameOf(S.sheets[d.wipe])}의 글씨와 채점 기록을 모두 지울까요? 되돌릴 수 없습니다.`)) { works[wid(d.wipe)] = newWork(); await saveWork(wid(d.wipe)); render(); }
});
document.addEventListener('submit', async e => {
  const f = e.target;
  if (f.id === 'startform') { e.preventDefault(); S.start[S.kid] = +f.elements.start.value; await saveSet(); render(); return say('저장했습니다.'); }
  if (f.id === 'timesform') { e.preventDefault(); S.base[S.kid] = { n: fit(Math.round(+f.elements.n.value)), at: Date.now() }; await saveSet(); render(); return say('저장했습니다.'); }
  if (f.id !== 'keyform') return;
  e.preventDefault();
  const key = $('#key').value.trim(), msg = $('#keymsg');
  if (!key) return;
  msg.textContent = '확인하고 있습니다.';
  try { await Grader.checkKey(key); S.key = key; await saveSet(); render(); $('#keymsg').textContent = '연결되었습니다. 저장했습니다.'; }
  catch (err) { msg.textContent = err.code === 'offline' ? '인터넷 연결을 확인해 주세요.' : `이 키로 연결할 수 없습니다. (${err.detail || err.code})`; }
});
document.addEventListener('change', e => { if (e.target.id === 'look') { view.look = +e.target.value; view.answers = false; render(); } });
$('#restore').addEventListener('change', async e => { const f = e.target.files[0]; if (f) await restoreBackup(f); e.target.value = ''; });
const validSheet = sh => sh?.kind === 'english-dictation-sheet' && Number.isInteger(sh.id) && typeof sh.title === 'string' && /^https:\/\//.test(sh.src) && Array.isArray(sh.rows) && sh.rows.every(r => typeof r.h === 'string' || Array.isArray(r.s) && r.s.length > 0 && r.s.every(t => typeof t === 'string' && t)) && lines(sh).length > 0
  && (sh.img === undefined || /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(sh.img) && Array.isArray(sh.pic) && sh.pic.length === 2 && sh.pic.every(n => Number.isInteger(n) && n > 0));
function take(set) { for (const { img, ...sh } of set.sheets) S.sheets[sh.id] = sh; if (Array.isArray(set.names) && set.names.length) { S.names = set.names.map(String); S.kid = Math.min(S.kid, S.names.length - 1); S.plans = Array.isArray(set.plans) ? set.plans : []; } }
async function putFile(f) {
  const data = JSON.parse(await f.text());
  if (data.kind !== 'english-dictation-set' || !Array.isArray(data.sheets) || !data.sheets.length || !data.sheets.every(validSheet)) throw new Error('kind');
  const put = data.sheets.filter(sh => sh.img).map(sh => ['pic/' + sh.id, sh.img]);   // 그림을 모두 저장한 다음에 문제지를 바꾼다
  if (put.length) try { await Store.swap([], put); } catch (e) { throw Sync.wrong('save', { cause: e }); }
  await keepSheets(data.sheets.map(({ img, ...sh }) => sh));
  take(data); data.sheets.forEach(sh => bundled.delete(sh.id));
  await loadWorks(); await saveSet(); render();
  navigator.storage?.persist?.().catch(() => {});
  return data;
}
$('#file').addEventListener('change', async e => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  try { const data = await putFile(f); say(`${data.sheets.length}쪽을 넣었습니다.`); }
  catch (err) { if (err.code === 'save') failed(err); else { console.error(err); say('영듣쓰 문제지 파일이 아닙니다.'); } }
});

(async () => {
  try {
    Object.assign(S, await Store.get('set')); S.sheets = await Store.get('sheets') || {};
    if (window.DICTATION) { take(window.DICTATION); window.DICTATION.sheets.forEach(sh => { bundled.add(sh.id); if (sh.img) pics[sh.id] = sh.img; }); }
    Player.setup(S.sound, saveSet);
    await loadWorks();
    if (!window.DICTATION) Sync.start({ name: 'english-dictation', files: ['영듣쓰_문제지.json'], calm: () => view.page === 'home' && !view.busy, say, put: putFile });
    render();
    if (location.protocol !== 'file:' && isSecureContext) navigator.serviceWorker?.register('sw.js').catch(() => {});
  } catch (e) { console.error(e); $('#app').textContent = '저장된 기록을 열지 못했어요. 브라우저를 닫았다가 다시 열어 주세요.'; }
})();
