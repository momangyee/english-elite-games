'use strict';

// All answers arrive through the teacher's authenticated room response.
// Tablets receive only the current question and its answer after revelation.
const CATEGORIES = ['Spelling', 'Pronunciation', 'Grammar', 'Parts of speech', 'Proofreading'];
const TEAM_COLORS = ['#4de1ce', '#ffae65', '#afbbff', '#ffb8d3'];
const HOST_KEY = 'english-buzz-host-v1';
const PLAYER_KEY = 'english-buzz-player-v1';
const $ = id => document.getElementById(id);
let session = null;
let snapshot = null;
let questionList = [];
let pollTimer = null;
let pollGeneration = 0;
let busy = false;
let connected = true;
let showQuestion = false;
let lastRenderKey = '';
let toastTimer;

function stored(key) { try { return JSON.parse(localStorage.getItem(key) || 'null'); } catch { return null; } }
function save(key, value) { try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* The current game still works if storage is unavailable. */ } }
function removeStored(key) { try { localStorage.removeItem(key); } catch {} }
function element(tag, className, value) { const node = document.createElement(tag); if (className) node.className = className; if (value !== undefined) node.textContent = value; return node; }
function setVisible(id, visible) { $(id).hidden = !visible; }
function toast(message) { clearTimeout(toastTimer); $('toast').textContent = message; $('toast').hidden = false; toastTimer = setTimeout(() => { $('toast').hidden = true; }, 3800); }
function showError(id, error) { $(id).textContent = error.message || String(error); $(id).hidden = false; }
function joinLink() { return `${location.origin}/?room=${session.code}`; }
function roomPath(suffix = '') { return `/api/rooms/${encodeURIComponent(session.code)}${suffix}`; }
function openDialog(id) { if (!$(id).open) $(id).showModal(); }
function closeDialog(id) { if ($(id).open) $(id).close(); }

async function request(path, { method = 'GET', body, token = session?.token, timeout = 12000 } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    const headers = { Accept: 'application/json' };
    if (token) headers.Authorization = `Bearer ${token}`;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const response = await fetch(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: controller.signal, cache: 'no-store' });
    let data;
    try { data = await response.json(); } catch { throw new Error('The game could not connect. Please try again.'); }
    if (!response.ok) { const error = new Error(typeof data.error === 'string' ? data.error : data.error?.message || data.message || 'The game could not complete that action.'); error.status = response.status; throw error; }
    return data;
  } catch (error) {
    if (error.name === 'AbortError') throw new Error('Connection timed out. Check your internet and try again.');
    throw error;
  } finally { clearTimeout(timer); }
}

function setConnection(ok, message) {
  connected = ok;
  $('connection').textContent = message || (session ? ok ? 'Game connected' : 'Reconnecting…' : 'Ready to play');
  $('connection').classList.toggle('warn', !ok);
  if (session?.role === 'player' && snapshot) renderPlayer();
}

function applySnapshot(data, force = false) {
  if (!data?.state) return;
  // An earlier poll may finish after a newer action response.
  if (snapshot && (data.state.revision ?? 0) < (snapshot.state.revision ?? 0)) return;
  snapshot = data;
  if (data.questions) questionList = data.questions;
  setConnection(true);
  const renderKey = JSON.stringify([data.state.revision, data.players || data.members || data.state.teams.map(t => t.connected), data.question]);
  if (!force && lastRenderKey === renderKey) return;
  lastRenderKey = renderKey;
  if (session.role === 'host') renderHost(); else renderPlayer();
}

function showView(id) {
  for (const view of ['welcome', 'hostView', 'joinView']) setVisible(view, view === id);
  setVisible('hostNav', id === 'hostView');
}

function startPolling() {
  clearTimeout(pollTimer);
  const generation = ++pollGeneration;
  async function poll() {
    if (!session || generation !== pollGeneration) return;
    if (!document.hidden && !busy) {
      try { const data = await request(roomPath()); if (generation === pollGeneration) applySnapshot(data); }
      catch (error) {
        if (generation !== pollGeneration) return;
        setConnection(false);
        if (error.status === 401 || error.status === 404) {
          const role = session.role;
          stopSession();
          if (role === 'player') { showView('joinView'); setVisible('joinFormCard', true); setVisible('buzzerCard', false); showError('joinError', new Error('This game or tablet connection is no longer available. Please join again.')); }
          else { showView('welcome'); showError('welcomeError', new Error('This host game is no longer available. You can start a new one.')); }
          return;
        }
      }
    }
    if (generation === pollGeneration) pollTimer = setTimeout(poll, session?.role === 'host' ? 700 : 1000);
  }
  pollTimer = setTimeout(poll, 500);
}

function stopSession() {
  clearTimeout(pollTimer); ++pollGeneration;
  session = null; snapshot = null; lastRenderKey = ''; showQuestion = false;
  closeDialog('questionDialog');
  setVisible('hostNav', false); setConnection(true);
}

async function dispatch(type, args = {}) {
  if (busy || !session || session.role !== 'host') return false;
  busy = true;
  try {
    const data = await request(roomPath('/action'), { method: 'POST', body: { type, ...args, expectedRevision: snapshot.state.revision } });
    if (type === 'select') showQuestion = true;
    if (type === 'finish' || type === 'reset') showQuestion = false;
    applySnapshot(data, true);
    return true;
  } catch (error) {
    toast(error.message); if (!error.status) setConnection(false);
    if (error.status === 409) { try { applySnapshot(await request(roomPath()), true); } catch { setConnection(false); } }
    return false;
  }
  finally { busy = false; }
}

async function createGame() {
  if (busy) return;
  busy = true; $('createBtn').disabled = true; $('createBtn').textContent = 'Creating your game…'; setVisible('welcomeError', false);
  try {
    const data = await request('/api/rooms', { method: 'POST', body: {}, token: null });
    session = { role: 'host', code: data.code, token: data.hostToken };
    save(HOST_KEY, session); showView('hostView'); applySnapshot(data, true); startPolling(); openInfo();
  } catch (error) { showError('welcomeError', error); }
  finally { busy = false; $('createBtn').disabled = false; $('createBtn').textContent = 'Host a game'; }
}

async function resumeHost() {
  const saved = stored(HOST_KEY);
  if (!saved?.code || !saved?.token) return;
  session = { ...saved, role: 'host' }; $('resumeBtn').disabled = true;
  try {
    const data = await request(roomPath()); showQuestion = !!data.state.active; showView('hostView'); applySnapshot(data, true); startPolling();
  } catch (error) { session = null; showError('welcomeError', error); if (error.status === 401 || error.status === 404) { removeStored(HOST_KEY); setVisible('resumeBox', false); } }
  finally { $('resumeBtn').disabled = false; }
}

function activeQuestion() { return snapshot?.question || questionList.find(q => q.id === snapshot?.state.active?.id); }
function teamName(index) { return snapshot.state.teams[index]?.name || `Group ${index + 1}`; }
function canBuzz(team) { const active = snapshot?.state.active; return !!(connected && active?.buzzing && active.winner === null && !active.revealed && !active.awarded && snapshot.state.teams[team]?.enabled && !active.attempts.includes(team)); }
function teamIsConnected(index) {
  const entry = snapshot.players?.[index] ?? snapshot.members?.[index] ?? snapshot.state.teams[index]?.connected;
  if (entry === undefined) return null;
  return typeof entry === 'object' && entry !== null ? !!(entry.connected ?? entry.joined ?? true) : !!entry;
}

function renderHost() {
  const state = snapshot.state;
  $('roomCode').textContent = session.code;
  $('joinHostName').textContent = location.host;
  $('remaining').textContent = 20 - state.used.length;
  $('gameHint').textContent = state.active ? 'Finish the current question before choosing another.' : 'Choose a category and a point value.';
  setVisible('resumeQuestion', !!state.active && !showQuestion);
  const scores = $('scores'); scores.replaceChildren();
  scores.style.setProperty('--group-count', state.teams.filter(t => t.enabled).length);
  state.teams.forEach((team, i) => {
    if (!team.enabled) return;
    const card = element('div', 'score-card'); card.style.setProperty('--team', TEAM_COLORS[i]);
    const label = element('div'); label.append(element('span', 'name', team.name));
    const joined = teamIsConnected(i); label.append(element('span', 'ready', joined === null ? `Tablet · Group ${i + 1}` : joined ? 'Tablet joined' : 'Waiting for tablet'));
    card.append(label, element('b', '', team.score.toLocaleString())); scores.append(card);
  });
  const board = $('board'); board.replaceChildren();
  CATEGORIES.forEach(category => board.append(element('div', 'category-label', category)));
  [100, 200, 300, 400].forEach(value => CATEGORIES.forEach(category => {
    const question = questionList.find(q => q.category === category && q.value === value);
    const button = element('button', 'question-tile', String(value));
    if (!question) { button.disabled = true; board.append(button); return; }
    const used = state.used.includes(question.id);
    button.classList.toggle('used', used); button.classList.toggle('active', state.active?.id === question.id);
    button.disabled = used || (!!state.active && state.active.id !== question.id);
    button.setAttribute('aria-label', `${category}, ${value} points${used ? ', completed' : ''}`);
    if (used) { button.textContent = '✓'; button.append(element('small', '', 'COMPLETED')); }
    else if (state.active?.id === question.id) button.append(element('small', '', 'IN PLAY'));
    button.addEventListener('click', () => { if (state.active?.id === question.id) { showQuestion = true; renderQuestion(); } else dispatch('select', { id: question.id }); });
    board.append(button);
  }));
  renderQuestion();
  renderResults();
}

function renderQuestion() {
  const active = snapshot?.state.active;
  if (!active || !showQuestion) { closeDialog('questionDialog'); return; }
  const question = activeQuestion();
  if (!question) return;
  $('questionCategory').textContent = question.category;
  $('questionPoints').textContent = `${question.value} pts`;
  $('questionInstruction').textContent = question.instruction;
  $('questionTitle').textContent = question.prompt;
  let phase = 'DISCUSS & WRITE'; let status = 'Write your answer. The teacher will open the buzzers when everyone is ready.';
  if (active.buzzing) { phase = 'BUZZ NOW'; status = 'Buzzers are open. First group to buzz gets to answer!'; }
  if (active.winner !== null) { phase = 'FIRST TO BUZZ'; status = `${teamName(active.winner)} — show your answer!`; }
  if (active.awarded) { phase = 'BRILLIANT ENGLISH'; status = `${teamName(active.winner)} wins ${question.value} points!`; }
  else if (active.revealed) { phase = 'ANSWER REVEALED'; if (active.winner === null) status = 'Buzzers are closed. Ready for the next challenge?'; }
  else if (active.winner === null && !active.buzzing && active.attempts.length && !snapshot.state.teams.some((t, i) => t.enabled && !active.attempts.includes(i))) { phase = 'ALL GROUPS HAVE TRIED'; status = 'No points this time. Reveal the answer and try the next challenge.'; }
  $('questionPhase').textContent = phase; $('questionPhase').classList.toggle('open', active.buzzing);
  $('buzzStatus').textContent = status; $('buzzStatus').className = `buzz-status${active.awarded ? ' success' : active.winner !== null ? ' winner' : ''}`;
  const hasWinner = active.winner !== null && !active.awarded;
  const eligible = snapshot.state.teams.some((t, i) => t.enabled && !active.attempts.includes(i));
  setVisible('openBuzzBtn', !active.buzzing && !hasWinner && !active.revealed && !active.awarded && eligible);
  setVisible('correctBtn', hasWinner); setVisible('wrongBtn', hasWinner); setVisible('revealBtn', !active.revealed);
  $('correctBtn').textContent = `Correct! +${question.value} points`;
  $('finishBtn').textContent = active.awarded ? 'Finish question' : 'Finish without points';
  setVisible('answerPanel', active.revealed); $('answerText').textContent = active.revealed ? question.answer || '' : '';
  const backup = $('keyboardBuzzers'); backup.replaceChildren();
  snapshot.state.teams.forEach((team, i) => {
    if (!team.enabled) return;
    const button = element('button', 'backup-buzzer'); button.style.setProperty('--team', TEAM_COLORS[i]); button.append(element('kbd', '', String(i + 1)), element('span', '', team.name));
    button.setAttribute('aria-label', `Teacher backup: buzz for ${team.name}`); button.disabled = !canBuzz(i);
    button.addEventListener('click', () => dispatch('buzz', { team: i })); backup.append(button);
  });
  openDialog('questionDialog');
}

function renderResults() {
  const complete = snapshot.state.used.length === 20 && !snapshot.state.active;
  setVisible('results', complete);
  if (!complete) return;
  const teams = snapshot.state.teams.filter(t => t.enabled); const top = Math.max(...teams.map(t => t.score)); const winners = teams.filter(t => t.score === top);
  $('results').replaceChildren(element('div', 'eyebrow', 'THE FINAL SCORE'), element('h2', '', winners.length === 1 ? `${winners[0].name} wins!` : `${winners.map(t => t.name).join(' & ')} share the win!`), element('p', '', `${top.toLocaleString()} points · Well played, everyone.`));
}

function openInfo() { if (!session) return; $('joinUrl').textContent = joinLink(); $('largeCode').textContent = session.code; openDialog('infoDialog'); }
async function copyJoin() { try { await navigator.clipboard.writeText(joinLink()); toast('Join link copied. Share it with your groups.'); } catch { openInfo(); toast('Copy the join address shown here.'); } }

function openSettings() {
  const state = snapshot.state;
  $('groupCount').value = String(state.teams.filter(t => t.enabled).length); $('groupCount').disabled = !!state.active;
  const wrap = $('teamNames'); wrap.replaceChildren();
  state.teams.forEach((team, i) => {
    const row = element('div'); const label = element('label', '', `Group ${i + 1} name`); label.htmlFor = `name-${i}`;
    const input = element('input'); input.id = `name-${i}`; input.value = team.name; input.maxLength = 30; input.required = true; input.autocomplete = 'off';
    row.append(label, input);
    if (teamIsConnected(i)) { const release = element('button', 'text-button', 'Allow a replacement tablet'); release.type = 'button'; release.addEventListener('click', async () => { if (await dispatch('release', { team: i })) { release.disabled = true; release.textContent = 'Replacement tablet can join'; toast(`${teamName(i)} can join on another tablet now.`); } }); row.append(release); }
    wrap.append(row);
  });
  openDialog('settingsDialog');
}

async function saveTeams(event) {
  event.preventDefault();
  const names = snapshot.state.teams.map((_, i) => $(`name-${i}`).value.trim());
  if (names.some(name => !name)) { toast('Every group needs a name.'); return; }
  const count = Number($('groupCount').value);
  if (count !== snapshot.state.teams.filter(t => t.enabled).length && !await dispatch('groupCount', { count })) return;
  for (let i = 0; i < names.length; i++) if (names[i] !== snapshot.state.teams[i].name && !await dispatch('rename', { team: i, name: names[i] })) return;
  closeDialog('settingsDialog'); toast('Teams are ready.');
}

async function joinGame(event) {
  event?.preventDefault();
  if (busy) return;
  const code = $('codeInput').value.trim(); const team = Number($('teamSelect').value);
  if (!/^\d{6}$/.test(code)) { showError('joinError', new Error('Enter the six-digit game code.')); return; }
  busy = true; $('joinBtn').disabled = true; $('joinBtn').textContent = 'Joining…'; setVisible('joinError', false);
  try {
    const data = await request(`/api/rooms/${encodeURIComponent(code)}/join`, { method: 'POST', body: { team }, token: null });
    session = { role: 'player', code, token: data.playerToken, team: data.team ?? team };
    save(PLAYER_KEY, session); setVisible('joinFormCard', false); setVisible('buzzerCard', true); applySnapshot(data, true); startPolling();
    history.replaceState(null, '', `?room=${encodeURIComponent(code)}`);
  } catch (error) { showError('joinError', error); }
  finally { busy = false; $('joinBtn').disabled = false; $('joinBtn').textContent = 'Join game'; }
}

let lobbyTimer;
async function refreshLobby() {
  const code = $('codeInput').value.trim();
  if (!/^\d{6}$/.test(code) || session) return;
  try {
    const lobby = await request(`/api/rooms/${encodeURIComponent(code)}`, { token: null });
    if ($('codeInput').value.trim() !== code || session) return;
    const selected = $('teamSelect').value;
    const select = $('teamSelect'); select.replaceChildren();
    lobby.teams.forEach((team, i) => {
      if (!team.enabled) return;
      const occupied = !!lobby.players?.[i];
      const option = element('option', '', `${team.name}${occupied ? ' · tablet joined' : ''}`);
      option.value = String(i); option.disabled = occupied; select.append(option);
    });
    if ([...select.options].some(option => option.value === selected && !option.disabled)) select.value = selected;
    else { const free = [...select.options].find(option => !option.disabled); select.value = free?.value ?? ''; }
    $('joinBtn').disabled = ![...select.options].some(option => !option.disabled);
    if ($('joinBtn').disabled) showError('joinError', new Error('Every group already has a tablet. Ask your teacher to allow a replacement tablet.'));
    else setVisible('joinError', false);
  } catch (error) { showError('joinError', error); }
}

async function resumePlayer(saved) {
  session = { ...saved, role: 'player' };
  try {
    const data = await request(roomPath()); setVisible('joinFormCard', false); setVisible('buzzerCard', true); applySnapshot(data, true); startPolling();
  } catch (error) {
    session = null;
    if (error.status === 401 || error.status === 404) removeStored(PLAYER_KEY);
    showError('joinError', new Error('Please join your group again. If its tablet is already in use, ask your teacher to allow a replacement.'));
  }
}

function renderPlayer() {
  if (!session || !snapshot) return;
  const state = snapshot.state; const active = state.active; const team = state.teams[session.team]; const question = snapshot.question;
  $('playerRoom').textContent = `GAME ${session.code}`; $('playerTeam').textContent = team?.name || `Group ${session.team + 1}`; $('playerScore').textContent = (team?.score || 0).toLocaleString();
  $('playerCategory').textContent = question ? `${question.category} · ${question.value} POINTS` : 'THE NEXT CHALLENGE IS COMING';
  $('playerPrompt').textContent = question?.prompt || 'Look at your teacher’s screen.';
  $('playerInstruction').textContent = question?.instruction || 'Choose your next challenge together.';
  let status = 'Waiting for your teacher…'; let hint = 'Wait for “Buzz now”';
  const won = active?.winner === session.team;
  if (!connected) { status = 'Connection lost. Reconnecting…'; hint = 'Check your connection'; }
  else if (!team?.enabled) { status = 'Your group is sitting out this match.'; hint = 'Ask your teacher'; }
  else if (active?.awarded) { status = `${teamName(active.winner)} wins ${question?.value || 0} points!`; hint = won ? 'Well played!' : 'Next challenge soon'; }
  else if (active?.revealed) { status = 'Answer revealed. Get ready for the next challenge.'; hint = 'Buzzers closed'; }
  else if (won) { status = 'You were first! Show your answer.'; hint = 'Your group is first!'; }
  else if (active?.winner !== null && active?.winner !== undefined) { status = `${teamName(active.winner)} buzzed first. Wait for the teacher.`; hint = 'Another group is answering'; }
  else if (active?.attempts.includes(session.team)) { status = 'Your group has already tried. Cheer on the others!'; hint = 'Next question soon'; }
  else if (active?.buzzing) { status = 'Buzz now — if your answer is ready!'; hint = 'Tap when you are ready'; }
  else if (active) { status = 'Discuss and write your answer first.'; hint = 'Wait for “Buzz now”'; }
  $('playerStatus').textContent = status; $('buzzHint').textContent = hint;
  $('bigBuzz').disabled = busy || !canBuzz(session.team); $('bigBuzz').classList.toggle('won', !!won && !active?.awarded);
  setVisible('playerAnswer', !!(active?.revealed && question?.answer)); $('playerAnswer').querySelector('p').textContent = active?.revealed ? question?.answer || '' : '';
}

async function playerBuzz() {
  if (busy || !session || !canBuzz(session.team)) return;
  busy = true; renderPlayer();
  try {
    const data = await request(roomPath('/buzz'), { method: 'POST', body: { questionId: snapshot.state.active.id } }); applySnapshot(data, true);
    if (data.state.active?.winner === session.team && navigator.vibrate) navigator.vibrate(100);
  } catch (error) { if (!error.status) setConnection(false); else toast(error.message); }
  finally { busy = false; if (session && snapshot) renderPlayer(); }
}

function init() {
  const sample = $('sampleGrid');
  CATEGORIES.forEach(category => sample.append(element('div', 'sample-label', category)));
  [100, 200, 300, 400].forEach(value => CATEGORIES.forEach(() => sample.append(element('div', 'sample-cell', value))));
  $('createBtn').addEventListener('click', createGame); $('resumeBtn').addEventListener('click', resumeHost);
  $('joinInfo').addEventListener('click', openInfo); $('copyJoin').addEventListener('click', copyJoin); $('copyJoin2').addEventListener('click', copyJoin);
  $('settingsBtn').addEventListener('click', openSettings); $('teamForm').addEventListener('submit', saveTeams);
  $('fullscreenBtn').addEventListener('click', async () => { try { if (document.fullscreenElement) await document.exitFullscreen(); else await document.documentElement.requestFullscreen(); } catch { toast('Use your browser’s full screen option.'); } });
  document.querySelectorAll('[data-close]').forEach(button => button.addEventListener('click', () => closeDialog(button.dataset.close)));
  $('backToBoard').addEventListener('click', () => { showQuestion = false; closeDialog('questionDialog'); renderHost(); });
  $('questionDialog').addEventListener('cancel', () => { showQuestion = false; setVisible('resumeQuestion', !!snapshot?.state.active); });
  $('resumeQuestion').addEventListener('click', () => { showQuestion = true; renderQuestion(); });
  $('openBuzzBtn').addEventListener('click', () => dispatch('open'));
  $('correctBtn').addEventListener('click', () => dispatch('award'));
  $('wrongBtn').addEventListener('click', () => dispatch('wrong'));
  $('revealBtn').addEventListener('click', () => dispatch('reveal'));
  $('finishBtn').addEventListener('click', () => dispatch('finish'));
  $('resetBtn').addEventListener('click', () => openDialog('resetDialog'));
  $('confirmReset').addEventListener('click', async () => { if (await dispatch('reset')) closeDialog('resetDialog'); });
  $('joinForm').addEventListener('submit', joinGame); $('bigBuzz').addEventListener('click', playerBuzz);
  $('codeInput').addEventListener('input', () => { clearTimeout(lobbyTimer); $('joinBtn').disabled = false; lobbyTimer = setTimeout(refreshLobby, 300); });
  $('leaveBtn').addEventListener('click', () => { stopSession(); removeStored(PLAYER_KEY); setVisible('joinFormCard', true); setVisible('buzzerCard', false); });
  document.addEventListener('keydown', event => {
    if (session?.role !== 'host' || !$('questionDialog').open || /INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName) || event.repeat || event.altKey || event.ctrlKey || event.metaKey) return;
    const team = Number(event.key) - 1;
    if (Number.isInteger(team) && team >= 0 && team < 4 && canBuzz(team)) { event.preventDefault(); dispatch('buzz', { team }); }
  });
  document.addEventListener('visibilitychange', () => { if (!document.hidden && session) startPolling(); });
  window.addEventListener('online', () => { if (session) startPolling(); });
  window.addEventListener('offline', () => setConnection(false));
  const params = new URLSearchParams(location.search);
  const isJoining = params.has('join') || params.has('room');
  if (isJoining) {
    showView('joinView'); const code = params.get('room') || ''; $('codeInput').value = /^\d{6}$/.test(code) ? code : '';
    const saved = stored(PLAYER_KEY);
    if (saved?.token && saved.code && (!code || saved.code === code)) { $('codeInput').value = saved.code; $('teamSelect').value = String(saved.team); resumePlayer(saved); }
    else if (code) refreshLobby();
  } else { showView('welcome'); setVisible('resumeBox', !!stored(HOST_KEY)?.token); }
}

init();
