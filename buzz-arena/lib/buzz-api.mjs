const ROOM_LIFETIME = 24 * 60 * 60 * 1000;
const HOST_ACTIONS = new Set(['select', 'open', 'buzz', 'wrong', 'award', 'reveal', 'finish', 'rename', 'groupCount', 'reset', 'release']);

class ApiError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

function json(value, status = 200) {
  return new Response(JSON.stringify(value), { status, headers: {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'same-origin',
  } });
}

function secret() {
  return Array.from(crypto.getRandomValues(new Uint8Array(32)), n => n.toString(16).padStart(2, '0')).join('');
}

async function hash(value) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(bytes), n => n.toString(16).padStart(2, '0')).join('');
}

async function body(request) {
  if (!request.headers.get('content-type')?.includes('application/json')) throw new ApiError('Please send a JSON request.', 415);
  if (Number(request.headers.get('content-length')) > 8192) throw new ApiError('Request is too large.', 413);
  const raw = await request.text();
  if (raw.length > 8192) throw new ApiError('Request is too large.', 413);
  try {
    const value = JSON.parse(raw);
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error();
    return value;
  } catch { throw new ApiError('This request could not be read.'); }
}

export function createBuzzApi(database, { questions, initialState, transition, now = Date.now }) {
  const db = database.withSession ? database.withSession('first-primary') : database;

  async function room(code) {
    const row = await db.prepare('SELECT * FROM buzz_rooms WHERE code = ? AND expires_at > ?').bind(code, now()).first();
    if (!row) throw new ApiError('房間已到期或不存在，請向老師確認房號。', 404);
    return row;
  }

  async function identity(request, row) {
    const token = /^Bearer ([a-f0-9]{64})$/.exec(request.headers.get('authorization') || '')?.[1];
    if (!token) return null;
    const tokenHash = await hash(token);
    if (tokenHash === row.host_hash) return { host: true };
    const player = await db.prepare('SELECT team FROM buzz_players WHERE code = ? AND token_hash = ?').bind(row.code, tokenHash).first();
    return player ? { host: false, team: player.team } : null;
  }

  async function occupancy(code) {
    const result = await db.prepare('SELECT team FROM buzz_players WHERE code = ?').bind(code).all();
    return Object.fromEntries([0, 1, 2, 3].map(team => [team, result.results.some(p => p.team === team)]));
  }

  async function snapshot(row, who) {
    const state = JSON.parse(row.state);
    state.revision = row.revision;
    const players = await occupancy(row.code);
    if (!who) return { code: row.code, teams: state.teams.map(({ name, enabled }) => ({ name, enabled })), players };
    const question = state.active && questions.find(q => q.id === state.active.id);
    return {
      code: row.code, state, players,
      expiresAt: row.expires_at,
      ...(who.host ? { questions } : { team: who.team }),
      question: question ? { id: question.id, category: question.category, value: question.value,
        prompt: question.prompt, instruction: question.instruction,
        ...(who.host || state.active.revealed ? { answer: question.answer } : {}),
      } : null,
    };
  }

  async function mutate(code, who, action, expectedRevision, questionId) {
    for (let attempt = 0; attempt < 10; attempt++) {
      const row = await room(code);
      const state = JSON.parse(row.state);
      state.revision = row.revision;
      if (who.host && expectedRevision !== row.revision) throw new ApiError('畫面剛更新，請確認最新狀態後再操作。', 409);
      if (!who.host && state.active?.id !== questionId) throw new ApiError('題目已轉換，請等候老師開放搶答。', 409);
      const next = transition(state, action, questions);
      if (next === state) return row;
      next.revision = row.revision + 1;
      const result = await db.prepare('UPDATE buzz_rooms SET state = ?, revision = ? WHERE code = ? AND revision = ? AND expires_at > ?')
        .bind(JSON.stringify(next), next.revision, code, row.revision, now()).run();
      if (result.meta.changes === 1) return { ...row, state: JSON.stringify(next), revision: next.revision };
    }
    throw new ApiError('搶答狀態正在更新，請再試一次。', 409);
  }

  return async function handle(request) {
    try {
      const url = new URL(request.url);
      const pathname = url.pathname.replace(/\/$/, '');
      if (!['GET', 'POST'].includes(request.method)) return json({ error: 'Method not allowed.' }, 405);
      if (request.method === 'POST') {
        const origin = request.headers.get('origin');
        if (origin && origin !== url.origin) throw new ApiError('Please open the game directly to continue.', 403);
      }
      if (pathname === '/api/rooms' && request.method === 'POST') {
        await body(request);
        // Keep cleanup bounded; each room is a single lesson and expires after one day.
        await db.prepare('DELETE FROM buzz_rooms WHERE code IN (SELECT code FROM buzz_rooms WHERE expires_at <= ? LIMIT 100)').bind(now()).run();
        const hostToken = secret(), hostHash = await hash(hostToken);
        for (let attempt = 0; attempt < 10; attempt++) {
          const code = String(100000 + crypto.getRandomValues(new Uint32Array(1))[0] % 900000);
          const state = initialState();
          const row = { code, host_hash: hostHash, state: JSON.stringify(state), revision: 0, expires_at: now() + ROOM_LIFETIME };
          const result = await db.prepare('INSERT INTO buzz_rooms (code, host_hash, state, revision, expires_at) VALUES (?, ?, ?, 0, ?) ON CONFLICT(code) DO NOTHING')
            .bind(code, hostHash, row.state, row.expires_at).run();
          if (result.meta.changes === 1) return json({ ...await snapshot(row, { host: true }), hostToken }, 201);
        }
        throw new ApiError('暫時未能開新房，請稍後再試。', 503);
      }
      const match = /^\/api\/rooms\/(\d{6})(?:\/(join|action|buzz))?$/.exec(pathname);
      if (!match) return json({ error: 'Not found.' }, 404);
      const [, code, operation] = match;
      const row = await room(code);
      const who = await identity(request, row);
      if (request.headers.has('authorization') && !who) throw new ApiError('連線已失效，請重新加入房間。', 401);
      if (!operation && request.method === 'GET') return json(await snapshot(row, who));
      if (request.method !== 'POST') return json({ error: 'Method not allowed.' }, 405);
      const input = await body(request);
      if (operation === 'join') {
        const state = JSON.parse(row.state);
        if (!Number.isInteger(input.team) || !state.teams[input.team]?.enabled) throw new ApiError('請選擇參賽組別。');
        const playerToken = secret();
        const joined = await db.prepare('INSERT INTO buzz_players (token_hash, code, team) VALUES (?, ?, ?) ON CONFLICT(code, team) DO NOTHING')
          .bind(await hash(playerToken), code, input.team).run();
        if (joined.meta.changes !== 1) throw new ApiError('此組已有平板加入。換機時，請老師先解除連線。', 409);
        await db.prepare('UPDATE buzz_rooms SET revision = revision + 1 WHERE code = ?').bind(code).run();
        return json({ ...await snapshot(await room(code), { host: false, team: input.team }), playerToken }, 201);
      }
      if (!who) throw new ApiError('連線已失效，請重新加入房間。', 401);
      if (operation === 'action') {
        if (!who.host) throw new ApiError('只有老師可以操作題目及分數。', 403);
        if (!HOST_ACTIONS.has(input.type)) throw new ApiError('This action is not supported.');
        if (!Number.isInteger(input.expectedRevision)) throw new ApiError('請重新整理後再操作。', 409);
        if (input.type === 'release') {
          if (![0, 1, 2, 3].includes(input.team)) throw new ApiError('請選擇組別。');
          if (input.expectedRevision !== row.revision) throw new ApiError('畫面剛更新，請再試一次。', 409);
          // Both operations share a D1 transaction, so a stale release cannot revoke a new claim.
          const results = await db.batch([
            db.prepare('DELETE FROM buzz_players WHERE code = ? AND team = ? AND EXISTS (SELECT 1 FROM buzz_rooms WHERE code = ? AND revision = ? AND expires_at > ?)')
              .bind(code, input.team, code, input.expectedRevision, now()),
            db.prepare('UPDATE buzz_rooms SET revision = revision + 1 WHERE code = ? AND revision = ? AND expires_at > ?')
              .bind(code, input.expectedRevision, now()),
          ]);
          if (results[1].meta.changes !== 1) throw new ApiError('畫面剛更新，請再試一次。', 409);
          return json(await snapshot(await room(code), who));
        }
        return json(await snapshot(await mutate(code, who, input, input.expectedRevision), who));
      }
      if (operation === 'buzz') {
        if (who.host) throw new ApiError('請使用老師備用搶答按鈕。', 400);
        if (typeof input.questionId !== 'string') throw new ApiError('請等候題目載入後再搶答。', 409);
        return json(await snapshot(await mutate(code, who, { type: 'buzz', team: who.team }, undefined, input.questionId), who));
      }
      return json({ error: 'Not found.' }, 404);
    } catch (error) {
      const status = Number.isInteger(error.status) ? error.status : 500;
      return json({ error: status === 500 ? '連線暫時未能完成，請稍後再試。' : error.message }, status);
    }
  };
}
