/** Shared, deterministic match rules. Room authentication and tablet claims live in the server. */
export class GameError extends Error {
  constructor(message, status = 409) { super(message); this.name = 'GameError'; this.status = status; }
}

export function initialState() {
  return {
    version: 1,
    revision: 0,
    teams: Array.from({ length: 4 }, (_, i) => ({ name: `Group ${i + 1}`, score: 0, enabled: true })),
    used: [],
    active: null,
    history: []
  };
}

export function transition(previous, action, questions) {
  if (!previous || !action || !Array.isArray(questions)) throw new GameError('Invalid game request.', 400);
  const state = structuredClone(previous);
  const active = state.active;
  const question = active && questions.find(q => q.id === active.id);
  const teamIndex = action.team;
  const validTeam = Number.isInteger(teamIndex) && teamIndex >= 0 && teamIndex < state.teams.length;
  const remainingTeams = () => state.teams.some((t, i) => t.enabled && !active.attempts.includes(i));
  const requireActive = () => { if (!active || !question) throw new GameError('Choose a question first.'); };
  const requireWinner = () => { requireActive(); if (active.winner === null || active.awarded) throw new GameError('Wait for a team to buzz first.'); };
  switch (action.type) {
    case 'select': {
      const selected = questions.find(q => q.id === action.id);
      if (!selected) throw new GameError('This question does not exist.', 400);
      if (state.used.includes(selected.id)) throw new GameError('This question is already complete.');
      if (active && active.id !== selected.id) throw new GameError('Finish the current question before choosing another.');
      if (active) return previous;
      state.active = { id: selected.id, buzzing: false, winner: null, attempts: [], revealed: false, awarded: false };
      break;
    }
    case 'open':
      requireActive();
      if (active.revealed || active.awarded) throw new GameError('The answer has already been revealed.');
      if (active.winner !== null) throw new GameError('Judge the first team before reopening the buzzers.');
      if (!remainingTeams()) throw new GameError('Every team has already tried this question.');
      if (active.buzzing) return previous;
      active.buzzing = true;
      break;
    case 'buzz':
      requireActive();
      if (!validTeam || !state.teams[teamIndex].enabled) throw new GameError('This group is not playing.', 400);
      if (!active.buzzing || active.winner !== null || active.revealed || active.awarded) throw new GameError('The buzzers are closed.');
      if (active.attempts.includes(teamIndex)) throw new GameError('Your group has already tried this question.');
      active.winner = teamIndex;
      active.buzzing = false;
      break;
    case 'wrong':
      requireWinner();
      active.attempts.push(active.winner);
      active.winner = null;
      active.buzzing = !active.revealed && remainingTeams();
      break;
    case 'award':
      requireWinner();
      state.teams[active.winner].score += question.value;
      state.history.push({ question: question.id, team: active.winner, points: question.value });
      active.awarded = true;
      active.revealed = true;
      active.buzzing = false;
      if (!state.used.includes(question.id)) state.used.push(question.id);
      break;
    case 'reveal':
      requireActive();
      if (active.revealed) return previous;
      active.revealed = true;
      active.buzzing = false;
      break;
    case 'finish':
      requireActive();
      if (!state.used.includes(question.id)) state.used.push(question.id);
      state.active = null;
      break;
    case 'rename': {
      if (!validTeam) throw new GameError('Choose a valid group.', 400);
      const name = typeof action.name === 'string' ? action.name.trim().slice(0, 30) : '';
      if (!name) throw new GameError('Please enter a group name.', 400);
      if (state.teams[teamIndex].name === name) return previous;
      state.teams[teamIndex].name = name;
      break;
    }
    case 'groupCount':
      if (![3, 4].includes(action.count)) throw new GameError('Choose three or four groups.', 400);
      if (active) throw new GameError('Finish the current question before changing the number of groups.');
      if (state.teams.filter(t => t.enabled).length === action.count) return previous;
      state.teams.forEach((team, i) => { team.enabled = i < action.count; });
      break;
    case 'reset':
      state.teams.forEach(t => { t.score = 0; });
      state.used = [];
      state.active = null;
      state.history = [];
      break;
    default:
      throw new GameError('This game action is not supported.', 400);
  }
  state.revision = (previous.revision || 0) + 1;
  return state;
}
