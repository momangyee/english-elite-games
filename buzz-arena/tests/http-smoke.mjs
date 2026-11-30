import assert from 'node:assert/strict';

const origin = process.argv[2] || 'http://127.0.0.1:5193';
async function call(path, { method = 'GET', token, body } = {}) {
  const response = await fetch(origin + path, { method, headers: {
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...(body ? { 'Content-Type': 'application/json' } : {}),
  }, body: body ? JSON.stringify(body) : undefined });
  return { status: response.status, data: await response.json() };
}

const page = await fetch(origin + '/');
assert.equal(page.status, 200);
assert.match(await page.text(), /English Buzz!/);
for (const asset of ['/app.js', '/style.css']) assert.equal((await fetch(origin + asset)).status, 200);
const created = await call('/api/rooms', { method: 'POST', body: {} });
assert.equal(created.status, 201);
const { code, hostToken, questions } = created.data;
assert.equal(questions.length, 20);
const base = '/api/rooms/' + code;
const tablets = await Promise.all([0, 1].map(team => call(base + '/join', { method: 'POST', body: { team } })));
tablets.forEach(result => assert.equal(result.status, 201));
async function hostAction(type, args = {}) {
  const latest = await call(base, { token: hostToken });
  return call(base + '/action', { method: 'POST', token: hostToken, body: { type, ...args, expectedRevision: latest.data.state.revision } });
}
const question = questions.find(q => q.value === 300);
assert.equal((await hostAction('select', { id: question.id })).status, 200);
assert.equal((await hostAction('open')).status, 200);
const hiddenAnswer = await call(base, { token: tablets[0].data.playerToken });
assert.equal('answer' in hiddenAnswer.data.question, false);
const buzzes = await Promise.all(tablets.map(tablet => call(base + '/buzz', { method: 'POST', token: tablet.data.playerToken, body: { questionId: question.id } })));
assert.deepEqual(buzzes.map(result => result.status).sort(), [200, 409]);
const winner = buzzes.find(result => result.status === 200).data.state.active.winner;
const awarded = await hostAction('award');
assert.equal(awarded.status, 200);
assert.equal(awarded.data.state.teams[winner].score, 300);
const revealed = await call(base, { token: tablets[0].data.playerToken });
assert.equal(revealed.data.question.answer, question.answer);
assert.equal((await hostAction('award')).status, 409);
assert.equal((await hostAction('finish')).status, 200);
console.log('Built Worker HTTP smoke passed: page, assets, D1 room, two tablet sessions, concurrent buzz, hidden answer, one-time 300-point award.');
