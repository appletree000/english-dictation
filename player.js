// 위쪽 듣기 조작바. 소리는 출판사 음원 주소에서 바로 재생한다. 화면을 다시 그려도 소리는 끊기지 않는다.
const Player = (() => {
  const el = new Audio(), SLOW = .5, FAST = 1.5;
  let src = '', name = '', error = '', set = { rate: 1, vol: 1 }, changed = () => {}, drag = false;
  el.preload = 'metadata'; el.preservesPitch = el.webkitPreservesPitch = true;
  // 아이패드는 웹앱이 소리 크기를 바꾸지 못하게 막는다. 그때는 막대 대신 안내를 보여 준다.
  const canVolume = (() => { const a = new Audio(); a.volume = .5; return a.volume === .5; })();
  const $ = s => document.querySelector('.player ' + s);
  const clock = t => Number.isFinite(t) ? `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}` : '-:--';

  const bar = () => !src ? '' : `<div class="player" role="group" aria-label="듣기 조작">
    <span class="track"><b>${name}</b></span>
    <div class="keys"><button data-skip="-10">−10초</button><button data-skip="-5">−5초</button><button class="play" data-play>▶ 듣기</button><button data-skip="5">+5초</button><button data-skip="10">+10초</button></div>
    <label class="seek"><span id="now">0:00</span><input id="seek" type="range" min="0" max="0" step="0.1" value="0" aria-label="듣는 위치"><span id="long">-:--</span></label>
    <div class="set"><span class="rate">속도 <button data-rate="-0.1" aria-label="느리게">−</button><b id="rate"></b><button data-rate="0.1" aria-label="빠르게">+</button></span>
    ${canVolume ? '<label class="vol">소리 <input id="vol" type="range" min="0" max="1" step="0.05" aria-label="소리 크기"></label>' : '<span class="vol">소리 크기는 패드 옆 버튼으로</span>'}</div>
    <p id="audioerr" role="alert"></p></div>`;

  function show() {
    if (!$('.play')) return;
    $('.play').textContent = el.paused ? '▶ 듣기' : '❚❚ 멈춤';
    const long = Number.isFinite(el.duration) ? el.duration : 0;
    $('#seek').max = long; if (!drag) $('#seek').value = el.currentTime;
    $('#now').textContent = clock(drag ? +$('#seek').value : el.currentTime); $('#long').textContent = clock(el.duration);
    $('#rate').textContent = set.rate.toFixed(1) + '배'; if ($('#vol')) $('#vol').value = set.vol;
    document.querySelector('#audioerr').textContent = error;
  }
  function apply() { el.defaultPlaybackRate = el.playbackRate = set.rate; el.volume = set.vol; }
  function load(url, track) {
    if (url === src) return;
    el.pause(); src = url || ''; name = track || ''; error = '';
    if (src) { el.src = src; apply(); } else el.removeAttribute('src');
  }
  const jump = t => { const to = Math.max(0, Math.min(Number.isFinite(el.duration) ? el.duration : 0, t)); el.currentTime = to; show(); };
  async function toggle() {
    if (!el.paused) return el.pause();
    if (el.error) { const t = el.currentTime; el.load(); el.currentTime = t; }
    error = ''; apply();
    try { await el.play(); } catch (e) { if (e.name !== 'AbortError') error = '소리를 불러오지 못했어요. 인터넷을 확인하고 다시 눌러 주세요.'; }
    show();
  }
  for (const n of ['timeupdate', 'play', 'pause', 'ended', 'loadedmetadata', 'durationchange', 'seeked']) el.addEventListener(n, show);
  el.addEventListener('error', () => { if (src) { error = '소리를 불러오지 못했어요. 인터넷을 확인하고 다시 눌러 주세요.'; show(); } });
  document.addEventListener('click', e => {
    const b = e.target.closest('.player button'); if (!b) return;
    if ('play' in b.dataset) toggle();
    else if (b.dataset.skip) jump(el.currentTime + +b.dataset.skip);
    else if (b.dataset.rate) { set.rate = Math.round(Math.max(SLOW, Math.min(FAST, set.rate + +b.dataset.rate)) * 10) / 10; apply(); show(); changed(); }
  });
  document.addEventListener('input', e => {
    if (e.target.id === 'seek') { drag = true; show(); }
    if (e.target.id === 'vol') { set.vol = +e.target.value; apply(); }
  });
  document.addEventListener('change', e => { if (e.target.id === 'seek') { drag = false; jump(+e.target.value); } if (e.target.id === 'vol') changed(); });

  return { bar, show, load, stop: () => el.pause(), el, setup: (s, f) => { set = s; changed = f; } };
})();
