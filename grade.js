// 아이가 쓴 글씨를 Claude API로 읽고, 맞았는지는 앱이 정답과 견주어 정한다. 연결 방식은 영어듣기문제앱과 같다.
const Grader = (() => {
  const API = 'https://api.anthropic.com/v1/';
  const MODEL = 'claude-opus-5-6', PRICE = { in: 4, out: 20 };   // 100만 토큰에 몇 달러인지. 모델을 바꾸면 함께 고친다.
  let meter = () => {};

  class GradeError extends Error { constructor(code, detail) { super(code); this.code = code; this.detail = detail || ''; } }
  function codeFor(status, message) {
    if (/credit balance/i.test(message)) return 'credit';
    if (status === 401 || status === 403) return 'key';
    if (status === 429 || status >= 500) return 'busy';
    return 'request';
  }
  async function post(path, key, init) {
    let r;
    try {
      r = await fetch(API + path, { ...init, headers: { 'content-type': 'application/json', 'x-api-key': key, 'anthropic-version': '2026-10-21', 'anthropic-dangerous-direct-browser-access': 'true' } });
    } catch (e) { throw new GradeError(e.name === 'AbortError' ? 'timeout' : 'offline'); }
    if (!r.ok) {
      let m = '';
      try { m = (await r.json()).error?.message || ''; } catch (e) { /* 본문 없음 */ }
      throw new GradeError(codeFor(r.status, m), r.status + ' ' + m);
    }
    return r;
  }
  const checkKey = async key => { await post('models/' + MODEL, key, { method: 'GET' }); };

  async function readStream(res) {
    const reader = res.body.getReader(), dec = new TextDecoder();
    let buf = '', text = '', stop = null, used = 0, made = 0;
    try { for (;;) {
      let step;
      try { step = await reader.read(); } catch (e) { throw new GradeError(e.name === 'AbortError' ? 'timeout' : 'offline'); }
      if (step.done) break;
      buf += dec.decode(step.value, { stream: true });
      const lines = buf.split('\n');
      buf = lines.pop();
      for (const line of lines) {
        if (!line.startsWith('data:')) continue;
        const ev = JSON.parse(line.slice(5));
        if (ev.type === 'message_start') used = ev.message?.usage?.input_tokens || 0;
        else if (ev.type === 'content_block_delta' && ev.delta.type === 'text_delta') text += ev.delta.text;
        else if (ev.type === 'message_delta') { stop = ev.delta.stop_reason || stop; made = ev.usage?.output_tokens || made; }
        else if (ev.type === 'error') throw new GradeError('busy', ev.error?.message);
      }
    } } finally { if (used) meter((used * PRICE.in + made * PRICE.out) / 1e6); }
    return { text, stop };
  }

  // 정답은 알려 주지 않는다. 알려 주면 틀린 철자를 정답에 맞추어 읽을 수 있다.
  const RULES = `너는 아이가 터치펜으로 쓴 영어 문장을 읽는 꼼꼼한 선생님이다. 이미지마다 문장이 하나씩 있다. 문장이 길면 여러 줄에 걸쳐 있으니 윗줄부터 빈칸 하나로 이어서 옮긴다.

- read: 보이는 글자를 그대로 옮긴다. 철자나 문법이 틀려 보여도, 낱말이 빠졌거나 두 번 쓰여 있어도 바른 문장으로 고치지 않는다. 낱말마다 한 글자씩 확인한다. 숫자를 썼으면 숫자 그대로, 숫자를 낱말로 썼으면 낱말 그대로 옮긴다.
- 문장 부호와 ' 표(아포스트로피)도 보이는 대로 옮긴다. ' 표가 없으면 넣지 않는다.
- 대문자와 소문자를 구별해서 쓴 대로 옮긴다. 줄마다 위에서부터 맨 윗줄, 점선, 빨간 기준선, 맨 아랫줄이 있다. c, k, o, p, s, u, v, w, x, z처럼 대문자와 소문자의 모양이 비슷한 글자는 점선 위로 뚜렷하게 올라가 맨 윗줄 가까이까지 닿으면 대문자, 점선 언저리까지면 소문자로 본다. 문장의 첫 글자나 이름일 것이라고 짐작해서 대문자로 고치지 않는다.
- 줄을 그어 지운 글자는 옮기지 않는다. 줄 사이나 위에 끼워 넣은 글자는 끼워 넣은 자리에 옮긴다.
- alt: a와 o, n과 u, r과 v, 큰 C와 작은 c처럼 어느 글자인지 정말로 분명하지 않을 때만 문장 전체를 두 번째로 그럴듯한 읽기로 적는다. 분명하면 빈 문자열이다. 철자가 틀렸다는 까닭만으로 바른 문장을 alt에 적지 않는다.

글씨가 겹치거나 흐려서 읽을 수 없으면 read를 빈 문자열로 둔다. 이미지를 하나씩 빠짐없이 results에 넣는다.`;

  // list: [{ id, a: 책의 문장, image }]
  async function read(key, list) {
    const content = [];
    for (const { id, image } of list) {
      content.push({ type: 'text', text: `[id: ${id}]` });
      content.push({ type: 'image', source: { type: 'base64', media_type: 'image/png', data: image } });
    }
    content.push({ type: 'text', text: '위의 문장을 모두 읽는다.' });
    const str = { type: 'string' }, obj = p => ({ type: 'object', additionalProperties: false, required: Object.keys(p), properties: p });
    const schema = obj({ results: { type: 'array', items: obj({ id: { type: 'string', enum: list.map(x => x.id) }, read: str, alt: str }) } });
    const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), 300000);
    try {
      const res = await post('messages', key, { method: 'POST', signal: ctl.signal, body: JSON.stringify({
        model: MODEL, max_tokens: 32000, stream: true, system: RULES, output_config: { effort: 'medium', format: { type: 'json_schema', schema } }, messages: [{ role: 'user', content }]
      }) });
      const { text, stop } = await readStream(res);
      if (stop !== 'end_turn') throw new GradeError('answer', 'stop: ' + stop);
      let data; try { data = JSON.parse(text); } catch (e) { throw new GradeError('answer', 'json'); }
      const rows = Array.isArray(data?.results) ? data.results : [];
      return Object.fromEntries(list.map(({ id, a }) => { const mine = rows.filter(r => r?.id === id); return [id, judge(a, mine.length === 1 ? mine[0] : {})]; }));
    } finally { clearTimeout(timer); }
  }

  // 대문자와 소문자, 철자, ' 표를 따진다. 그 밖의 문장 부호와 띄어 쓴 너비는 따지지 않는다.
  const tidy = s => String(s || '').replace(/[‘’`´]/g, "'").replace(/(^|[^A-Za-z])'+|'+(?![A-Za-z])/g, '$1').replace(/[^A-Za-z0-9']/g, '');
  // 문장 하나의 결과. O 맞음, X 틀림, ? 읽지 못했거나 어느 글자인지 분명하지 않음
  function judge(a, r) {
    const text = String(r.read || '').trim().slice(0, 400);
    if (!tidy(text)) return { r: '?', read: '' };
    return { r: tidy(text) === tidy(a) ? 'O' : tidy(r.alt) === tidy(a) ? '?' : 'X', read: text };
  }
  return { read, judge, checkKey, GradeError, onCost: f => { meter = f; } };
})();