const auction = require('../src/auction-core.js');
const draft = require('../src/draft-core.js');
const leagueCore = require('../src/league-core.js');
const players = require('../data/38-0/players.json');
const clubs = require('../data/38-0/clubs.json');
const clubMap = new Map(clubs.map(club => [club.id, club]));
const seasons = [...new Set(players.flatMap(player => player.clubSeasons.map(season => season.season)))].sort();
// 38-0's Premier League field: its 19 opponent clubs and their strengths (Leicester City is its stand-in).
const FIELD = [['Manchester City', 88, 'manchester-city'], ['Arsenal', 86, 'arsenal'], ['Liverpool', 86, 'liverpool'], ['Chelsea', 84, 'chelsea'], ['Manchester United', 84, 'manchester-united'], ['Tottenham', 83, 'tottenham'], ['Newcastle', 82, 'newcastle'], ['Aston Villa', 81, 'aston-villa'], ['Brighton', 80, 'brighton'], ['West Ham', 79, 'west-ham'], ['Crystal Palace', 78, 'crystal-palace'], ['Everton', 77, 'everton'], ['Leeds United', 77, 'leeds'], ['Wolves', 77, 'wolves'], ['Brentford', 77, 'brentford'], ['Fulham', 77, 'fulham'], ['Bournemouth', 76, 'bournemouth'], ['Nottm Forest', 76, 'nottm-forest'], ['Burnley', 74, 'burnley']];
// The strongest clubs fill the places the managers leave in a 20-team league. Each fields its latest
// squad from our data as a 4-3-3, without anyone the managers drafted.
const clubCache = new Map();
function premierClubs(game) {
  const key = `${game.managers.length}:${game.pool.filter(entry => !entry.january).map(entry => entry.id).join(',')}`;
  if (!clubCache.has(key)) { if (clubCache.size > 50) clubCache.clear(); clubCache.set(key, buildClubs(game)); }
  return clubCache.get(key);
}
function buildClubs(game) {
  const taken = new Set(game.pool.filter(entry => !entry.january).map(entry => entry.id));
  return FIELD.slice(0, 20 - game.managers.length).map(([name, strength, clubId]) => clubSquad(taken, name, strength, clubId));
}
function clubSquad(taken, name, strength, clubId) {
  const slots = draft.formations['4-3-3'];
  const counts = new Map();
  for (const player of players) for (const season of player.clubSeasons) if (season.clubId === clubId) counts.set(season.season, (counts.get(season.season) || 0) + 1);
  const latest = [...counts.keys()].sort().reverse().find(season => counts.get(season) >= 14);
  const options = players.filter(player => !taken.has(player.id)).flatMap(player => { const season = player.clubSeasons.find(item => item.clubId === clubId && item.season === latest); return season ? [{ player, rating: season.seasonRating }] : []; }).sort((a, b) => b.rating - a.rating || a.player.id.localeCompare(b.player.id));
  const used = new Set();
  const squad = slots.map(slot => {
    const pick = options.find(option => !used.has(option.player.id) && (slot.position === 'GK' ? option.player.positions.includes('GK') : !option.player.positions.includes('GK') && draft.fits(option.player, slot.position)))
      || options.find(option => !used.has(option.player.id) && (slot.position === 'GK') === option.player.positions.includes('GK'));
    if (!pick) return null;
    used.add(pick.player.id);
    return { id: pick.player.id, name: pick.player.name, position: slot.position, positions: pick.player.positions.slice(), rating: pick.rating };
  }).filter(Boolean);
  const club = clubMap.get(clubId);
  return { id: `club:${clubId}`, name, strength, season: latest, squad, kit: club?.color || '#ffffff', alternates: [club?.secondaryColor, club?.thirdColor].filter(Boolean) };
}
// Champions League: the English clubs in 38-0's European field play with their real latest squads from our data.
const EURO_ENGLISH = { 'man-city': 'manchester-city', liverpool: 'liverpool', chelsea: 'chelsea', arsenal: 'arsenal', tottenham: 'tottenham', newcastle: 'newcastle' };
const europeCache = new Map();
function europeSquads(game) {
  const key = game.pool.filter(entry => !entry.january).map(entry => entry.id).join(',');
  if (!europeCache.has(key)) {
    if (europeCache.size > 50) europeCache.clear();
    const taken = new Set(game.pool.filter(entry => !entry.january).map(entry => entry.id));
    europeCache.set(key, Object.fromEntries(Object.entries(EURO_ENGLISH).map(([slot, clubId]) => [slot, clubSquad(taken, slot, 0, clubId)])));
  }
  return europeCache.get(key);
}
const clubsFor = room => room.config.competition === 'premier' && room.game ? premierClubs(room.game) : [];
const europeFor = room => room.config.europe && room.game ? europeSquads(room.game) : {};
class RoomError extends Error { constructor(message, status = 400) { super(message); this.status = status; } }
const fail = (message, status) => { throw new RoomError(message, status); };
function name(value) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > 24) fail('Enter a name between 1 and 24 characters.');
  return value.trim();
}
// Mystery players: the host picks how many of the whole pool are hidden. Anyone can win any number of them.
// Until the auction ends, a mystery player only ever leaves the server as an anonymous id and their positions.
const mysteryHidden = room => !!room.mystery && !room.mystery.revealed;
const publicId = (room, id) => { const index = mysteryHidden(room) ? room.mystery.ids.indexOf(id) : -1; return index < 0 ? id : `mystery-${index + 1}`; };
const privateId = (room, id) => { const match = /^mystery-(\d+)$/.exec(id || ''); return match && room.mystery?.ids[match[1] - 1] || id; };
function pickMystery(room) {
  const count = Math.min(room.game.pool.length, room.config.mystery || 0);
  if (!count) return null;
  const random = leagueCore.seeded((room.seed ^ 0x6d797374) >>> 0);
  return { ids: auction.shuffle(room.game.pool.map(entry => entry.id), random).slice(0, count), revealed: false };
}
const revealMystery = room => { if (mysteryHidden(room) && room.status === 'complete') room.mystery = { ...room.mystery, revealed: true }; };
function settings(input, capacity) {
  if (!Number.isInteger(capacity) || capacity < 2 || capacity > 8) fail('Choose between 2 and 8 managers.');
  const config = { managerCount: capacity, names: Array.from({ length: capacity }, (_, i) => `Manager ${i + 1}`), formation: input.formation,
    mode: input.mode, seasonFrom: input.seasonFrom, seasonTo: input.seasonTo, ratingMin: input.ratingMin, ratingMax: input.ratingMax, devMode: input.devMode === true, subs: input.subs === true, form: input.form === true, cup: input.cup === true, europe: input.europe === true, chemistry: input.chemistry === true, mystery: Number.isInteger(input.mystery) && input.mystery > 0 ? Math.min(input.mystery, capacity * draft.squadSize({ subs: input.subs === true })) : 0, january: input.january === true, competition: input.competition === 'premier' ? 'premier' : 'friends' };
  if (!draft.poolShape(config.formation) || !['peak', 'season'].includes(config.mode) || !seasons.includes(config.seasonFrom) || !seasons.includes(config.seasonTo)
    || config.seasonFrom > config.seasonTo || !Number.isInteger(config.ratingMin) || !Number.isInteger(config.ratingMax)
    || config.ratingMin < 40 || config.ratingMax > 95 || config.ratingMin > config.ratingMax) fail('Choose valid formation, seasons and ratings.');
  const eligible = auction.candidates(players, config), coverage = auction.balance(eligible, config.formation, capacity, () => .47, config.subs);
  if (coverage.error) fail(coverage.error);
  return config;
}
function create({ id, code, uid, displayName, capacity, config, seed, now }) {
  return { version: 1, id, code, hostUid: uid, capacity, config: settings(config, capacity), seed,
    createdAt: now, expiresAt: now + 24 * 60 * 60 * 1000, revision: 1, status: 'lobby',
    members: [{ uid, managerId: 'manager-1', name: name(displayName), ready: false }],
    game: null, league: null, round: null, roundNumber: 0, seen: [] };
}
function pack(room) {
  return { ...room, game: room.game ? auction.serialise(room.game) : null, league: leagueCore.serialise(room.league) };
}
function unpack(record) {
  const room = structuredClone(record);
  if (room.game) {
    room.game = auction.restore(room.game, players);
    if (!room.game) fail('This saved room cannot be loaded.', 500);
  }
  if (room.league) {
    room.league = leagueCore.restore(room.league, room.game, { clubs: clubsFor(room), europe: europeFor(room) });
    if (!room.league) fail('This saved league cannot be loaded.', 500);
  }
  return room;
}
function member(room, uid) {
  const member = room.members.find(member => member.uid === uid);
  if (!member) fail('You are not a member of this room.', 403);
  return member;
}
const host = (room, uid) => { if (room.hostUid !== uid) fail('Only the host can do that.', 403); };
function join(room, uid, displayName, now) {
  if (room.expiresAt <= now) fail('This room has expired.', 404);
  const existing = room.members.find(member => member.uid === uid);
  if (existing) return room;
  if (room.status !== 'lobby') fail('The auction has already started. Only existing managers can rejoin.', 409);
  if (room.members.length >= room.capacity) fail('This room is full.', 409);
  if (room.members.some(member => member.name.toLowerCase() === name(displayName).toLowerCase())) fail('That name is already taken in this room.');
  const used = new Set(room.members.map(member => member.managerId));
  const managerId = Array.from({ length: room.capacity }, (_, i) => `manager-${i + 1}`).find(id => !used.has(id));
  return { ...room, members: [...room.members, { uid, managerId, name: name(displayName), ready: false }] };
}
// A live matchday plays the full match clock in 18 seconds, or 2½ minutes of highlights in the beta pitch view.
const LIVE_MS = { classic: 18000, pitch: 150000 };
// A live shoot-out: a pause after extra time, then one kick at a time.
const PEN_INTRO_MS = 2500, PEN_KICK_MS = 1400;
const isKeeper = (room, playerId) => !!room.game.pool.find(entry => entry.id === playerId)?.player.positions.includes('GK');
const keeperCount = (room, managerId) => auction.purchases(room.game, managerId).filter(sale => isKeeper(room, sale.playerId)).length;
const hasKeeper = (room, managerId) => keeperCount(room, managerId) > 0;
// Every squad gets its keepers (one, or two with substitutes): keeper owners skip extra keepers,
// and a manager's last spots are saved for the keepers they still need.
function canBuy(room, managerId, playerId) {
  if (room.game.pool.find(entry => entry.id === playerId)?.january) return true;
  const size = draft.squadSize(room.game.config), need = draft.keepersNeeded(room.game.config);
  const count = auction.purchases(room.game, managerId).length, keepers = keeperCount(room, managerId);
  if (count >= size) return false;
  return isKeeper(room, playerId) ? keepers < need : size - count - 1 >= need - keepers;
}
function eligible(room) { return room.game.managers.filter(manager => canBuy(room, manager.id, room.round.playerId)).map(manager => manager.id); }
function blocked(room, managerId) {
  if (auction.purchases(room.game, managerId).length >= draft.squadSize(room.game.config)) return 'Your squad is full.';
  if (canBuy(room, managerId, room.round.playerId)) return null;
  const need = draft.keepersNeeded(room.game.config);
  return isKeeper(room, room.round.playerId) ? (need === 1 ? 'You already have a goalkeeper.' : 'You already have two goalkeepers.') : 'Your last spots are saved for the goalkeepers you still need.';
}
function active(room) { return eligible(room).filter(id => !room.round.withdrawn.includes(id)); }
function leading(room) {
  return Object.entries(room.round.offers).filter(([id]) => active(room).includes(id)).sort((a, b) => b[1] - a[1])[0] || null;
}
function resolve(room, now, force = false) {
  if (!room.round || room.round.status !== 'open') return false;
  const bid = leading(room), remaining = active(room);
  const timedOut = room.round.deadline !== null && room.round.deadline <= now;
  if (!force && !timedOut && remaining.length !== 0 && !(remaining.length === 1 && bid)) return false;
  if (bid) {
    const result = auction.buy(room.game, bid[0], bid[1]);
    if (result.error) fail(result.error, 500);
    room.game = result.game; room.round.status = 'sold';
    room.round.winnerId = bid[0]; room.round.price = bid[1];
    if (room.game.phase === 'complete') room.status = 'complete';
  } else if (room.game.pool.find(entry => entry.id === room.game.currentId)?.january) {
    // January: an unsold player is released rather than coming back round.
    room.game = auction.drop(room.game).game;
    room.round.status = 'released'; room.round.winnerId = null;
    if (room.game.phase === 'complete') room.status = 'complete';
  } else {
    room.game = auction.pass(room.game).game;
    room.round.status = 'passed'; room.round.winnerId = null;
  }
  if (room.window?.stage === 'auction' && room.game.phase === 'complete') room.window = { ...room.window, stage: 'arrange' };
  room.round.finishedAt = now;
  revealMystery(room);
  return true;
}
// Dev mode: skip the auction. Every manager gets a full XI, each player in the spot the balanced pool drew them for.
function autoDraft(room) {
  const slots = draft.poolShape(room.game.config.formation), used = new Set();
  let game = room.game;
  for (const manager of game.managers) slots.forEach((slot, index) => {
    const entry = game.pool.find(entry => !used.has(entry.id) && entry.allocatedPosition === slot.position);
    used.add(entry.id);
    const price = Math.max(1, draft.rating(entry, game.config.mode) - 60);
    game = auction.buy({ ...game, phase: 'revealed', currentId: entry.id }, manager.id, price).game;
    game = auction.place(game, manager.id, entry.id, index).game;
  });
  if (game.config.subs) for (const manager of game.managers) {
    const outfield = game.pool.filter(entry => !used.has(entry.id) && !entry.player.positions.includes('GK')).slice(0, 5);
    for (const entry of outfield) { used.add(entry.id); game = auction.buy({ ...game, phase: 'revealed', currentId: entry.id }, manager.id, Math.max(1, draft.rating(entry, game.config.mode) - 65)).game; }
  }
  room.game = { ...game, currentId: game.sales.at(-1).playerId, phase: 'complete' }; room.status = 'complete';
}
// The strongest XI from a squad: as many players as possible in positions they play, then the best ratings.
// A hidden mystery player counts as an average one, so the choice gives nothing away.
function bestBoard(room, squad, formation) {
  const slots = draft.formations[formation], rate = entry => publicId(room, entry.id) !== entry.id ? 70 : draft.rating(entry, room.game.config.mode);
  let best = new Map([[0, { score: 0, picks: [] }]]);
  squad.forEach(entry => {
    const next = new Map(best), rating = rate(entry);
    for (const [mask, state] of best) slots.forEach((slot, index) => {
      if (mask & 1 << index) return;
      const score = state.score + 10000 + (draft.fits(entry.player, slot.position) ? 1000 : 0) + rating * leagueCore.fitMultiplier(slot.position, entry.player.positions), key = mask | 1 << index;
      if (score > (next.get(key)?.score ?? -1)) next.set(key, { score, picks: [...state.picks, [index, entry.id]] });
    });
    best = next;
  });
  const board = Array(11).fill(null), top = [...best.values()].reduce((a, b) => b.score > a.score ? b : a);
  for (const [index, id] of top.picks) board[index] = id;
  return board;
}
// XIs lock when the league starts, and reopen while the January window's signings are being placed.
const lineupsLocked = room => !room.game || (!!room.league && room.window?.stage !== 'arrange');
// January window: two players per manager from the room's filters, drawn from the best not already in play.
function januaryPlayers(room) {
  const game = room.game, count = 2 * game.managers.length, random = leagueCore.seeded((room.seed ^ 0x6a616e75) >>> 0);
  const taken = new Set([...game.pool.map(entry => entry.id), ...(room.league?.teams || []).filter(item => item.club).flatMap(item => item.squad.map(player => player.id))]);
  const best = candidate => Math.max(...candidate.seasons.map(season => draft.rating({ player: candidate.player, season }, game.config.mode)));
  const options = auction.candidates(players, game.config).filter(candidate => !taken.has(candidate.player.id))
    .sort((a, b) => best(b) - best(a) || a.player.id.localeCompare(b.player.id)).slice(0, Math.max(count * 6, 48));
  return auction.shuffle(options, random).slice(0, count).map(candidate => {
    const season = game.config.mode === 'season' ? candidate.seasons.slice().sort((a, b) => b.seasonRating - a.seasonRating)[0] : candidate.seasons[Math.floor(random() * candidate.seasons.length)];
    return { id: candidate.player.id, player: candidate.player, season, allocatedPosition: candidate.player.positions[0] };
  });
}
// The second halves of a substitutes-mode matchday, with the managers' half-time changes.
function startSecondHalf(room, now) {
  const view = room.live?.view || (room.matchView === 'pitch' ? 'pitch' : 'classic'), round = room.league.round;
  room.league = leagueCore.finishRound(room.league).league;
  room.live = { round, startsAt: now, endsAt: now + LIVE_MS[view] / 2, view, from: 48, to: 97, half: 2 };
}
function apply(room, uid, command, now) {
  if (room.expiresAt <= now) fail('This room has expired. Create a new room.', 404);
  const system = uid === null && command.type === 'tick';
  const me = system ? null : member(room, uid);
  if (command.requestId && room.seen.includes(`${uid}:${command.requestId}`)) return { room, changed: false };
  // An ended game is frozen: nothing settles and nobody can act, apart from heading to a rematch.
  if (room.ended) { if (system) return { room, changed: false }; fail('The host has ended this game.', 409); }
  if (command.playerId) command = { ...command, playerId: privateId(room, command.playerId) };
  const expired = resolve(room, now);
  const stale = command.roundId !== undefined && command.roundId !== (room.round?.id ?? null);
  if (stale && ['bid', 'withdraw', 'reveal', 'skip'].includes(command.type)) {
    if (expired) return { room, changed: true, error: 'That auction has ended. Your bid was not placed.' };
    fail('The next player has already appeared. Try again on the current player.', 409);
  }
  if (['bid', 'withdraw'].includes(command.type) && room.round?.status !== 'open') {
    if (expired) return { room, changed: true, error: 'That auction has ended. Your bid was not placed.' };
    fail('This player’s auction is already finished.', 409);
  }
  switch (command.type) {
    case 'tick':
      if (!system) member(room, uid);
      return { room, changed: expired };
    case 'ready':
      if (room.status !== 'lobby') fail('The auction has already started.', 409);
      me.ready = command.ready === true; break;
    case 'start': {
      host(room, uid);
      if (room.status !== 'lobby') fail('The auction has already started.', 409);
      if (room.members.length !== room.capacity || room.members.some(member => !member.ready)) fail('Wait for every manager to join and mark themselves ready.');
      room.members.forEach((member, index) => { member.managerId = `manager-${index + 1}`; });
      const config = { ...room.config, names: room.members.map(member => member.name) };
      const pool = auction.makePool(players, config, leagueCore.seeded(room.seed));
      if (pool.error) fail(pool.error);
      // Anyone who has not picked a kit gets the first free colour; kits never clash.
      for (const member of room.members) if (!member.kit) member.kit = Object.keys(draft.KITS).find(kit => !room.members.some(other => other.kit === kit));
      room.game = auction.createGame(config, pool.pool); room.status = 'draft';
      room.mystery = pickMystery(room);
      if (config.devMode) autoDraft(room);
      revealMystery(room);
      break;
    }
    case 'reveal': {
      host(room, uid);
      if (room.status !== 'draft' || room.round?.status === 'open') fail('Finish the current auction first.', 409);
      const result = auction.reveal(room.game, leagueCore.seeded((room.seed + (room.roundNumber + 1) * 7919) >>> 0));
      if (result.error) fail(result.error);
      room.game = result.game; room.roundNumber++;
      room.round = { id: room.roundNumber, playerId: room.game.currentId, returning: room.game.returning, status: 'open', revealedAt: now, opensAt: now + 1600,
        startedAt: null, deadline: null, offers: {}, withdrawn: [], bids: [], winnerId: null, price: null };
      break;
    }
    case 'bid': {
      if (now < room.round.opensAt) fail('Wait for the player to be revealed.', 409);
      if (!active(room).includes(me.managerId)) fail(blocked(room, me.managerId) || 'You are out of this auction.', 409);
      const amount = command.price, bid = leading(room);
      if (!Number.isInteger(amount) || amount < 0) fail('Bid in whole millions.');
      if (bid && bid[0] === me.managerId) fail('You already have the highest bid. Wait to be outbid.', 409);
      if (bid && amount <= bid[1]) fail('Your bid must beat the current highest bid.', 409);
      // A free signing is only for a manager with no money left once everyone else has backed out.
      if (amount === 0 && !(auction.budget(room.game, me.managerId) === 0 && active(room).length === 1)) fail('Bids start at £1m. You can only take a player for free when you have no money left and everyone else has backed out.');
      if (amount > auction.budget(room.game, me.managerId)) fail('That bid exceeds your remaining budget.');
      room.round.offers[me.managerId] = amount;
      room.round.bids = [...room.round.bids, { managerId: me.managerId, price: amount, at: now }].slice(-12);
      if (room.round.startedAt === null) { room.round.startedAt = now; room.round.deadline = now + 60000; }
      else {
        // Late-bid protection: every bid adds 10 seconds, and a bid in the final seconds always leaves at least 15 to answer it.
        const extended = room.round.deadline + 10000, floor = now + 15000;
        if (extended < floor) room.round.late = (room.round.late || 0) + 1;
        room.round.deadline = Math.max(extended, floor);
      }
      resolve(room, now); break;
    }
    case 'withdraw':
      if (now < room.round.opensAt) fail('Wait for the player to be revealed.', 409);
      if (!active(room).includes(me.managerId)) fail(blocked(room, me.managerId) || 'You have already backed out.', 409);
      if (leading(room)?.[0] === me.managerId) fail('You have the highest bid, so you are locked in.', 409);
      room.round.withdrawn.push(me.managerId); resolve(room, now); break;
    case 'skip':
      host(room, uid);
      if (room.round?.status !== 'open' || leading(room)) fail('A player with a live bid cannot be skipped.', 409);
      resolve(room, now, true); break;
    case 'place': {
      if (lineupsLocked(room)) fail('The starting XIs are locked for the league.', 409);
      const result = auction.place(room.game, me.managerId, command.playerId, command.slot);
      if (result.error) fail(result.error, 403);
      room.game = result.game; break;
    }
    case 'unplace':
      if (lineupsLocked(room)) fail('The starting XIs are locked for the league.', 409);
      if (!auction.purchases(room.game, me.managerId).some(sale => sale.playerId === command.playerId)) fail('You can only move your own players.', 403);
      room.game = auction.unplace(room.game, me.managerId, command.playerId); break;
    case 'formation': {
      // Free rooms: each manager picks a shape. Players move to the best-fitting spots in it.
      if (lineupsLocked(room)) fail('Formations are locked for the league.', 409);
      if (room.game.config.formation !== draft.FREE) fail('This room uses a fixed formation.');
      if (!draft.formations[command.formation]) fail('Choose a formation.');
      const manager = room.game.managers.find(manager => manager.id === me.managerId), current = draft.formationOf(room.game, manager);
      const board = draft.remap(manager.board.map(id => id ? room.game.pool.find(entry => entry.id === id) : null), current, command.formation).map(entry => entry?.id || null);
      room.game = { ...room.game, managers: room.game.managers.map(item => item.id === manager.id ? { ...item, formation: command.formation, board } : item) }; break;
    }
    case 'clearBoard': {
      if (lineupsLocked(room)) fail('The starting XIs are locked for the league.', 409);
      room.game = { ...room.game, managers: room.game.managers.map(manager => manager.id === me.managerId ? { ...manager, board: Array(11).fill(null) } : manager) }; break;
    }
    case 'autoPlace': {
      if (lineupsLocked(room)) fail('The starting XIs are locked for the league.', 409);
      const manager = room.game.managers.find(manager => manager.id === me.managerId);
      const squad = auction.purchases(room.game, me.managerId).map(sale => room.game.pool.find(entry => entry.id === sale.playerId));
      const board = bestBoard(room, squad, draft.formationOf(room.game, manager));
      room.game = { ...room.game, managers: room.game.managers.map(manager => manager.id === me.managerId ? { ...manager, board } : manager) }; break;
    }
    case 'startLeague': {
      host(room, uid);
      if (!room.game || room.status !== 'complete') fail('Finish the auction before starting the league.', 409);
      if (room.league) fail('The league has already started.', 409);
      const result = leagueCore.create(room.game, (room.seed ^ 0x52ff8844) >>> 0, { clubs: clubsFor(room), europe: europeFor(room) });
      if (result.error) fail(result.error);
      room.league = result.league; break;
    }
    case 'playRound':
    case 'finishLeague': {
      host(room, uid);
      const event = room.league && leagueCore.nextEvent(room.league);
      if (!event) fail('There is nothing left to play.', 409);
      if (room.live && room.live.endsAt > now) fail('Wait for the matchday in play to finish.', 409);
      if (room.league.pending) fail('Kick off the second half first.', 409);
      if (room.window && room.window.stage !== 'done') fail('Finish the January transfer window first.', 409);
      if (event === 'window') fail('Open the January transfer window first.', 409);
      if (command.type === 'finishLeague') {
        // Everything instant, stopping at the January window if it is still to come.
        room.live = null;
        for (let next = leagueCore.nextEvent(room.league); next && next !== 'window'; next = leagueCore.nextEvent(room.league)) room.league = leagueCore.advance(room.league).league;
        break;
      }
      // Only games between managers play live; the rest are instant.
      // FA Cup and Champions League games always use the classic view; league matchdays follow the host's choice.
      const derby = leagueCore.eventHasDerby(room.league), view = room.matchView === 'pitch' && event === 'league' ? 'pitch' : 'classic';
      if (event === 'cup') {
        // Ties with a manager in them play live: through extra time when one is level, then any shoot-out kick by kick.
        const cupRound = room.league.cup.round;
        room.league = leagueCore.playCupRound(room.league).league;
        const ties = room.league.cup.rounds[cupRound].ties.filter(tie => leagueCore.managerTie(room.league, tie));
        const to = ties.some(tie => tie.result.extraTime) ? 127 : 97, kicks = Math.max(0, ...ties.map(tie => tie.result.penalties?.kicks.length || 0));
        const pensMs = kicks ? PEN_INTRO_MS + kicks * PEN_KICK_MS : 0;
        room.live = derby ? { cup: true, cupRound, round: room.league.round, startsAt: now, endsAt: now + Math.round(LIVE_MS[view] * to / 97) + pensMs, view, from: 0, to, ...(pensMs ? { pensMs } : {}) } : null;
        break;
      }
      if (event === 'europe') {
        const step = room.league.europe.step;
        room.league = leagueCore.playEuroNight(room.league).league;
        const games = leagueCore.euroTonight(room.league.europe, step).filter(match => [match.homeId, match.awayId].some(id => room.league.teams.some(team => team.id === id && !team.club)));
        const to = games.some(match => match.result.extraTime) ? 127 : 97, kicks = Math.max(0, ...games.map(match => match.result.penalties?.kicks.length || 0));
        const pensMs = kicks ? PEN_INTRO_MS + kicks * PEN_KICK_MS : 0;
        room.live = derby ? { europe: true, step, round: room.league.round, startsAt: now, endsAt: now + Math.round(LIVE_MS[view] * to / 97) + pensMs, view, from: 0, to, ...(pensMs ? { pensMs } : {}) } : null;
        break;
      }
      if (command.type === 'playRound' && derby && room.league.subs) {
        // Substitutes mode: play the first half, then stop for half-time changes.
        room.league = leagueCore.startRound(room.league).league;
        room.live = { round: room.league.round, startsAt: now, endsAt: now + LIVE_MS[view] / 2, view, from: 0, to: 48, half: 1 };
        break;
      }
      room.live = derby ? { round: room.league.round, startsAt: now, endsAt: now + LIVE_MS[view], view, from: 0, to: 97 } : null;
      room.league = leagueCore.playRound(room.league).league;
      break;
    }
    case 'openWindow': {
      host(room, uid);
      if (!room.league || leagueCore.nextEvent(room.league) !== 'window' || room.window) fail('The January window is not open yet.', 409);
      if (room.live && room.live.endsAt > now) fail('Wait for the matchday in play to finish.', 409);
      room.game = auction.addJanuary(room.game, januaryPlayers(room));
      room.status = 'draft'; room.round = null; room.window = { stage: 'auction', openedAt: now };
      break;
    }
    case 'closeWindow': {
      host(room, uid);
      if (room.window?.stage !== 'arrange') fail('Finish the window auction first.', 409);
      const short = room.game.managers.filter(manager => manager.board.filter(Boolean).length !== 11);
      if (short.length) fail(`Every XI needs 11 players: ${short.map(manager => manager.name).join(', ')}.`);
      room.league = leagueCore.applyWindow(room.league, room.game, Object.fromEntries(room.game.managers.map(manager => [manager.id, manager.board.slice()]))).league;
      room.window = { ...room.window, stage: 'done' };
      break;
    }
    case 'kit': {
      if (!draft.KITS[command.kit]) fail('Choose a kit colour.');
      if (me.kit) fail('Your kit colour is locked in.', 409);
      if (room.members.some(member => member.kit === command.kit)) fail('Another manager already wears that colour.', 409);
      me.kit = command.kit;
      break;
    }
    case 'substitute':
    case 'swapHalf':
    case 'undoSub':
    case 'readyHalf': {
      const pending = room.league?.pending;
      if (!pending) fail('Substitutions are made at half-time.', 409);
      if (room.live && room.live.endsAt > now) fail('Wait for half-time.', 409);
      const fixture = room.league.fixtures.find(item => pending.firstHalf[item.id] && (item.homeId === me.managerId || item.awayId === me.managerId));
      if (!fixture) fail('You are not playing in a live match this matchday.', 409);
      const side = fixture.homeId === me.managerId ? 'home' : 'away', snapshot = room.league.teams.find(item => item.id === me.managerId);
      pending.changes[fixture.id] = pending.changes[fixture.id] || { home: [], away: [] };
      const mine = pending.changes[fixture.id][side];
      if (command.type === 'readyHalf') {
        pending.ready[me.managerId] = command.ready === true;
        // Once every manager playing is ready, the second half starts without waiting for the host.
        const playing = room.league.fixtures.filter(item => pending.firstHalf[item.id]).flatMap(item => [item.homeId, item.awayId]).filter(id => room.game.managers.some(manager => manager.id === id));
        if (playing.every(id => pending.ready[id])) startSecondHalf(room, now);
        break;
      }
      if (command.type === 'undoSub') { if (!mine.length) fail('There is no change to undo.'); mine.pop(); pending.ready[me.managerId] = false; break; }
      const onPitch = leagueCore.lineupAfter(snapshot, mine);
      if (command.type === 'swapHalf') {
        if (!Array.isArray(command.swap) || command.swap.length !== 2 || command.swap[0] === command.swap[1] || !command.swap.every(id => onPitch.some(player => player.id === id))) fail('Choose two players on the pitch to swap.');
        mine.push({ swap: [command.swap[0], command.swap[1]] }); pending.ready[me.managerId] = false; break;
      }
      if (mine.filter(change => change.on).length >= 5) fail('You have made all five substitutions.', 409);
      if (!onPitch.some(player => player.id === command.off)) fail('Choose a player who is on the pitch.');
      if (!snapshot.bench?.some(player => player.id === command.on) || mine.some(change => change.on === command.on)) fail('Choose a substitute from your bench.');
      mine.push({ off: command.off, on: command.on }); pending.ready[me.managerId] = false; break;
    }
    case 'secondHalf': {
      host(room, uid);
      if (!room.league?.pending) fail('There is no half-time to finish.', 409);
      if (room.live && room.live.endsAt > now) fail('Wait for half-time.', 409);
      startSecondHalf(room, now);
      break;
    }
    case 'skipToDerby': {
      host(room, uid);
      if (room.league?.pending) fail('Kick off the second half first.', 409);
      if (!room.league || !leagueCore.nextEvent(room.league)) fail('There is nothing left to play.', 409);
      if (room.live && room.live.endsAt > now) fail('Wait for the matchday in play to finish.', 409);
      if (room.window && room.window.stage !== 'done') fail('Finish the January transfer window first.', 409);
      if (leagueCore.eventHasDerby(room.league)) fail('The next game is a manager match. Play it live.', 409);
      room.live = null;
      for (let next = leagueCore.nextEvent(room.league); next && next !== 'window' && !leagueCore.eventHasDerby(room.league); next = leagueCore.nextEvent(room.league)) room.league = leagueCore.advance(room.league).league;
      break;
    }
    case 'matchView':
      host(room, uid);
      if (!['classic', 'pitch'].includes(command.view)) fail('Choose a match view.');
      room.matchView = command.view; break;
    case 'ratings':
      host(room, uid);
      room.showRatings = command.show === true; break;
    case 'settings': {
      host(room, uid);
      if (room.status !== 'lobby') fail('The rules are locked once the auction starts.', 409);
      const capacity = command.capacity;
      if (Number.isInteger(capacity) && capacity < room.members.length) fail(`${room.members.length} managers have joined. Remove someone before lowering the number.`);
      room.config = settings(command.config || {}, capacity); room.capacity = capacity;
      // New rules need everyone to agree again.
      room.members.forEach(member => { member.ready = false; }); break;
    }
    case 'kick':
      host(room, uid);
      if (room.status !== 'lobby' || command.managerId === me.managerId) fail('Only another manager in the lobby can be removed.');
      room.members = room.members.filter(member => member.managerId !== command.managerId); break;
    case 'endGame': {
      // The host can end the game at any point: in the lobby, mid-auction or mid-season.
      host(room, uid);
      room.ended = { at: now, by: me.name, status: room.status };
      room.round = null; room.live = null;
      break;
    }
    case 'transferHost': {
      host(room, uid);
      const next = room.members.find(member => member.managerId === command.managerId);
      if (!next) fail('Choose a manager in the room.');
      room.hostUid = next.uid; break;
    }
    default: fail('Unknown room action.');
  }
  if (command.requestId) room.seen = [...room.seen, `${uid}:${command.requestId}`].slice(-100);
  return { room, changed: true };
}
const finished = room => !!room.ended || (!!room.league && leagueCore.nextEvent(room.league) === null);
// Point a finished room at its rematch. The first rematch wins; later callers join it.
function linkNext(room, uid, next) {
  member(room, uid);
  if (!finished(room)) fail('Finish the league before starting a new game.', 409);
  if (room.next) return { room, changed: false };
  room.next = next; return { room, changed: true };
}
function entryView(room, entry) {
  const hidden = publicId(room, entry.id);
  if (hidden !== entry.id) return { id: hidden, mystery: true, player: { id: hidden, name: 'Mystery player', positions: entry.player.positions, nationality: null, peakRating: null }, season: { season: '', clubId: null, seasonRating: null }, club: null };
  return { id: entry.id, player: { id: entry.id, name: entry.player.name, positions: entry.player.positions, nationality: entry.player.nationality, peakRating: entry.player.peakRating },
    season: entry.season, club: clubMap.get(entry.season.clubId), ...(entry.january ? { january: true } : {}) };
}
function view(room, uid) {
  const me = member(room, uid);
  const round = room.round && { ...room.round, leader: leading(room) ? { managerId: leading(room)[0], price: leading(room)[1] } : null, active: active(room) };
  if (round) { delete round.offers; round.playerId = publicId(room, round.playerId); }
  const skipped = room.game?.skipped || [];
  const known = room.game ? new Set([...room.game.sales.map(sale => sale.playerId), ...skipped, ...(room.round ? [room.round.playerId] : [])]) : new Set();
  // Only already revealed identities leave the server; unseen players stay private.
  const game = room.game && { config: room.game.config, managers: room.game.managers.map(manager => ({ ...manager, board: manager.board.map(id => publicId(room, id)) })), sales: room.game.sales.map(sale => ({ ...sale, playerId: publicId(room, sale.playerId) })), phase: room.game.phase,
    pool: room.game.pool.filter(entry => known.has(entry.id)).map(entry => entryView(room, entry)), skipped: skipped.map(id => publicId(room, id)),
    unseenCount: room.game.remaining.filter(id => !skipped.includes(id) && !(room.game.phase === 'revealed' && id === room.game.currentId)).length,
    remainingCount: room.game.remaining.length, totalPlayers: room.game.pool.length };
  // Planned Premier League results stay on the server until each matchday is played.
  const league = room.league && { round: room.league.round, teams: room.league.teams, fixtures: room.league.fixtures, engineVersion: room.league.engineVersion, competition: room.league.competition || 'friends', nextDerby: leagueCore.nextDerbyRound(room.league), subs: !!room.league.subs, pending: room.league.pending || null,
    form: !!room.league.form, cup: room.league.cup || null, europe: room.league.europe || null, window: room.league.window ? { after: room.league.window.after, done: room.league.window.done } : null, nextEvent: leagueCore.nextEvent(room.league) };
  return { id: room.id, code: room.code, capacity: room.capacity, config: room.config, status: room.status, ended: room.ended || null, revision: room.revision, expiresAt: room.expiresAt,
    isHost: room.hostUid === uid, me: me.managerId, preview: room.config.competition === 'premier' && room.game && !room.league ? premierClubs(room.game).map(club => ({ name: club.name, strength: club.strength })) : null, showRatings: room.showRatings !== false, finished: finished(room), next: room.next || null, live: room.live || null, matchView: room.matchView === 'pitch' ? 'pitch' : 'classic',
    keepers: room.game ? room.game.managers.filter(manager => hasKeeper(room, manager.id)).map(manager => manager.id) : [], members: room.members.map(member => ({ managerId: member.managerId, name: member.name, ready: member.ready, isHost: member.uid === room.hostUid, kit: member.kit || null })), window: room.window || null, game, round, league,
    mystery: room.mystery ? { total: room.mystery.ids.length, revealed: room.mystery.revealed, players: room.mystery.revealed ? room.mystery.ids.map(id => room.game.sales.find(sale => sale.playerId === id)).filter(Boolean) : [] } : null };
}
module.exports = { FIELD, premierClubs, RoomError, create, pack, unpack, join, apply, view, resolve, leading, finished, linkNext, seasons, players };
