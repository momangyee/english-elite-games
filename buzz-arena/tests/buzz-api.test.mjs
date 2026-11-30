import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { createBuzzApi } from '../lib/buzz-api.mjs';
import { initialState, transition } from '../lib/buzz-model.mjs';

const questions = JSON.parse(readFileSync(new URL('../lib/questions.json', import.meta.url), 'utf8'));
const migrationDirectory = new URL('../drizzle/', import.meta.url);
const migrations = readdirSync(migrationDirectory).filter(name => name.endsWith('.sql')).sort()
  .map(name => readFileSync(new URL(name, migrationDirectory), 'utf8'));
assert.ok(migrations.length, 'The API integration tests require the deployment migrations');
const DAY = 24 * 60 * 60 * 1000;

// Run real API SQL against SQLite. Each operation has an asynchronous I/O
// boundary, allowing concurrent clients to read the same revision before CAS.
class SqliteD1 {
  constructor() {
    this.sqlite = new DatabaseSync(':memory:');
    this.casMisses = 0;
    this.sqlite.exec('PRAGMA foreign_keys = ON');
    for (const migration of migrations) this.sqlite.exec(migration);
  }
  withSession() { return this; }
  holdNextStateWrites(count) {
    let release;
    this.stateWriteBarrier = { remaining: count, promise: new Promise(resolve => { release = resolve; }), release: () => release() };
  }
  async waitForStateWrites() {
    const barrier = this.stateWriteBarrier;
    if (!barrier) return;
    if (--barrier.remaining === 0) {
      this.stateWriteBarrier = null;
      barrier.release();
    }
    await barrier.promise;
  }
  holdNextRoomMutations(count) {
    let release;
    this.roomMutationBarrier = { remaining: count, promise: new Promise(resolve => { release = resolve; }), release: () => release() };
  }
  async waitForRoomMutations() {
    const barrier = this.roomMutationBarrier;
    if (!barrier) return;
    if (--barrier.remaining === 0) {
      this.roomMutationBarrier = null;
      barrier.release();
    }
    await barrier.promise;
  }
  prepare(sql) {
    const adapter = this;
    function bound(args = []) {
      function runSync(kind = 'run') {
        const statement = adapter.sqlite.prepare(sql);
        if (kind === 'all') return { success: true, results: statement.all(...args), meta: {} };
        if (kind === 'first') return statement.get(...args) ?? null;
        const result = statement.run(...args);
        const changes = Number(result.changes);
        if (/UPDATE buzz_rooms SET state\s*=/.test(sql) && changes === 0) adapter.casMisses++;
        return { success: true, meta: { changes, last_row_id: Number(result.lastInsertRowid) } };
      }
      return {
        bind: (...values) => bound(values),
        async first(column) {
          await nextTurn();
          const row = runSync('first');
          return column ? row?.[column] ?? null : row;
        },
        async all() { await nextTurn(); return runSync('all'); },
        async run() {
          await nextTurn();
          if (/UPDATE buzz_rooms SET state\s*=/.test(sql)) {
            await adapter.waitForStateWrites();
            await adapter.waitForRoomMutations();
          }
          return runSync();
        },
        runSync,
      };
    }
    return bound();
  }
  async batch(statements) {
    await nextTurn();
    await this.waitForRoomMutations();
    this.sqlite.exec('BEGIN IMMEDIATE');
    try {
      const results = statements.map(statement => statement.runSync());
      this.sqlite.exec('COMMIT');
      return results;
    } catch (error) {
      this.sqlite.exec('ROLLBACK');
      throw error;
    }
  }
  close() { this.sqlite.close(); }
}

async function setup(t) {
  const database = new SqliteD1();
  t.after(() => database.close());
  let now = 1_800_000_000_000;
  const handle = createBuzzApi(database, { questions, initialState, transition, now: () => now });
  async function request(path, { method = 'GET', token, input } = {}) {
    const headers = {};
    if (token !== undefined) headers.authorization = `Bearer ${token}`;
    if (method === 'POST') headers['content-type'] = 'application/json';
    const response = await handle(new Request('https://quiz.test' + path, {
      method, headers, ...(method === 'POST' ? { body: JSON.stringify(input ?? {}) } : {}),
    }));
    return { status: response.status, body: await response.json() };
  }
  const created = await request('/api/rooms', { method: 'POST' });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const { code, hostToken } = created.body;
  const base = `/api/rooms/${code}`;
  const get = token => request(base, { token });
  const join = team => request(base + '/join', { method: 'POST', input: { team } });
  const buzz = (token, questionId = questions[0].id) => request(base + '/buzz', {
    method: 'POST', token, input: { questionId },
  });
  async function action(input, expectedRevision) {
    if (expectedRevision === undefined) {
      const current = await get(hostToken);
      assert.equal(current.status, 200);
      expectedRevision = current.body.state.revision;
    }
    return request(base + '/action', { method: 'POST', token: hostToken, input: { ...input, expectedRevision } });
  }
  async function open(question = questions[0]) {
    const selected = await action({ type: 'select', id: question.id });
    assert.equal(selected.status, 200, JSON.stringify(selected.body));
    const opened = await action({ type: 'open' });
    assert.equal(opened.status, 200, JSON.stringify(opened.body));
    return opened;
  }
  return { database, request, created: created.body, code, base, hostToken, get, join, buzz, action, open,
    elapse: milliseconds => { now += milliseconds; } };
}

function hasKey(value, key) {
  if (!value || typeof value !== 'object') return false;
  return Object.hasOwn(value, key) || Object.values(value).some(child => hasKey(child, key));
}

test('host creates a room, two clients join, and answers stay private until reveal', async t => {
  const game = await setup(t);
  assert.match(game.code, /^\d{6}$/);
  assert.match(game.hostToken, /^[a-f0-9]{64}$/);
  assert.equal(game.created.questions.length, 20);
  const [first, second] = await Promise.all([game.join(0), game.join(1)]);
  assert.equal(first.status, 201);
  assert.equal(second.status, 201);
  assert.notEqual(first.body.playerToken, second.body.playerToken);
  await game.open();
  const lobby = await game.get();
  assert.equal(lobby.status, 200);
  assert.equal(lobby.body.state, undefined);
  assert.equal(lobby.body.question, undefined);
  const player = await game.get(first.body.playerToken);
  assert.equal(player.status, 200);
  assert.equal(player.body.team, 0);
  assert.equal(player.body.players[0], true);
  assert.equal(player.body.players[1], true);
  assert.equal(player.body.question.id, questions[0].id);
  assert.equal(hasKey(player.body, 'answer'), false);
  assert.equal(hasKey(player.body, 'questions'), false);
  const host = await game.get(game.hostToken);
  assert.equal(host.body.question.answer, questions[0].answer);
  const revealed = await game.action({ type: 'reveal' });
  assert.equal(revealed.status, 200);
  assert.equal((await game.get(second.body.playerToken)).body.question.answer, questions[0].answer);
});

test('a player cannot operate teacher controls or spoof a different team when buzzing', async t => {
  const game = await setup(t);
  const player = await game.join(0);
  const denied = await game.request(game.base + '/action', {
    method: 'POST', token: player.body.playerToken,
    input: { type: 'select', id: questions[0].id, expectedRevision: 1 },
  });
  assert.equal(denied.status, 403);
  assert.equal((await game.get(game.hostToken)).body.state.active, null);
  await game.open();
  const buzzed = await game.request(game.base + '/buzz', {
    method: 'POST', token: player.body.playerToken, input: { questionId: questions[0].id, team: 3 },
  });
  assert.equal(buzzed.status, 200);
  assert.equal(buzzed.body.state.active.winner, 0);
});

test('simultaneous clients produce one winner after a real SQLite CAS conflict', async t => {
  const game = await setup(t);
  const first = await game.join(0);
  const second = await game.join(1);
  await game.open();
  game.database.holdNextStateWrites(2);
  const responses = await Promise.all([game.buzz(first.body.playerToken), game.buzz(second.body.playerToken)]);
  assert.deepEqual(responses.map(response => response.status).sort(), [200, 409]);
  const host = await game.get(game.hostToken);
  const winningIndex = responses.findIndex(response => response.status === 200);
  assert.equal(host.body.state.active.winner, winningIndex);
  assert.equal(host.body.state.active.buzzing, false);
  assert.ok(game.database.casMisses > 0, 'Both clients must contend for the same stored revision');
});

test('wrong answer reopens for another team and blocks the original team', async t => {
  const game = await setup(t);
  const first = await game.join(0);
  const second = await game.join(1);
  await game.open();
  assert.equal((await game.buzz(first.body.playerToken)).status, 200);
  const wrong = await game.action({ type: 'wrong' });
  assert.equal(wrong.status, 200);
  assert.equal(wrong.body.state.active.buzzing, true);
  assert.deepEqual(wrong.body.state.active.attempts, [0]);
  assert.equal((await game.buzz(first.body.playerToken)).status, 409);
  const next = await game.buzz(second.body.playerToken);
  assert.equal(next.status, 200);
  assert.equal(next.body.state.active.winner, 1);
  assert.deepEqual(next.body.state.teams.map(team => team.score), [0, 0, 0, 0]);
});

test('award adds the selected value exactly once and prevents duplicate credit', async t => {
  const game = await setup(t);
  const player = await game.join(1);
  const question = questions.find(item => item.value === 400);
  await game.open(question);
  assert.equal((await game.buzz(player.body.playerToken, question.id)).status, 200);
  const awarded = await game.action({ type: 'award' });
  assert.equal(awarded.status, 200);
  assert.equal(awarded.body.state.teams[1].score, question.value);
  assert.deepEqual(awarded.body.state.history, [{ question: question.id, team: 1, points: question.value }]);
  assert.equal(awarded.body.state.active.awarded, true);
  assert.equal((await game.action({ type: 'award' })).status, 409);
  const current = await game.get(game.hostToken);
  assert.equal(current.body.state.teams[1].score, question.value);
  assert.equal(current.body.state.history.length, 1);
});

test('a stale teacher revision is rejected without changing the question', async t => {
  const game = await setup(t);
  const staleRevision = game.created.state.revision;
  assert.equal((await game.action({ type: 'select', id: questions[0].id }, staleRevision)).status, 200);
  const stale = await game.action({ type: 'open' }, staleRevision);
  assert.equal(stale.status, 409);
  const current = await game.get(game.hostToken);
  assert.equal(current.body.state.active.buzzing, false);
  assert.equal(current.body.state.revision, staleRevision + 1);
});

test('a delayed buzz for an old question cannot claim the new question', async t => {
  const game = await setup(t);
  const player = await game.join(0);
  await game.open(questions[0]);
  assert.equal((await game.action({ type: 'finish' })).status, 200);
  await game.open(questions[1]);
  assert.equal((await game.buzz(player.body.playerToken, questions[0].id)).status, 409);
  const current = await game.get(game.hostToken);
  assert.equal(current.body.state.active.id, questions[1].id);
  assert.equal(current.body.state.active.winner, null);
  assert.equal((await game.buzz(player.body.playerToken, questions[1].id)).status, 200);
});

test('duplicate claims for the same team are rejected, including concurrent joins', async t => {
  const game = await setup(t);
  const claims = await Promise.all([game.join(0), game.join(0)]);
  assert.deepEqual(claims.map(claim => claim.status).sort(), [201, 409]);
  const joined = claims.find(claim => claim.status === 201);
  assert.equal((await game.join(0)).status, 409);
  assert.equal((await game.get(joined.body.playerToken)).status, 200);
  assert.equal(game.database.sqlite.prepare('SELECT COUNT(*) AS count FROM buzz_players WHERE code = ? AND team = 0').get(game.code).count, 1);
});

test('release increments the revision, revokes the old token, and permits a replacement', async t => {
  const game = await setup(t);
  const first = await game.join(0);
  const before = await game.get(game.hostToken);
  const released = await game.action({ type: 'release', team: 0 }, before.body.state.revision);
  assert.equal(released.status, 200, JSON.stringify(released.body));
  assert.equal(released.body.state.revision, before.body.state.revision + 1);
  assert.equal(released.body.players[0], false);
  assert.equal((await game.get(first.body.playerToken)).status, 401);
  assert.equal((await game.buzz(first.body.playerToken)).status, 401);
  const replacement = await game.join(0);
  assert.equal(replacement.status, 201);
  assert.notEqual(replacement.body.playerToken, first.body.playerToken);
  assert.equal((await game.get(replacement.body.playerToken)).status, 200);
});

test('a stale release cannot revoke a player after another teacher command', async t => {
  const game = await setup(t);
  const player = await game.join(0);
  const before = await game.get(game.hostToken);
  assert.equal((await game.action({ type: 'rename', team: 0, name: 'Red' }, before.body.state.revision)).status, 200);
  assert.equal((await game.action({ type: 'release', team: 0 }, before.body.state.revision)).status, 409);
  assert.equal((await game.get(player.body.playerToken)).status, 200);
});

test('concurrent release and teacher commands commit only one revision and preserve the winning claim state', async t => {
  const game = await setup(t);
  const player = await game.join(0);
  const revision = (await game.get(game.hostToken)).body.state.revision;
  game.database.holdNextRoomMutations(2);
  const [released, renamed] = await Promise.all([
    game.action({ type: 'release', team: 0 }, revision),
    game.action({ type: 'rename', team: 0, name: 'Red' }, revision),
  ]);
  assert.deepEqual([released.status, renamed.status].sort(), [200, 409]);
  const current = await game.get(game.hostToken);
  assert.equal(current.body.state.revision, revision + 1);
  if (released.status === 200) {
    assert.equal((await game.get(player.body.playerToken)).status, 401);
    assert.equal(current.body.players[0], false);
    assert.equal(current.body.state.teams[0].name, 'Group 1');
  } else {
    assert.equal((await game.get(player.body.playerToken)).status, 200);
    assert.equal(current.body.players[0], true);
    assert.equal(current.body.state.teams[0].name, 'Red');
  }
});

test('invalid bearer tokens receive 401 while the unauthenticated lobby remains public', async t => {
  const game = await setup(t);
  assert.equal((await game.get()).status, 200);
  assert.equal((await game.get('0'.repeat(64))).status, 401);
  assert.equal((await game.get('not-a-valid-token')).status, 401);
});

test('expired rooms reject read, join and action requests and are cleaned up', async t => {
  const game = await setup(t);
  await game.join(0);
  game.elapse(DAY + 1);
  assert.equal((await game.get(game.hostToken)).status, 404);
  assert.equal((await game.join(1)).status, 404);
  assert.equal((await game.action({ type: 'select', id: questions[0].id }, 1)).status, 404);
  const another = await game.request('/api/rooms', { method: 'POST' });
  assert.equal(another.status, 201);
  assert.equal(game.database.sqlite.prepare('SELECT COUNT(*) AS count FROM buzz_rooms WHERE code = ?').get(game.code).count, 0);
  assert.equal(game.database.sqlite.prepare('SELECT COUNT(*) AS count FROM buzz_players WHERE code = ?').get(game.code).count, 0);
});
