(() => {
  'use strict';
  const $ = selector => document.querySelector(selector);
  const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
  const money = price => price >= 1000 ? `£${+(price / 1000).toFixed(3)}bn` : `£${price}m`;
  const sound = globalThis.TouchlineSound;
  const lines = { GK: 'gk', CB: 'def', LB: 'def', RB: 'def', LWB: 'def', RWB: 'def', CDM: 'mid', CM: 'mid', CAM: 'mid', LM: 'mid', RM: 'mid', LW: 'att', RW: 'att', ST: 'att' };
  const line = position => lines[position] || 'mid';
  const positions = list => `<span class="pos-list">${list.map(position => `<span class="pos pos-${line(position)}">${esc(position)}</span>`).join('')}</span>`;
  const storage = { get(key) { try { return localStorage.getItem(`touchline-online-${key}`); } catch { return null; } }, set(key, value) { try { value === null ? localStorage.removeItem(`touchline-online-${key}`) : localStorage.setItem(`touchline-online-${key}`, value); } catch {} } };
  let endArmed = false, squadFilter = 'all', halfSelected = null, selectedOff = null, selectedOn = null, allFixtures = false, resumable = null, rulesDraft = null, rulesTimer = null, rulesState = '', rulesSaving = false, room = null, socket = null, connected = false, busy = false, retry = 0, reconnectTimer = null, screen = 'home', tab = 'auction', teamId = null, selectedSlot = null, drag = null, suppressClick = false, liveKey = null, shownMinute = -1, liveGoals = 0, summaryPending = false, watchFixture = null, frame = null, timelines = new Map(), bidText = '', offset = 0, seasons = [], revealDrawn = null;
  let showRatings = true;
  let fullStats = false;
  const clock = () => Date.now() + offset;
  const memberName = id => room?.members.find(member => member.managerId === id)?.name || 'Manager';
  const anyTeam = id => room?.league?.teams.find(team => team.id === id) || room?.league?.europe?.teams.find(team => team.id === id && team.club);
  const teamName = id => anyTeam(id)?.name || memberName(id);
  // Kits: managers' locked colours, clubs' own. A club changes to an alternate kit if it would clash.
  const kitHex = id => { const member = room?.members.find(item => item.managerId === id); if (member?.kit) return DraftCore.KITS[member.kit]?.hex || '#94a3b8'; return anyTeam(id)?.kit || '#94a3b8'; };
  const kitDot = id => `<i class="kit-dot" style="background:${kitHex(id)}"></i>`;
  function fixtureKits(fixture) {
    const teamOf = anyTeam;
    let home = kitHex(fixture.homeId), away = kitHex(fixture.awayId);
    if (DraftCore.clash(home, away)) {
      if (teamOf(fixture.awayId)?.club) away = [...(teamOf(fixture.awayId).alternates || []), '#f5f5f5', '#1b1b1b'].find(colour => !DraftCore.clash(colour, home));
      else if (teamOf(fixture.homeId)?.club) home = [...(teamOf(fixture.homeId).alternates || []), '#f5f5f5', '#1b1b1b'].find(colour => !DraftCore.clash(colour, away));
    }
    const keepers = ['#2e7d32', '#fdd835', '#00bcd4', '#ff6f00', '#f5f5f5', '#1b1b1b', '#9c27b0'].filter(colour => !DraftCore.clash(colour, home) && !DraftCore.clash(colour, away));
    return { home, away, homeKeeper: keepers[0] || '#2e7d32', awayKeeper: keepers[1] || keepers[0] || '#fdd835' };
  }
  const premier = () => room?.league?.competition === 'premier' || room?.config?.competition === 'premier';
  const isManager = id => !!room?.game?.managers.some(manager => manager.id === id);
  const entry = id => room?.game?.pool.find(player => player.id === id);
  const rating = player => DraftCore.rating(player, room.game.config.mode);
  const myBudget = () => room?.game ? AuctionCore.budget(room.game, room.me) : 1000;
  const squadSize = () => DraftCore.squadSize(room?.game?.config || room?.config);
  const myFull = () => room?.game && AuctionCore.purchases(room.game, room.me).length >= squadSize();
  const disabled = value => value ? 'disabled' : '';
  const wheel = spinning => `<div class="mystery-wheel" role="img" aria-label="Mystery player wheel. Identities stay hidden until the spin ends."><div class="wheel-disc ${spinning ? 'spinner' : ''}"></div><span class="wheel-arrow"></span><span class="wheel-centre">?</span></div>`;
  let toastTimer;
  function toast(message) { $('#toast').textContent = message; $('#toast').classList.add('visible'); clearTimeout(toastTimer); toastTimer = setTimeout(() => $('#toast').classList.remove('visible'), 4500); }
  // A new version went live: refresh once nothing is in play (the room is rejoined automatically).
  const ownBuild = document.querySelector('meta[name="touchline-build"]')?.content || null;
  let newBuild = null;
  function checkBuild(build) {
    if (build && ownBuild && build !== ownBuild) newBuild = build;
    if (!newBuild) return;
    // Only once per version, so a page and server that disagree can never reload in a loop.
    try { if (sessionStorage.getItem('touchline-reloaded-for') === newBuild) return; } catch { return; }
    if (busy || liveNow() || drag || document.activeElement?.matches?.('input,select,textarea')) { setTimeout(() => checkBuild(), 5000); return; }
    try { sessionStorage.setItem('touchline-reloaded-for', newBuild); } catch {}
    location.reload();
  }
  async function api(url, body) {
    const started = Date.now();
    const response = await fetch(url, { method: body === undefined ? 'GET' : 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    let data;
    try { data = await response.json(); } catch { throw new Error('Could not reach the game server. Please try again.'); }
    if (data.serverTime) offset = data.serverTime - (started + Date.now()) / 2;
    if (data.room) accept(data.room);
    checkBuild(data.build);
    if (!response.ok) { const error = new Error(data.error || 'Request failed.'); error.status = response.status; throw error; }
    return data;
  }
  function connection() {
    $('#connection').textContent = room ? (connected ? '● Live' : '● Reconnecting…') : 'Online rooms';
    $('#connection').classList.toggle('live', connected);
  }
  function accept(next) {
    if (room?.id === next.id && next.revision < room.revision) return;
    const previous = room?.id === next.id ? room : null;
    const newRound = room?.round?.id !== next.round?.id;
    const first = room?.id !== next.id;
    const leaderMoved = newRound || previous?.round?.leader?.price !== next.round?.leader?.price;
    room = next; storage.set('room', room.id); resumable = null;
    try { sessionStorage.setItem('touchline-online-tab-room', room.id); } catch {}
    if (newRound) revealDrawn = null;
    // Keep the bid box one million above the highest bid, unless a higher bid is already typed.
    showRatings = next.showRatings !== false;
    if (leaderMoved) { const min = minBid(next); if (newRound || !(Number(bidText) >= min)) bidText = String(min); }
    if (previous) cue(previous.round, next.round);
    if (previous && !previous.next && next.next && next.finished) setTimeout(followNext, 0);
    if (first) { teamId = room.me; selectedSlot = null; tab = room.status === 'complete' ? 'league' : 'auction'; history.replaceState(null, '', `/?code=${room.code}`); }
    if (room.status === 'complete' && (newRound || previous?.status === 'lobby')) tab = 'league';
    if (previous && !previous.window && next.window) tab = 'auction';
    if (previous?.window?.stage === 'auction' && next.window?.stage === 'arrange') tab = 'teams';
    if (previous?.window?.stage === 'arrange' && next.window?.stage === 'done') tab = 'league';
    if (previous && next.league && (!previous.league || previous.league.round !== next.league.round)) tab = 'league';
    if (room.finished && (first || !previous?.finished)) { if (liveNow()) { summaryPending = true; tab = 'league'; } else tab = 'summary'; }
    render();
  }
  // Bids start at £1m. £0 only works for a manager with no money left, once everyone else is out.
  function minBid(state) {
    if (state?.round?.leader) return state.round.leader.price + 1;
    return state?.game && AuctionCore.budget(state.game, state.me) === 0 ? 0 : 1;
  }
  function blockedReason(managerId, keeper) {
    if (AuctionCore.purchases(room.game, managerId).length >= squadSize()) return 'Your squad is full';
    return keeper ? (DraftCore.keepersNeeded(room.game.config) === 1 ? 'You already have a goalkeeper' : 'You already have two goalkeepers') : 'Your last spots are saved for goalkeepers';
  }
  function cue(before, after) {
    if (before && after && before.id === after.id && (after.late || 0) > (before.late || 0)) toast('Late bid! The clock goes back to 15 seconds.');
    if (!after) return;
    if (before?.id !== after.id) { if (after.status === 'open' && clock() < after.opensAt) sound.spin(Math.max(.3, (after.opensAt - clock()) / 1000)); return; }
    const last = after.bids.at(-1), prior = before.bids.at(-1);
    if (last && (!prior || last.at !== prior.at || last.managerId !== prior.managerId || last.price !== prior.price)) sound.bid(last.managerId === room.me);
    if (before.status === 'open' && after.status === 'sold') sound.sold(after.winnerId === room.me);
  }
  function connect() {
    clearTimeout(reconnectTimer);
    if (!room) return;
    if (socket) { socket.onclose = null; socket.close(); }
    const id = room.id;
    socket = new WebSocket(`${location.protocol === 'https:' ? 'wss:' : 'ws:'}//${location.host}/live?roomId=${encodeURIComponent(id)}`);
    socket.onopen = () => { if (room?.id !== id) return; connected = true; retry = 0; connection(); render(); };
    socket.onmessage = event => { try { const message = JSON.parse(event.data); if (message.type === 'state' && room?.id === id) { offset = message.serverTime - Date.now(); accept(message.room); checkBuild(message.build); } } catch { toast('A live update could not be read. Reconnect to refresh.'); } };
    socket.onclose = event => {
      if (room?.id !== id) return;
      connected = false; connection(); render();
      if (event.code === 1008) { toast(event.reason || 'Room no longer available.'); return; }
      reconnectTimer = setTimeout(async () => { try { await api(`/api/room/${id}`); connect(); } catch (error) { toast(error.message); if (error.status === 403 || error.status === 404) return; connect(); } }, Math.min(1000 * 2 ** retry++, 15000));
    };
  }
  async function action(type, details = {}) {
    if (busy || !connected) return;
    busy = true; render();
    try { await api('/api/action', { roomId: room.id, command: { type, requestId: crypto.randomUUID(), ...(['bid', 'withdraw', 'skip', 'reveal'].includes(type) ? { roundId: room.round?.id ?? null } : {}), ...details } }); }
    catch (error) { toast(error.message); }
    finally { busy = false; render(); }
  }
  function rules(config) { return `<div class="rules stack">${config.devMode ? '<p class="pill green">Dev mode · the auction is skipped and XIs are picked automatically</p>' : ''}${[config.subs && 'Substitutes', config.form && 'Player form', config.cup && 'FA Cup', config.europe && 'Champions League', config.chemistry && 'Chemistry', config.january && 'January window'].filter(Boolean).length ? `<div class="row"><span>Extras</span><strong>${[config.subs && 'Substitutes', config.form && 'Player form', config.cup && 'FA Cup', config.europe && 'Champions League', config.chemistry && 'Chemistry', config.january && 'January window'].filter(Boolean).join(' · ')}</strong></div>` : ''}<div class="row"><span>Seasons</span><strong>${esc(config.seasonFrom)} – ${esc(config.seasonTo)}</strong></div><div class="row"><span>${config.mode === 'peak' ? 'Peak overall' : 'Season'} rating</span><strong>${config.ratingMin} – ${config.ratingMax}</strong></div><div class="row"><span>League</span><strong>${config.competition === 'premier' ? 'Premier League · 20 teams' : 'Just us · home & away'}</strong></div><div class="row"><span>Formation</span><strong>${config.formation === DraftCore.FREE ? 'Free · each manager picks' : esc(config.formation)}</strong></div><p>£1bn each · ${config.subs ? '16 players each (XI + 5 subs)' : '11 players each'} · bids from £1m in whole millions · 60 seconds from the first bid · +10 seconds per new bid, and a late bid always leaves at least 15 · the highest bidder is locked in. The host can change these in the lobby. They lock when the auction starts.</p></div>`; }
  function home() {
    const code = new URLSearchParams(location.search).get('code') || '';
    return `<div class="hero"><div class="eyebrow">A room. A budget. Your best XI.</div><h1 class="gap-top">Build your team.<br>Beat your mates.</h1><p>A live football auction, straight from your phone. Draft legends, outbid your friends, then play a league together.</p></div>${resumable ? `<section class="panel resume-card"><div><div class="eyebrow">Continue where you left off</div><h2>Room ${esc(resumable.code)}</h2><p>${esc(resumable.label)}</p></div><div class="actions"><button class="primary" data-do="resume" ${disabled(busy)}>Rejoin room →</button><button class="quiet" data-do="forget">Forget it</button></div></section>` : ''}<div class="grid home-panels"><section class="panel stack"><div class="eyebrow">You set the rules</div><h2>Host an auction</h2><p>Choose your player pool, share a four-digit code and get everyone ready.</p><button class="primary" data-do="setup">Create room →</button></section><form id="join-form" class="panel stack"><div class="eyebrow">Got an invite?</div><h2>Join your friends</h2><div class="field"><label for="join-name">Your manager name</label><input id="join-name" name="name" maxlength="24" required autocomplete="nickname" value="${esc(storage.get('name') || '')}" placeholder="e.g. Alex"></div><div class="field"><label for="join-code">Room code</label><input class="code-input" id="join-code" name="code" inputmode="numeric" pattern="[0-9]{4}" maxlength="4" required value="${esc(/^\d{4}$/.test(code) ? code : '')}" placeholder="0000" autocomplete="off"></div><button class="primary" ${disabled(busy)}>Join room →</button></form><p class="wide hint">Each manager needs their own browser or device. Already playing? Use the same browser to rejoin with your saved team. <a href="/offline.html">Play the local version</a>.</p></div>`;
  }
  // The same rule controls create a room and, for the host, edit it in the lobby.
  function ruleFields(values, minimum = 2) {
    const from = Math.max(0, seasons.indexOf(values.seasonFrom)), to = Math.max(0, seasons.indexOf(values.seasonTo));
    return `<div class="grid"><div class="field"><label for="capacity">Number of managers</label><select id="capacity" name="capacity">${Array.from({ length: 7 }, (_, i) => i + 2).map(count => `<option value="${count}" ${count === values.capacity ? 'selected' : ''} ${count < minimum ? 'disabled' : ''}>${count} managers · ${count * (values.subs ? 16 : 11)} players</option>`).join('')}</select></div><div class="field"><label for="formation">Starting formation</label><select id="formation" name="formation">${[DraftCore.FREE, ...Object.keys(DraftCore.formations)].map(value => `<option value="${esc(value)}" ${value === values.formation ? 'selected' : ''}>${value === DraftCore.FREE ? 'Free (each manager picks)' : esc(value)}</option>`).join('')}</select></div><div class="field"><label for="competition">League format</label><select id="competition" name="competition"><option value="friends" ${values.competition !== 'premier' ? 'selected' : ''}>Just us · home &amp; away</option><option value="premier" ${values.competition === 'premier' ? 'selected' : ''}>Premier League · 20 teams with 38-0's clubs</option></select></div><div class="field"><label for="mode">Rating type</label><select id="mode" name="mode"><option value="peak" ${values.mode === 'peak' ? 'selected' : ''}>Peak overall rating</option><option value="season" ${values.mode === 'season' ? 'selected' : ''}>Rating in the selected season</option></select></div></div><div class="slider-grid"><div class="sliders"><div class="row"><span class="label">Season range</span><strong id="season-label">${esc(seasons[from])} – ${esc(seasons[to])}</strong></div><div class="range-pair"><label>From<input id="season-from" type="range" name="seasonFrom" min="0" max="${seasons.length - 1}" value="${from}"></label><label>To<input id="season-to" type="range" name="seasonTo" min="0" max="${seasons.length - 1}" value="${to}"></label></div></div><div class="sliders"><div class="row"><span class="label">Rating range</span><strong id="rating-label">${values.ratingMin} – ${values.ratingMax}</strong></div><div class="range-pair"><label>Minimum<input id="rating-min" type="range" name="ratingMin" min="40" max="95" value="${values.ratingMin}"></label><label>Maximum<input id="rating-max" type="range" name="ratingMax" min="40" max="95" value="${values.ratingMax}"></label></div></div></div><label class="check"><input type="checkbox" name="form" ${values.form ? 'checked' : ''}><span><strong>Player form</strong> · each player's last five games give them a form score from 3 to 10. Good form lifts their rating, poor form lowers it, so you'll know who to drop or sub off.</span></label><label class="check"><input type="checkbox" name="cup" ${values.cup ? 'checked' : ''}><span><strong>FA Cup</strong> · a knockout cup drawn alongside the league, played between matchdays. One game per tie, then extra time and penalties. In the Premier League, the top clubs join the draw.</span></label><label class="check"><input type="checkbox" name="chemistry" ${values.chemistry ? 'checked' : ''}><span><strong>Chemistry</strong> · players next to each other link up: green for the same club and country, amber for one of them, red for neither. Better links give each player a small rating boost (up to +1.5).</span></label><label class="check"><input type="checkbox" name="europe" ${values.europe ? 'checked' : ''}><span><strong>Champions League</strong> · 38-0's European Nights: every manager joins 36 of Europe's best (Real Madrid, Bayern, Barcelona…) for an eight-game league phase, then two-legged knockouts and a final, played alongside the league.</span></label><label class="check"><input type="checkbox" name="january" ${values.january ? 'checked' : ''}><span><strong>January transfer window</strong> · at the halfway point, two new players per manager go up for auction. No squad limit: spend your savings and sign them all if you can.</span></label><label class="check"><input type="checkbox" name="subs" ${values.subs ? 'checked' : ''}><span><strong>Substitutes</strong> · buy 16 players each: your XI plus 5 random outfield substitutes. Starters lose stamina in the first half; at half-time, move players around and make up to five changes.</span></label><label class="check"><input type="checkbox" name="devMode" ${values.devMode ? 'checked' : ''}><span><strong>Dev mode</strong> · skip the auction. Every manager gets a full XI in the right positions, so you can go straight to the league.</span></label>`;
  }
  const readRules = form => { const data = new FormData(form); return { capacity: +data.get('capacity'), formation: data.get('formation'), mode: data.get('mode'), seasonFrom: seasons[+data.get('seasonFrom')], seasonTo: seasons[+data.get('seasonTo')], ratingMin: +data.get('ratingMin'), ratingMax: +data.get('ratingMax'), devMode: data.get('devMode') === 'on', subs: data.get('subs') === 'on', form: data.get('form') === 'on', cup: data.get('cup') === 'on', europe: data.get('europe') === 'on', chemistry: data.get('chemistry') === 'on', january: data.get('january') === 'on', competition: data.get('competition') === 'premier' ? 'premier' : 'friends' }; };
  const ruleKeys = ['capacity', 'formation', 'mode', 'seasonFrom', 'seasonTo', 'ratingMin', 'ratingMax', 'devMode', 'subs', 'form', 'cup', 'europe', 'chemistry', 'january', 'competition'];
  const savedRules = () => ({ capacity: room.capacity, ...room.config, devMode: room.config.devMode === true, subs: room.config.subs === true, form: room.config.form === true, cup: room.config.cup === true, europe: room.config.europe === true, chemistry: room.config.chemistry === true, january: room.config.january === true, competition: room.config.competition === 'premier' ? 'premier' : 'friends' });
  const matchesRoom = values => ruleKeys.every(key => values[key] === savedRules()[key]);
  function lobbyRules() {
    if (!room.isHost) return rules(room.config);
    const values = rulesDraft || savedRules();
    return `<form id="rules-form" class="stack rules-form"><div class="row"><h2>Room rules</h2><span id="rules-state" class="pill ${rulesState === 'saved' ? 'green' : ''}" ${rulesState ? '' : 'hidden'}>${rulesLabel()}</span></div>${ruleFields(values, room.members.length)}<p class="hint">£1bn each · 11 players each · bids from £1m · 60 seconds from the first bid, +10 per bid. Changes save automatically and everyone readies up again.</p></form>`;
  }
  const rulesLabel = () => ({ pending: 'Saving…', saving: 'Saving…', saved: 'Saved ✓', error: 'Not saved' }[rulesState] || '');
  function showRulesState() { const pill = $('#rules-state'); if (!pill) return; pill.hidden = !rulesState; pill.textContent = rulesLabel(); pill.classList.toggle('green', rulesState === 'saved'); }
  // Host rule changes save themselves shortly after the last edit, so what the lobby shows is always what the room plays.
  function queueRules() {
    const form = $('#rules-form'); if (!form) return;
    rulesDraft = readRules(form); rulesState = 'pending'; showRulesState();
    clearTimeout(rulesTimer); rulesTimer = setTimeout(saveRules, 450);
  }
  async function saveRules() {
    if (!rulesDraft || !room || room.status !== 'lobby') { rulesDraft = null; return; }
    if (rulesSaving) { clearTimeout(rulesTimer); rulesTimer = setTimeout(saveRules, 250); return; }
    if (matchesRoom(rulesDraft)) { rulesDraft = null; rulesState = 'saved'; showRulesState(); return; }
    const sent = rulesDraft, { capacity, ...config } = sent; rulesSaving = true; rulesState = 'saving'; showRulesState();
    try {
      await api('/api/action', { roomId: room.id, command: { type: 'settings', requestId: crypto.randomUUID(), capacity, config } });
      rulesState = 'saved';
    } catch (error) { toast(error.message); rulesState = 'error'; if (rulesDraft === sent) rulesDraft = null; }
    finally {
      rulesSaving = false;
      if (rulesDraft === sent) { rulesDraft = null; render(); }
      else showRulesState();
    }
  }
  function setup() {
    return `<div class="settings stack"><div class="row"><div><div class="eyebrow">Before kick-off</div><h1 class="gap-top">Your auction rules</h1></div><button class="quiet" data-do="home">Back</button></div><form id="create-form" class="panel stack"><div class="field"><label for="host-name">Your manager name</label><input id="host-name" name="name" maxlength="24" required autocomplete="nickname" value="${esc(storage.get('name') || '')}" placeholder="e.g. Alex"></div>${ruleFields({ capacity: 2, competition: 'friends', formation: Object.keys(DraftCore.formations)[0], mode: 'peak', seasonFrom: seasons[0], seasonTo: seasons.at(-1), ratingMin: 40, ratingMax: 95 })}<p class="hint">The server selects a hidden, balanced pool with enough players for the chosen formation, including one goalkeeper per manager. These rules stay fixed for the game.</p><button class="primary" ${disabled(busy)}>Create room & get your code →</button></form></div>`;
  }
  function kitPicker() {
    const mine = room.members.find(member => member.managerId === room.me)?.kit;
    if (mine) return `<p class="hint">Your kit: <i class="kit-dot" style="background:${DraftCore.KITS[mine].hex}"></i><strong>${DraftCore.KITS[mine].name}</strong> · locked in</p>`;
    const taken = new Set(room.members.map(member => member.kit).filter(Boolean));
    return `<div class="kit-picker"><div class="hint">Pick your kit colour. Once chosen it's locked, and nobody else can wear it.</div><div class="kit-options">${Object.entries(DraftCore.KITS).map(([id, kit]) => `<button class="kit-option" data-do="pick-kit" data-id="${id}" style="background:${kit.hex};color:${DraftCore.textOn(kit.hex)}" ${disabled(taken.has(id) || !connected || busy)} aria-label="${kit.name}${taken.has(id) ? ' (taken)' : ''}">${taken.has(id) ? '✕' : ''}</button>`).join('')}</div></div>`;
  }
  function lobby() {
    const me = room.members.find(member => member.managerId === room.me), allReady = room.members.length === room.capacity && room.members.every(member => member.ready);
    return `<div class="room-head row"><div><div class="eyebrow">The dressing room</div><h1 class="gap-top">Waiting for your managers</h1></div><span class="pill">${room.members.length}/${room.capacity} joined</span></div><div class="grid lobby-grid"><section class="panel stack"><h2>Share your room code</h2><div class="big-code">${room.code}</div><div class="actions"><button data-do="copy-code">Copy code</button><button data-do="share">Copy invite link</button></div><p class="hint">Open this game on another device and enter the code. The room lasts 24 hours.</p></section><section class="panel stack"><h2>Your managers</h2>${kitPicker()}<div>${room.members.map(member => `<div class="member"><div class="avatar" style="${member.kit ? `background:${DraftCore.KITS[member.kit].hex};color:${DraftCore.textOn(DraftCore.KITS[member.kit].hex)}` : ''}">${esc(member.name.slice(0, 1).toUpperCase())}</div><div class="grow"><strong>${esc(member.name)}${member.managerId === room.me ? ' (you)' : ''}</strong><small>${member.isHost ? 'Host · ' : ''}${member.ready ? 'Ready to draft' : 'Not ready yet'}</small></div>${room.isHost && member.managerId !== room.me ? `<button class="quiet danger" data-do="kick" data-id="${member.managerId}" aria-label="Remove ${esc(member.name)}">×</button>` : `<span class="pill ${member.ready ? 'green' : ''}">${member.ready ? 'Ready' : 'Waiting'}</span>`}</div>`).join('')}</div><button class="${me.ready ? 'quiet' : 'primary'}" data-do="ready" ${disabled(!connected || busy)}>${me.ready ? 'Not ready' : 'I’m ready'}</button>${room.isHost ? `<button class="primary" data-do="start" ${disabled(!allReady || !connected || busy)}>Start the auction →</button><p class="hint">Everyone must join and be ready before you start.</p>` : '<p class="hint">Your host starts once everyone is ready.</p>'}</section></div><section class="panel stack lobby-rules">${room.isHost ? lobbyRules() : `<h2>Room rules</h2>${rules(room.config)}`}</section>${roomFooter()}`;
  }
  function endedScreen() {
    const ended = room.ended, rows = room.league ? LeagueCore.table(room.league) : null, stage = { lobby: 'in the lobby', draft: 'during the auction', complete: room.league ? 'during the season' : 'after the auction' }[ended.status] || '';
    return `<div class="stack"><section class="panel stack summary-hero"><div class="eyebrow">Game over</div><h2>${esc(ended.by)} ended the game${stage ? ` ${stage}` : ''}</h2><p>Nothing more will be played in this room. Start a fresh lobby with the same rules, or head home.</p><div class="actions"><button class="primary" data-do="rematch" ${disabled(busy || !connected)}>Play again · same rules →</button><button class="quiet" data-do="leave">Leave the room</button></div></section>${rows ? `<section class="panel stack"><div class="eyebrow">Matchday ${room.league.round}/${LeagueCore.roundCount(room.league)}</div><h2 class="gap-top">The table when it ended</h2>${standings(rows)}</section>` : ''}</div>`;
  }
  function roomFooter() { return `<details class="gap-top"><summary class="hint">Room options</summary><div class="footer-actions"><button class="quiet" data-do="leave">Return to home</button>${room.isHost ? `<select id="next-host" aria-label="Choose next host">${room.members.filter(member => member.managerId !== room.me).map(member => `<option value="${member.managerId}">${esc(member.name)}</option>`).join('')}</select><button class="quiet" data-do="transferHost" ${disabled(!connected || busy || room.members.length < 2)}>Hand over host</button><button class="danger ${endArmed ? 'armed' : ''}" data-do="endGame" ${disabled(!connected || busy)}>${endArmed ? 'Tap again to end the game for everyone' : 'End game'}</button>` : ''}</div><p class="hint gap-top">Leaving this page keeps your place in the room. Closing the browser does not withdraw a live bid. Hand over hosting before the host leaves.</p></details>`; }
  // Once the season is under way the auction is history: its tab only returns for the January window's auction.
  const auctionOpen = () => !room.league || room.status === 'draft';
  const tabsFor = () => room.league
    ? [...(room.status === 'draft' ? [['auction', '◎ January auction']] : []), ['league', '♜ League'], ['teams', '▣ Teams'], ...(room.league.cup ? [['cup', '🏆 Cup']] : []), ...(room.league.europe ? [['europe', '⭐ UCL']] : []), ['transfers', '⇄ Transfers'], ...(room.finished ? [['summary', '★ Summary']] : [])]
    : [['auction', '◎ Auction'], ['teams', '▣ Teams'], ['transfers', '⇄ Transfers'], ['league', '♜ League']];
  function navigation() { return `<div class="room-head row"><div><div class="eyebrow">ROOM ${room.code} · ${room.game.sales.length}/${room.game.totalPlayers} drafted</div><h1 class="gap-top">${esc(memberName(room.me))}</h1></div><div><div class="hint">Your budget</div><div class="budget">${money(myBudget())}</div></div></div><nav class="tabs" aria-label="Game sections">${tabsFor().map(([id, label]) => `<button data-do="tab" data-id="${id}" class="${tab === id ? 'active' : ''}" aria-current="${tab === id ? 'page' : 'false'}">${label}</button>`).join('')}</nav>`; }
  function auctionScreen() {
    const round = room.round, player = round && entry(round.playerId), spinning = round?.status === 'open' && clock() < round.opensAt;
    const open = round?.status === 'open', out = round?.withdrawn.includes(room.me), leader = round?.leader;
    const keeper = !!player?.player.positions.includes('GK'), blocked = open && !out && !round.active.includes(room.me) ? blockedReason(room.me, keeper) : null;
    const allowed = open && !spinning && !out && !blocked && leader?.managerId !== room.me && connected && !busy && !(round.deadline && clock() >= round.deadline);
    const min = minBid(room), locked = open && leader?.managerId === room.me, broke = myBudget() === 0 && !myFull();
    const ended = round && !open;
    return `${room.window?.stage === 'auction' ? '<section class="panel window-banner"><div class="eyebrow">January transfer window</div><p>Two new players per manager. No squad limit: whoever bids best can sign them all. Unsold players are released.</p></section>' : ''}<div class="auction-layout"><div class="stack"><section class="panel player-card">${!player ? `${wheel(false)}<div class="eyebrow">The pool is a secret</div><h2>${room.status === 'complete' ? 'Every XI is drafted' : 'Who will you sign?'}</h2><p>${room.isHost ? 'Reveal the first player when everyone is ready.' : 'Your host will reveal the first player.'}</p>` : spinning ? `${wheel(true)}<div class="eyebrow">Finding your next signing</div><h2>Who’s it going to be?</h2><p>No peeking at the next player.</p>` : `<div class="player-symbol line-${line(player.player.positions[0])}">${esc(player.player.positions[0])}</div><div class="eyebrow">${ended ? round.status === 'sold' ? 'SIGNED' : round.status === 'released' ? 'UNSOLD · RELEASED' : 'UNSOLD · BACK IN THE POOL' : player.january ? 'JANUARY SIGNING · UP FOR AUCTION' : 'UP FOR AUCTION'}</div><h2>${esc(player.player.name)}</h2><div class="player-meta"><span class="pill">${esc(player.club?.name)} · ${esc(player.season.season)}</span>${player.player.nationality ? `<span class="pill nation-pill">${esc(player.player.nationality)}</span>` : ''}${positions(player.player.positions)}${showRatings ? `<span class="rating">${rating(player)}</span>` : ''}</div>${ended ? `<p>${round.status === 'sold' ? `${esc(memberName(round.winnerId))} signed them for <strong>${money(round.price)}</strong>` : 'Nobody signed this player.'}</p>` : ''}`}</section><section class="panel stack"><div class="row"><h3>Managers in the auction</h3><span class="hint">${room.members.length} managers</span></div><div class="bidders">${room.members.map(member => { const full = AuctionCore.purchases(room.game, member.managerId).length >= squadSize(), withdrew = round?.withdrawn.includes(member.managerId), cannot = !full && !withdrew && open && !round.active.includes(member.managerId); return `<div class="bidder ${leader?.managerId === member.managerId && open ? 'leader' : ''} ${full || withdrew || cannot ? 'out' : ''}"><strong>${esc(member.name)}</strong> · ${full ? 'XI full' : withdrew ? 'Out' : cannot ? (keeper ? 'Has a GK' : 'Needs a GK') : leader?.managerId === member.managerId && open ? 'Leading' : 'In'}<br>${money(AuctionCore.budget(room.game, member.managerId))} left</div>`; }).join('')}</div>${round?.bids.length && !spinning ? `<details><summary class="hint">Recent bids</summary>${round.bids.slice().reverse().map(bid => `<div class="sale-row"><span>${esc(memberName(bid.managerId))}${round.withdrawn.includes(bid.managerId) ? ' · withdrawn' : ''}</span><strong>${money(bid.price)}</strong></div>`).join('')}</details>` : ''}</section></div><section class="panel bid-panel"><div class="row"><div><div class="hint">${open ? 'Current highest bid' : 'Last sale'}</div><div class="bid-price">${open && leader ? money(leader.price) : ended && round.status === 'sold' ? money(round.price) : '—'}</div><p>${open && leader ? esc(memberName(leader.managerId)) : open ? 'Be the first to bid' : 'Ready for the next player'}</p></div><div id="timer" class="timer">${open ? round.deadline ? '1:00' : 'Waiting' : 'Ended'}</div></div>${open ? `<form id="bid-form" class="bid-form"><label for="bid-value" class="label">Your bid (£m)</label><input id="bid-value" inputmode="numeric" type="number" min="${min}" max="${myBudget()}" step="1" placeholder="${min}" value="${esc(bidText)}" ${disabled(!allowed)}><div class="increments">${[1, 5, 10, 50].map(value => `<button type="button" data-do="increment" data-id="${value}" ${disabled(!allowed)}>+£${value}m</button>`).join('')}</div><button class="primary" ${disabled(!allowed)}>${leader?.managerId === room.me ? 'You’re the highest bidder' : 'Place bid'}</button><button type="button" class="quiet danger" data-do="withdraw" ${disabled(!allowed || locked)}>${out ? 'You’re out for this player' : blocked ? blocked : locked ? 'Locked in · you’re the highest bidder' : 'Back out for this player'}</button>${broke && !out ? '<p class="hint">You’re out of money. If everyone else backs out, bid £0 to take this player for free.</p>' : ''}<p class="hint">Bids are whole millions, from £1m. First bid starts 60 seconds; every later bid adds 10 seconds. The highest bidder is locked in and can’t bid again until someone outbids them. If you’re outbid, you can bid again or back out.</p><p class="hint">${out ? 'You can bid again when the next player appears.' : 'The last manager in wins at their current bid. Otherwise, the highest active bid wins when time runs out.'}</p></form>` : `<p>${room.status === 'complete' ? 'Arrange everyone’s XI, review your bargains and big spends, then start the league.' : room.isHost ? 'Keep everyone guessing. Reveal the next player when you’re ready.' : 'Waiting for your host to reveal the next player.'}</p>`}${room.isHost && room.status === 'draft' ? `<button class="${open ? 'quiet' : 'primary'}" data-do="${open ? 'skip' : 'reveal'}" ${disabled(!connected || busy || open && !!leader || spinning)}>${open ? 'Skip unsold player' : 'Reveal next player →'}</button>` : ''}${room.status === 'complete' ? '<button data-do="tab" data-id="teams">Arrange your XI →</button><button class="primary" data-do="tab" data-id="league">Bargains & league →</button>' : ''}</section></div>`;
  }
  function skippedPlayers() {
    const queued = room.game.skipped || [];
    if (!queued.length) return '';
    const unseen = room.game.unseenCount || 0;
    return `<section id="skipped-players" class="panel stack skipped-panel"><div class="row"><h2>Skipped players</h2><span class="pill">${queued.length} waiting</span></div><p>${unseen ? `These players return after the ${unseen} remaining new player${unseen === 1 ? '' : 's'}.` : 'The new-player cycle is finished. These players are next, in the order below.'} Bid for them in the usual auction panel when they return.</p><div>${queued.map((id, index) => { const player = entry(id); return `<div class="sale-row" data-skipped="${esc(id)}"><span class="queue-number">${index + 1}</span><div class="queue-player"><strong>${esc(player.player.name)}</strong><small>${positions(player.player.positions)} ${esc(player.club?.name)} · ${esc(player.season.season)}</small></div>${showRatings ? `<span class="rating">${rating(player)}</span>` : ''}<span class="pill">${index === 0 ? 'First back' : 'Queued'}</span></div>`; }).join('')}</div><p class="hint">If everyone backs out again, the player moves to the end of this list.</p></section>`;
  }
  // Squad lists run keeper, defence, midfield, attack by each player's main position, then by rating.
  const positionOrder = ['GK', 'LB', 'CB', 'RB', 'LWB', 'RWB', 'CDM', 'CM', 'LM', 'RM', 'CAM', 'LW', 'RW', 'ST'];
  const mainPosition = sale => entry(sale.playerId).player.positions[0];
  const squadOrder = sales => sales.slice().sort((a, b) => positionOrder.indexOf(mainPosition(a)) - positionOrder.indexOf(mainPosition(b)) || rating(entry(b.playerId)) - rating(entry(a.playerId)));
  const lineNames = { gk: 'Goalkeeper', def: 'Defence', mid: 'Midfield', att: 'Attack' };
  const groupHeading = (list, index) => index > 0 && line(mainPosition(list[index - 1])) === line(mainPosition(list[index])) ? '' : `<div class="squad-group"><span class="pos pos-${line(mainPosition(list[index]))}">${lineNames[line(mainPosition(list[index]))]}</span></div>`;
  // Substitutes mode: the five bench places sit under the pitch. Drop a pitch player here to take them off.
  function benchStrip(sales, manager, editable, draggable) {
    const bench = sales.filter(sale => !manager.board.includes(sale.playerId)).map(sale => entry(sale.playerId));
    const places = Array.from({ length: Math.max(5, bench.length) }, (_, index) => bench[index] || null);
    return `<div class="bench-strip"${editable ? ' data-drop-squad' : ''}><div class="hint">Bench · ${bench.length}/5</div><div class="bench-places">${places.map(player => player ? `<button class="bench-place" data-do="select-player" data-id="${esc(player.id)}"${draggable(player)} ${disabled(!editable)}>${positions(player.player.positions.slice(0, 2))}<strong>${esc(player.player.name)}</strong>${showRatings ? `<small>${rating(player)}</small>` : ''}</button>` : '<div class="bench-place empty">Empty</div>').join('')}</div></div>`;
  }
  // Form badges (when the room plays with form): 3–10, 6 is neutral; each point moves a rating by 0.8.
  const formTable = () => room?.league?.form ? LeagueCore.formTable(room.league) : null;
  const formBadge = (table, id) => { if (!table) return ''; const value = LeagueCore.formOf(table, id), delta = (value - 6) * LeagueCore.FORM_EFFECT; return `<span class="form ${value >= 7 ? 'hot' : value <= 5 ? 'cold' : ''}" title="Form ${value.toFixed(1)}: ${delta >= 0 ? '+' : ''}${delta.toFixed(1)} rating">${value >= 7 ? '▲' : value <= 5 ? '▼' : '•'} ${value.toFixed(1)}</span>`; };
  // Chemistry: links between neighbouring positions (green same club and country, amber one, red neither),
  // drawn behind the players, with each player's 0-10 score and the team's out of 100.
  const chemOn = () => !!room?.game?.config?.chemistry;
  const chemTone = value => value >= 7 ? 'green' : value >= 4 ? 'amber' : 'red';
  function chemistryLayer(formation, players) {
    const slots = DraftCore.formations[formation], result = DraftCore.chemistry(formation, players.map(player => player ? DraftCore.chemistryOf(player) : null));
    const lines = result.links.map(link => `<line x1="${slots[link.a].x}" y1="${slots[link.a].y}" x2="${slots[link.b].x}" y2="${slots[link.b].y}" class="chem-${link.level || 'empty'}" vector-effect="non-scaling-stroke"/>`).join('');
    return { svg: `<svg class="chem-links" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">${lines}</svg>`, result, badge: index => result.player[index] === null ? '' : `<span class="chem-badge chem-${chemTone(result.player[index])}" title="Chemistry ${result.player[index]}/10">${result.player[index]}</span>` };
  }
  const chemistrySummary = result => { const placed = result.player.filter(value => value !== null), boost = placed.length ? placed.reduce((sum, value) => sum + DraftCore.chemistryBoost(value), 0) / placed.length : 0; return `<div class="chem-summary"><span class="pill chem-pill chem-${chemTone(result.team / 10)}">Chemistry ${result.team}/100</span><span class="hint">+${boost.toFixed(1)} average rating · <i class="chem-key chem-green"></i>same club &amp; country <i class="chem-key chem-amber"></i>one of them <i class="chem-key chem-red"></i>neither</span></div>`; };
  function teamsScreen() {
    if (!room.game.managers.some(manager => manager.id === teamId)) teamId = room.me;
    const manager = room.game.managers.find(manager => manager.id === teamId), own = teamId === room.me, editable = own && (!room.league || room.window?.stage === 'arrange'), form = formTable();
    const team = LeagueCore.team(room.game, manager), sales = AuctionCore.purchases(room.game, teamId), slots = DraftCore.formations[DraftCore.formationOf(room.game, manager)];
    const chem = chemOn() ? chemistryLayer(team.formation, slots.map((_, index) => entry(manager.board[index]) || null)) : null;
    if (!editable || !Number.isInteger(selectedSlot) || selectedSlot < 0 || selectedSlot >= slots.length) selectedSlot = null;
    const paid = id => sales.find(sale => sale.playerId === id)?.price || 0, placedCount = manager.board.filter(Boolean).length;
    const target = selectedSlot === null ? null : slots[selectedSlot], targetPlayer = selectedSlot === null ? null : entry(manager.board[selectedSlot]);
    const draggable = player => editable && player ? ` data-drag-id="${esc(player.id)}" data-drag-label="${esc(player.player.name)}" data-drag-line="${line(player.player.positions[0])}"` : '';
    const help = room.league ? 'Starting XIs are locked for the league.' : !own ? 'You can view this XI. Only its manager can move players.'
      : target ? `Choose a squad player for ${target.position}${targetPlayer ? `, or tap another position to swap ${esc(targetPlayer.player.name)}` : ''}.`
      : 'Tap a position, then choose a player for it. Or drag players onto the pitch, and between positions to swap them.';
    const legend = `<div class="legend">${[['gk', 'Goalkeeper'], ['def', 'Defence'], ['mid', 'Midfield'], ['att', 'Attack']].map(([key, label]) => `<span class="pos pos-${key}">${label}</span>`).join('')}</div>`;
    return `<div class="team-picker">${room.game.managers.map(manager => `<button data-do="team" data-id="${manager.id}" class="${teamId === manager.id ? 'selected' : ''}">${esc(manager.name)}${manager.id === room.me ? ' · You' : ''}</button>`).join('')}</div><div class="team-layout"><section class="panel stack"><div class="row"><h2>${esc(manager.name)}’s XI</h2>${room.game.config.formation === DraftCore.FREE && editable ? `<select id="my-formation" class="formation-pick" aria-label="Your formation" ${disabled(!connected || busy)}>${Object.keys(DraftCore.formations).map(value => `<option ${value === team.formation ? 'selected' : ''}>${esc(value)}</option>`).join('')}</select>` : `<span class="pill">${esc(team.formation)}</span>`}</div>${chem ? chemistrySummary(chem.result) : ''}${showRatings ? `<div class="stat-grid">${[['Attack', team.attack, 'att'], ['Midfield', team.midfield, 'mid'], ['Defence', team.defence, 'def'], ['GK', team.goalkeeping, 'gk']].map(([label, value, key]) => `<div class="stat line-${key}"><strong>${value || '—'}</strong>${label}</div>`).join('')}</div>` : ''}<div class="pitch"><div class="circle"></div><div class="box top-box"></div><div class="box bottom-box"></div>${chem ? chem.svg : ''}${slots.map((slot, index) => { const player = entry(manager.board[index]); return `<button class="slot line-${line(slot.position)} ${player ? 'filled' : ''} ${player && LeagueCore.fitMultiplier(slot.position, player.player.positions) === .93 ? 'misplaced' : ''} ${index === selectedSlot ? 'selected' : ''}" style="left:${slot.x}%;top:${slot.y}%" data-do="slot" data-id="${index}" data-drop-slot="${index}"${draggable(player)} ${disabled(!editable || !connected || busy)} aria-pressed="${index === selectedSlot}" aria-label="${esc(slot.position)}: ${esc(player?.player.name || 'Empty slot')}"><span class="role">${slot.position}</span><span class="name">${player ? esc(player.player.name) : '+'}</span>${chem && player ? `<span class="chem-id">${esc(player.club?.name || '')}</span><span class="chem-id">${esc(player.player.nationality || '')}</span>` : ''}${chem ? chem.badge(index) : ''}${player ? `<span class="paid">${money(paid(player.id))}</span>${showRatings ? `<span class="small-rating"> · ${rating(player)}</span>` : ''}` : ''}</button>`; }).join('')}</div>${room.game.config.subs ? benchStrip(sales, manager, editable, draggable) : ''}${legend}<p class="hint">${help} Dashed orange outlines show an unfamiliar position.</p></section><section class="panel stack"><div class="row"><h2>The squad</h2> <span class="pill">${sales.length > squadSize() ? `${sales.length} players` : `${sales.length}/${squadSize()}`} · ${money(AuctionCore.budget(room.game, teamId))} left</span></div>${editable ? `<div class="actions"><button data-do="autoPlace" ${disabled(!connected || busy || !sales.length)}>Arrange automatically</button><button class="quiet danger" data-do="clearBoard" ${disabled(!connected || busy || !placedCount)}>Clear the pitch</button>${targetPlayer ? `<button class="quiet" data-do="unplace" data-id="${esc(targetPlayer.id)}" ${disabled(!connected || busy)}>Take ${esc(targetPlayer.player.name)} off</button>` : ''}</div>` : ''}${target ? `<p class="pick-prompt">Choose a player for <span class="pos pos-${line(target.position)}">${target.position}</span></p>` : ''}<div class="squad-filters">${[['all', 'All'], ['gk', 'GK'], ['def', 'Defence'], ['mid', 'Midfield'], ['att', 'Attack']].map(([key, label]) => `<button class="${squadFilter === key ? 'selected' : ''}" data-do="squad-filter" data-id="${key}">${label}</button>`).join('')}</div><div class="squad-list ${target ? 'picking' : ''}"${editable ? ' data-drop-squad' : ''}>${squadOrder(sales.filter(sale => squadFilter === 'all' || line(mainPosition(sale)) === squadFilter)).map((sale, index, list) => { const player = entry(sale.playerId), at = manager.board.indexOf(player.id); return `${groupHeading(list, index)}<button class="squad-player ${at >= 0 ? 'placed' : ''}" data-do="select-player" data-id="${esc(player.id)}"${draggable(player)} ${disabled(!editable)}><span><strong>${esc(player.player.name)} ${formBadge(form, player.id)}</strong><span class="identity">${player.club?.name ? `<span class="id-chip club-chip"><i class="kit-dot" style="background:${esc(player.club.color || '#94a3b8')}"></i>${esc(player.club.name)}</span>` : ''}${player.player.nationality ? `<span class="id-chip nation-chip">${esc(player.player.nationality)}</span>` : ''}</span><small>${positions(player.player.positions)} ${esc(player.season.season)}${at >= 0 ? ` · On pitch at ${slots[at].position}` : room.game.config.subs ? ' · Bench' : ''}</small></span><span>${money(sale.price)}${showRatings ? `<small> · ${rating(player)}</small>` : ''}</span></button>`; }).join('') || '<div class="empty">Your first signing is waiting in the auction.</div>'}</div>${editable && placedCount ? '<p class="hint">Drag a player from the pitch back to this list to take them off.</p>' : ''}${showRatings ? `<p class="hint">Team overall: ${team.overall || '—'}. Positions affect team strength in the league.</p>` : ''}</section></div>`;
  }
  function transfersScreen() { return `<section class="panel stack"><div class="row"><h2>Transfer board</h2><span class="pill">${room.game.sales.length} signings</span></div><p>Every deal, ordered from the biggest fee to the smallest.</p><div>${room.game.sales.slice().sort((a, b) => b.price - a.price).map((sale, i) => { const player = entry(sale.playerId); return `<div class="sale-row"><span class="muted">${i + 1}</span><div style="flex:1"><strong>${esc(player.player.name)} ${showRatings ? `<span class="rating">${rating(player)}</span>` : ''}</strong><small>${positions(player.player.positions)} ${esc(memberName(sale.managerId))} · ${esc(player.season.season)}</small></div><span class="price">${money(sale.price)}</span><button class="quiet" data-do="team" data-id="${sale.managerId}" aria-label="View ${esc(memberName(sale.managerId))}’s team">XI</button></div>`; }).join('') || '<div class="empty">No deals yet. The auction is where it all starts.</div>'}</div></section>`; }
  const liveNow = () => room?.live && clock() < room.live.endsAt ? room.live : null;
  // A cup matchday can run on into extra time (clock 97–127) and then a shoot-out, revealed one kick at a time.
  const PEN_INTRO_MS = 2500, PEN_KICK_MS = 1400;
  const liveSpan = live => live.endsAt - live.startsAt - (live.pensMs || 0);
  const liveClock = live => { const from = live.from ?? 0, to = live.to ?? MatchView.END; return Math.max(from, Math.min(to, from + (clock() - live.startsAt) / liveSpan(live) * (to - from))); };
  const pensShown = live => { if (!live?.pensMs) return -1; const elapsed = clock() - live.startsAt - liveSpan(live); return elapsed < 0 ? -1 : Math.max(0, Math.floor((elapsed - PEN_INTRO_MS) / PEN_KICK_MS) + 1); };
  // Where a fixture's own clock stops: 97 unless it is a level cup tie that goes to extra time.
  const fixtureEnd = (live, fixture) => Math.min(live.to ?? MatchView.END, fixture.result?.extraTime ? 127 : MatchView.END);
  const liveMinute = live => Math.floor(liveClock(live));
  const clockLabel = value => value <= 45 ? `${value}′` : value <= 48 ? `45+${value - 45}′` : value <= 93 ? `${value - 3}′` : value <= 97 ? `90+${value - 93}′` : `${Math.min(120, value - 7)}′`;
  const pitchColours = { home: '#6cb4ff', homeKeeper: '#ffd84d', away: '#ff7b7b', awayKeeper: '#c792ff' };
  function watchedFixture(live) {
    const fixtures = liveFixtures(live);
    return fixtures.find(fixture => fixture.id === watchFixture) || fixtures.find(fixture => fixture.homeId === room.me || fixture.awayId === room.me) || fixtures[0];
  }
  function timelineFor(live, fixture) {
    const key = `${room.id}:${live.startsAt}:${fixture.id}:${live.from ?? 0}`;
    if (!timelines.has(key)) {
      if (timelines.size > 20) timelines.clear();
      const index = liveFixtures(live).indexOf(fixture), second = (live.from ?? 0) >= 48;
      const team = (id, side) => { const snapshot = anyTeam(id), made = fixture.result.subs?.[side]; return second && made?.length && snapshot ? { ...snapshot, squad: LeagueCore.lineupAfter(snapshot, made) } : snapshot; };
      const from = live.from ?? 0, to = fixtureEnd(live, fixture), share = (to - from) / ((live.to ?? MatchView.END) - from);
      timelines.set(key, MatchView.build({ result: fixture.result, home: team(fixture.homeId, 'home'), away: team(fixture.awayId, 'away'), seed: (live.startsAt ^ Math.imul(index + 1, 2654435761)) >>> 0, duration: liveSpan(live) * share / 1000, from, to }));
    }
    return timelines.get(key);
  }
  const liveFixtures = live => live.europe ? LeagueCore.euroTonight(room.league.europe, live.step).filter(match => match.result && managerMatch(match)) : live.cup ? (room.league.cup?.rounds[live.cupRound]?.ties || []).filter(tie => !tie.bye && tie.result && (isManager(tie.homeId) || isManager(tie.awayId))) : room.league.fixtures.filter(fixture => fixture.round === live.round && (!premier() || (isManager(fixture.homeId) && isManager(fixture.awayId))))
    .map(fixture => fixture.result ? fixture : { ...fixture, result: room.league.pending?.firstHalf?.[fixture.id] }).filter(fixture => fixture.result);
  const realSeconds = live => Math.max(0, (clock() - live.startsAt) / 1000);
  const fixtureClock = (live, fixture) => live.view === 'pitch' ? MatchView.clockAt(timelineFor(live, fixture), realSeconds(live)) : Math.min(fixtureEnd(live, fixture), liveClock(live));
  const goalsNow = live => liveFixtures(live).reduce((sum, fixture) => { const minute = fixtureClock(live, fixture); return sum + [...fixture.result.homeScorers, ...fixture.result.awayScorers].filter(goal => LeagueCore.absoluteMinute(goal) <= minute).length; }, 0);
  // Scorers sit under their own team, one per line, with the minute beside them.
  function fixtureCard(fixture, minute = Infinity, live = null, compact = false) {
    const result = fixture.result, upTo = goals => (goals || []).filter(goal => LeagueCore.absoluteMinute(goal) <= minute);
    if (compact) {
      const line = goals => { const byPlayer = new Map(); for (const goal of goals || []) { const key = goal.playerId || goal.name; if (!byPlayer.has(key)) byPlayer.set(key, { name: goal.name, minutes: [] }); byPlayer.get(key).minutes.push(LeagueCore.minuteLabel(goal)); } return [...byPlayer.values()].map(item => `<span>${esc(item.name)} <b>${item.minutes.join(' ')}</b></span>`).join(''); };
      const home = line(result?.homeScorers), away = line(result?.awayScorers);
      return `<div class="fixture compact"><div class="fixture-line"><span class="team-name">${kitDot(fixture.homeId)}${esc(teamName(fixture.homeId))}</span><span class="score">${result ? `${result.homeGoals} – ${result.awayGoals}` : 'vs'}</span><span class="team-name away">${esc(teamName(fixture.awayId))}${kitDot(fixture.awayId)}</span></div>${home || away ? `<div class="scorer-lines"><div>${home}</div><div class="away">${away}</div></div>` : ''}${cardNote(fixture, minute, live)}</div>`;
    }
    const home = upTo(result?.homeScorers), away = upTo(result?.awayScorers);
    const list = goals => goals.map(goal => `<li><span class="goal-name">${esc(goal.name)}</span><span class="goal-minute">${LeagueCore.minuteLabel(goal)}</span>${goal.assistName ? `<span class="goal-assist">Assist: ${esc(goal.assistName)}</span>` : ''}</li>`).join('');
    const changes = side => minute >= 48 ? (result?.subs?.[side] || []).filter(change => change.on).map(change => { const snapshot = room.league.teams.find(team => team.id === fixture[side + 'Id']); return `<li class="sub-change"><span class="on">▲ ${esc(onPitchName(snapshot, change.on))}</span><span class="off">▼ ${esc(onPitchName(snapshot, change.off))}</span></li>`; }).join('') : '';
    const subsList = changes('home') || changes('away') ? `<div class="goal-columns subs-columns"><ul class="goals">${changes('home')}</ul><ul class="goals away">${changes('away')}</ul></div>` : '';
    return `<div class="fixture"><div class="fixture-line"><span class="team-name">${kitDot(fixture.homeId)}${esc(teamName(fixture.homeId))}</span><span class="score">${result ? `${home.length} – ${away.length}` : 'vs'}</span><span class="team-name away">${esc(teamName(fixture.awayId))}${kitDot(fixture.awayId)}</span></div>${home.length || away.length ? `<div class="goal-columns"><ul class="goals">${list(home)}</ul><ul class="goals away">${list(away)}</ul></div>` : ''}${subsList}${cardNote(fixture, minute, live)}</div>`;
  }
  function cardNote(fixture, minute, live) {
    const result = fixture.result; if (!result) return '';
    const shown = minute === Infinity ? Infinity : pensShown(live);
    if (result.penalties && shown >= 0) {
      const kicks = result.penalties.kicks.slice(0, shown), count = side => kicks.filter(kick => kick.side === side && kick.scored).length, last = kicks.at(-1);
      const marks = kicks.map(kick => `${kick.side === 'home' ? '◀' : '▶'}${kick.scored ? '✓' : '✗'}`).join(' ');
      const done = shown >= result.penalties.kicks.length;
      return `<p class="hint pens">${done ? `${esc(teamName(result.penalties.home > result.penalties.away ? fixture.homeId : fixture.awayId))} win ${Math.max(count('home'), count('away'))}–${Math.min(count('home'), count('away'))} on penalties` : `Penalties ${count('home')}–${count('away')}`}${marks ? ` · ${marks}` : ''}${!done && last ? ` · ${esc(last.name)} ${last.scored ? 'scores' : 'misses'}` : ''}${!done && !last ? ' · the shoot-out is about to start' : ''}</p>`;
    }
    const aggregate = result.aggregate && (minute === Infinity || (live && minute >= fixtureEnd(live, fixture))) ? `<p class="hint pens">Aggregate ${result.aggregate.home}–${result.aggregate.away}</p>` : '';
    if (minute === Infinity) return (result.extraTime ? '<p class="hint pens">After extra time</p>' : '') + aggregate;
    if (!live?.cup && !live?.europe) return '';
    const end = fixtureEnd(live, fixture);
    if (aggregate && minute >= end) return aggregate;
    if (minute >= end) return `<p class="hint pens">${end > MatchView.END ? 'After extra time' : 'Full time'}</p>`;
    return minute >= MatchView.END ? '<p class="hint pens">Extra time</p>' : '';
  }
  function liveHead(live) {
    const watched = live.view === 'pitch' ? watchedFixture(live) : null, minute = Math.floor(watched ? fixtureClock(live, watched) : liveClock(live)), to = live.to ?? MatchView.END, done = minute >= (watched ? fixtureEnd(live, watched) : to), pens = pensShown(live) >= 0;
    const score = watched && (side => watched.result[side].filter(goal => LeagueCore.absoluteMinute(goal) <= minute).length);
    return `<div class="row"><div><div class="eyebrow live-label">● Live · ${live.europe ? esc(euroLabel(live.step)) : live.cup ? `FA Cup ${esc((room.league.cup?.rounds[live.cupRound]?.name || "").toLowerCase())}` : `Matchday ${live.round + 1}`}${live.view === 'pitch' ? ' · Pitch view beta' : ''}</div><h2 class="gap-top live-minute">${pens ? 'Penalties' : done ? minute > MatchView.END ? 'After extra time' : 'Full time' : clockLabel(minute)}</h2></div><span class="pill">${pens ? 'Shoot-out' : done ? 'Full time' : minute <= 48 ? 'First half' : minute < MatchView.END ? 'Second half' : 'Extra time'}</span></div><div class="live-clock"><span style="width:${Math.min(100, minute / to * 100)}%"></span></div>${watched ? `<div class="pitch-scoreboard"><span class="team-name"><i class="kit" style="background:${fixtureKits(watched).home}"></i>${esc(teamName(watched.homeId))}</span><strong class="score">${score('homeScorers')} – ${score('awayScorers')}</strong><span class="team-name away">${esc(teamName(watched.awayId))}<i class="kit" style="background:${fixtureKits(watched).away}"></i></span></div>` : ''}`;
  }
  function liveRest(live) {
    const minute = liveMinute(live), fixtures = liveFixtures(live);
    if (live.view !== 'pitch') return fixtures.map(fixture => fixtureCard(fixture, Math.min(minute, fixtureEnd(live, fixture)), live)).join('');
    const watched = watchedFixture(live), now = fixtureClock(live, watched), teamOf = side => teamName(side === 'home' ? watched.homeId : watched.awayId);
    const ticker = timelineFor(live, watched).events.filter(event => event.abs <= now).slice(-5).reverse()
      .map(event => `<li class="${event.goal ? 'goal-event' : ''}"><span class="goal-minute">${clockLabel(Math.min(live.to ?? MatchView.END, Math.round(event.abs)))}</span><span>${esc(event.text)}${event.assist ? ` · assist ${esc(event.assist)}` : ''}${event.side ? ` <small>${esc(teamOf(event.side))}</small>` : ''}</span></li>`).join('');
    return `<ul class="ticker">${ticker || '<li><span>Waiting for kick-off</span></li>'}</ul>${fixtures.length > 1 ? `<div class="watch-picker">${fixtures.map(fixture => `<button data-do="watch" data-id="${esc(fixture.id)}" class="${fixture.id === watched.id ? 'selected' : ''}">Watch ${esc(teamName(fixture.homeId))} v ${esc(teamName(fixture.awayId))}</button>`).join('')}</div>` : ''}${fixtures.map(fixture => fixtureCard(fixture, Math.floor(fixtureClock(live, fixture)), live)).join('')}`;
  }
  function liveInner(live) {
    return `<div id="live-head">${liveHead(live)}</div>${live.view === 'pitch' ? '<canvas id="match-canvas" class="match-canvas" role="img" aria-label="Live 2D match view"></canvas>' : ''}<div id="live-rest">${liveRest(live)}</div>`;
  }
  function animate() {
    frame = null;
    const live = liveNow();
    if (!live || live.view !== 'pitch') { sound.crowdStop(); return; }
    const canvas = document.getElementById('match-canvas');
    if (canvas && canvas.clientWidth) {
      const width = Math.round(canvas.clientWidth * (window.devicePixelRatio || 1));
      if (canvas.width !== width) { canvas.width = width; canvas.height = Math.round(width * MatchView.ASPECT); }
      MatchView.draw(canvas, timelineFor(live, watchedFixture(live)), realSeconds(live), fixtureKits(watchedFixture(live)));
      sound.crowd(MatchView.intensity(timelineFor(live, watchedFixture(live)), realSeconds(live)));
    }
    frame = requestAnimationFrame(animate);
  }
  const topAssists = league => { const totals = new Map(); for (const fixture of league.fixtures) if (fixture.result) for (const [side, goals] of [['homeId', fixture.result.homeScorers], ['awayId', fixture.result.awayScorers]]) for (const goal of goals) if (goal.assistId) { const value = totals.get(goal.assistId) || { name: goal.assistName, managerId: fixture[side], assists: 0 }; value.assists++; totals.set(goal.assistId, value); } return [...totals.values()].sort((a, b) => b.assists - a.assists); };
  const matchViewControl = () => room.isHost ? `<div class="view-choice"><span class="hint">Match view</span><div class="segmented">${[['classic', 'Classic'], ['pitch', 'Pitch view · beta']].map(([id, label]) => `<button data-do="matchView" data-id="${id}" class="${room.matchView === id ? 'selected' : ''}" ${disabled(!connected || busy)}>${label}</button>`).join('')}</div><span class="hint">${room.matchView === 'pitch' ? 'Football Manager-style highlights on a 2D pitch for league matchdays (about 2½ minutes). FA Cup and Champions League games always use the classic view.' : 'Scores and scorers tick in. Matchdays take 18 seconds.'}</span></div>` : `<p class="hint">Match view: ${room.matchView === 'pitch' ? 'pitch view (beta)' : 'classic'}.</p>`;
  const playerAward = (label, sale) => `<div class="award"><div class="eyebrow">${label}</div><strong>${esc(entry(sale.playerId).player.name)}</strong><p>${esc(memberName(sale.managerId))} · ${money(sale.price)}</p>${showRatings ? `<span class="pill">${sale.rating} rated</span>` : ''}</div>`;
  const awardsReport = awards => `<div class="grid">${playerAward('Bargain of the draft', awards.bargain)}${playerAward('Biggest signing', awards.biggestBuy)}<div class="award wide"><div class="eyebrow">Biggest spender</div><strong>${esc(awards.biggestSpender.name)}</strong><p>${money(awards.biggestSpender.spent)} spent on their XI</p><p class="hint gap-top">Bargains compare each fee with a share of the total spend weighted by player rating.</p></div></div>`;
  function goldenBoot(league) {
    const scorers = new Map();
    for (const fixture of league.fixtures) if (fixture.result) for (const scorer of [...fixture.result.homeScorers, ...fixture.result.awayScorers]) { const value = scorers.get(scorer.playerId) || { name: scorer.name, managerId: fixture.result.homeScorers.includes(scorer) ? fixture.homeId : fixture.awayId, goals: 0 }; value.goals++; scorers.set(scorer.playerId, value); }
    return [...scorers.values()].sort((a, b) => b.goals - a.goals);
  }
  const standings = rows => `<div class="scroll-table"><table><thead><tr><th>#</th><th>${premier() ? 'Team' : 'Manager'}</th><th>P</th><th>W</th><th>D</th><th>L</th><th>GF</th><th>GA</th><th>GD</th><th>Pts</th></tr></thead><tbody>${rows.map((row, i) => `<tr class="${premier() && isManager(row.id) ? 'manager-row' : ''}"><td>${i + 1}</td><td>${kitDot(row.id)}${esc(row.name)}</td>${['played', 'won', 'drawn', 'lost', 'gf', 'ga', 'gd'].map(key => `<td>${row[key]}</td>`).join('')}<td class="points">${row.points}</td></tr>`).join('')}</tbody></table></div>`;
  const ordinal = n => `${n}${['th', 'st', 'nd', 'rd'][(n % 100 - 20) % 10] || ['th', 'st', 'nd', 'rd'][n % 100] || 'th'}`;
  // The manager who went furthest in Europe, for the season summary.
  function euroBestRun() {
    const europe = room.league.europe, order = ['PO', 'R16', 'QF', 'SF', 'F'], names = { PO: 'knockout play-off', R16: 'round of 16', QF: 'quarter-finals', SF: 'semi-finals', F: 'final' };
    const runs = room.game.managers.map(manager => { const reached = order.filter(round => europe.ties.some(tie => tie.round === round && (tie.aId === manager.id || tie.bId === manager.id))).at(-1); return { manager, depth: reached ? order.indexOf(reached) : -1, reached, rank: LeagueCore.euroTable(europe).find(row => row.id === manager.id)?.rank }; }).sort((a, b) => b.depth - a.depth || a.rank - b.rank);
    const best = runs[0]; if (!best) return 'none';
    return `${best.manager.name}, ${best.reached ? best.reached === 'F' ? 'runners-up' : `out in the ${names[best.reached]}` : `${ordinal(best.rank)} in the league phase`}`;
  }
  function summaryScreen() {
    const game = room.game, league = room.league, rows = LeagueCore.table(league), awards = LeagueCore.awards(game), top = rows[0];
    const champions = rows.filter(row => row.points === top.points && row.gd === top.gd && row.gf === top.gf);
    const played = league.fixtures.filter(fixture => fixture.result), goals = played.reduce((sum, fixture) => sum + fixture.result.homeGoals + fixture.result.awayGoals, 0);
    const margin = fixture => Math.abs(fixture.result.homeGoals - fixture.result.awayGoals), total = fixture => fixture.result.homeGoals + fixture.result.awayGoals;
    const biggest = played.slice().sort((a, b) => margin(b) - margin(a) || total(b) - total(a))[0];
    const boot = goldenBoot(league), next = room.next;
    const stat = (label, value, note) => `<div class="summary-stat"><small>${label}</small><strong>${value}</strong>${note ? `<span>${note}</span>` : ''}</div>`;
    const managerRows = rows.map((row, index) => ({ row, index })).filter(item => isManager(item.row.id));
    const teams = managerRows.map(({ row, index }) => {
      const team = league.teams.find(team => team.id === row.id), sales = AuctionCore.purchases(game, row.id);
      const priciest = sales.slice().sort((a, b) => b.price - a.price)[0], star = sales.map(sale => entry(sale.playerId)).sort((a, b) => rating(b) - rating(a))[0];
      return `<div class="summary-team"><span class="queue-number">${index + 1}</span><div class="grow"><strong>${esc(row.name)}${champions.includes(row) ? ' 🏆' : ''}</strong><small>${row.points} pts · ${row.won}W ${row.drawn}D ${row.lost}L · ${row.gf} scored · ${money(team.spent)} spent${showRatings ? ` · ${team.overall} team rating` : ''}</small><small>Top signing: ${esc(entry(priciest.playerId).player.name)} (${money(priciest.price)})${showRatings ? ` · Best player: ${esc(star.player.name)} (${rating(star)})` : ''}</small></div></div>`;
    }).join('');
    return `<div class="stack"><section class="panel stack summary-hero"><div class="eyebrow">Full time · Season complete</div><h2>${champions.map(row => esc(row.name)).join(' & ')} ${champions.length > 1 ? 'are joint champions!' : isManager(top.id) || !premier() ? 'are champions!' : 'win the league'}</h2>${premier() && !isManager(top.id) ? `<p>Best of the managers: <strong>${esc(managerRows[0].row.name)}</strong> in ${managerRows[0].index + 1}${['st', 'nd', 'rd'][managerRows[0].index] || 'th'} place.</p>` : ''}<p>${top.points} points from ${top.played} games · ${top.won} wins · ${top.gf} goals</p><div class="summary-stats">${stat('Goals this season', goals, `${(goals / Math.max(1, played.length)).toFixed(1)} per game`)}${biggest ? stat('Biggest win', `${biggest.result.homeGoals} – ${biggest.result.awayGoals}`, `${esc(teamName(biggest.homeId))} v ${esc(teamName(biggest.awayId))}`) : ''}${boot.length ? stat('Golden boot', esc(boot[0].name), `${boot[0].goals} goals · ${esc(teamName(boot[0].managerId))}`) : ''}${topAssists(league).length ? stat('Most assists', esc(topAssists(league)[0].name), `${topAssists(league)[0].assists} assists · ${esc(teamName(topAssists(league)[0].managerId))}`) : ''}${room.league.cup?.winnerId ? stat('FA Cup winners', esc(teamName(room.league.cup.winnerId)), isManager(room.league.cup.winnerId) ? 'A manager lifts the cup' : 'A club took the cup') : ''}${room.league.europe?.winnerId ? stat('Champions of Europe', esc(teamName(room.league.europe.winnerId)), room.league.europe.winnerId === top.id ? 'The European double' : isManager(room.league.europe.winnerId) ? 'A manager conquers Europe' : `Best manager run: ${esc(euroBestRun())}`) : ''}${stat('Players signed', game.sales.length, `${money(game.sales.reduce((sum, sale) => sum + sale.price, 0))} spent in total`)}</div><div class="actions">${next ? `<button class="primary" data-do="rematch" ${disabled(busy)}>Join the new game · room ${esc(next.code)} →</button>` : `<button class="primary" data-do="rematch" ${disabled(busy)}>Play again · same rules →</button>`}<button class="quiet" data-do="leave">Leave the room</button></div><p class="hint">${next ? 'A fresh lobby with the same rules is waiting for you.' : 'Play again opens a fresh lobby with a new code and the same rules. Everyone else can join it from this screen.'}</p></section><section class="panel stack"><h2>Final table</h2>${standings(rows)}</section><section class="panel stack"><h2>How every team did</h2>${teams}</section>${awardsReport(awards)}</div>`;
  }
  function halfTimePanel() {
    const pending = room.league.pending, fixtures = room.league.fixtures.filter(fixture => pending.firstHalf[fixture.id]);
    const mine = fixtures.find(fixture => fixture.homeId === room.me || fixture.awayId === room.me);
    const scores = fixtures.map(fixture => fixtureCard({ ...fixture, result: pending.firstHalf[fixture.id] })).join('');
    let changesPanel = '';
    if (mine) {
      const side = mine.homeId === room.me ? 'home' : 'away', snapshot = room.league.teams.find(team => team.id === room.me), made = pending.changes[mine.id]?.[side] || [];
      const halfForm = formTable(), formedSnapshot = LeagueCore.formed(room.league, snapshot, halfForm);
      const lineup = LeagueCore.lineupAfter(formedSnapshot, made), slots = DraftCore.formations[snapshot.formation], subsMade = made.filter(change => change.on).length;
      const used = new Set(made.filter(change => change.on).map(change => change.on)), selected = halfSelected?.id;
      const tone = stamina => stamina >= 85 ? 'good' : stamina >= 78 ? 'ok' : 'low';
      const before = LeagueCore.secondHalfTeam(formedSnapshot, []).overall, after = LeagueCore.secondHalfTeam(formedSnapshot, made).overall;
      const chem = chemOn() ? chemistryLayer(snapshot.formation, lineup) : null;
      const pitch = `${chem ? chemistrySummary(chem.result) : ''}<div class="pitch half-pitch"><div class="circle"></div><div class="box top-box"></div><div class="box bottom-box"></div>${chem ? chem.svg : ''}${slots.map((slot, index) => {
        const player = lineup[index], fit = LeagueCore.fitMultiplier(slot.position, player.positions);
        return `<button class="slot line-${line(slot.position)} filled ${fit === .93 ? 'misplaced' : ''} ${selected === player.id ? 'selected' : ''}" style="left:${slot.x}%;top:${slot.y}%" data-do="ht-slot" data-id="${esc(player.id)}" ${disabled(!connected || busy)}><span class="role">${slot.position}</span><span class="name">${esc(player.name)}</span>${chem ? chem.badge(index) : ''}<span class="stamina ${tone(player.stamina)}"><span style="width:${player.stamina}%"></span></span><span class="paid">${player.stamina}%${showRatings ? ` · ${Math.round(LeagueCore.secondHalfRating(player))}` : ''}</span>${formBadge(halfForm, player.id)}</button>`;
      }).join('')}</div>`;
      const bench = formedSnapshot.bench.map(player => `<button class="bench-place ${used.has(player.id) ? 'used' : ''} ${selected === player.id ? 'selected' : ''}" data-do="ht-bench" data-id="${esc(player.id)}" ${disabled(!connected || busy || used.has(player.id) || subsMade >= 5)}>${positions(player.positions.slice(0, 2))}<strong>${esc(player.name)}</strong><small>${used.has(player.id) ? 'On' : `100%${showRatings ? ` · ${Math.round(player.rating)}` : ''}`}</small></button>`).join('');
      const named = id => esc(onPitchName(snapshot, id));
      const log = made.map(change => change.on ? `${named(change.off)} ⇄ ${named(change.on)}` : `${named(change.swap[0])} ↔ ${named(change.swap[1])}`).join(' · ');
      const help = !selected ? 'Tap a player on the pitch, then another to swap their positions, or a substitute to bring them on.' : halfSelected.bench ? 'Now tap the player to take off.' : 'Now tap a teammate to swap positions, or a substitute to bring on.';
      changesPanel = `<div class="stack"><div class="row"><h3>Your second half · ${esc(snapshot.formation)}</h3><span class="pill">${subsMade}/5 subs</span></div>${showRatings ? `<p class="hint">Team strength after the break: <strong>${after}</strong>${after !== before ? ` (${before} without changes)` : ''}. Each missing stamina point costs 0.3% of a player's rating; substitutes are fresh.</p>` : ''}
        <p class="pick-prompt">${help}</p>${pitch}<div class="bench-strip"><div class="hint">Bench</div><div class="bench-places">${bench}</div></div>
        ${log ? `<p class="hint">${log}</p>` : ''}
        <div class="actions">${made.length ? `<button class="quiet" data-do="undoSub" ${disabled(!connected || busy)}>Undo last change</button>` : ''}<button class="${pending.ready[room.me] ? 'quiet' : 'primary'}" data-do="ready-half" ${disabled(!connected || busy)}>${pending.ready[room.me] ? 'Not ready' : 'Ready for the second half'}</button></div></div>`;
    }
    const managers = fixtures.flatMap(fixture => [fixture.homeId, fixture.awayId]).filter(isManager), readyCount = managers.filter(id => pending.ready[id]).length;
    return `<section class="panel stack live-panel"><div class="row"><div><div class="eyebrow live-label">Half-time · Matchday ${pending.round + 1}</div><h2 class="gap-top">The managers make their changes</h2></div><span class="pill">${readyCount}/${managers.length} ready</span></div>${scores}${changesPanel}${room.isHost ? `<p class="hint">The second half starts by itself once every manager is ready.</p><button class="primary" data-do="secondHalf" ${disabled(!connected || busy)}>Kick off the second half now →</button>` : '<p class="hint">The second half starts as soon as every manager is ready (or when your host kicks it off).</p>'}</section>`;
  }
  const onPitchName = (snapshot, id) => [...snapshot.squad, ...(snapshot.bench || [])].find(player => player.id === id)?.name || '';
  // ---- Champions League ------------------------------------------------------------------------
  const euroDate = step => room.league.europe.dates[step];
  const euroLabel = step => `Champions League · ${euroDate(step)?.name || ''}`;
  const managerMatch = match => isManager(match.homeId) || isManager(match.awayId);
  function europeScreen() {
    const europe = room.league.europe, live = liveNow(), liveStep = live?.europe ? live.step : null;
    // While a European night is live its results stay hidden here, so nothing is given away.
    const played = step => step >= 0 && step < europe.step && step !== liveStep;
    const fixtures = europe.fixtures.map(fixture => played(fixture.matchday) ? fixture : { ...fixture, result: null });
    const table = LeagueCore.euroTable({ ...europe, fixtures }), zone = rank => rank <= 8 ? 'zone-top' : rank <= 24 ? 'zone-mid' : 'zone-out';
    const tableHtml = `<div class="scroll-table full-table euro-wrap"><table class="euro-table"><thead><tr><th>#</th><th>Team</th><th>P</th><th>W</th><th>D</th><th>L</th><th>GD</th><th>Pts</th></tr></thead><tbody>${table.map(row => `<tr class="${zone(row.rank)} ${isManager(row.id) ? 'manager-row' : ''}"><td>${row.rank}</td><td>${kitDot(row.id)}${esc(row.name)}</td>${['played', 'won', 'drawn', 'lost', 'gd'].map(key => `<td>${row[key]}</td>`).join('')}<td class="points">${row.points}</td></tr>`).join('')}</tbody></table></div><p class="hint">1st–8th go straight to the last 16 · 9th–24th play a two-legged knockout play-off · 25th–36th are out.</p>`;
    // Your league-phase nights as compact cards: the ones still to come, with the played ones folded away.
    const night = step => { const games = fixtures.filter(fixture => fixture.matchday === step && managerMatch(fixture)); return games.length ? `<div class="comp comp-ucl"><div class="comp-head"><span class="comp-name">Matchday ${step + 1}</span><span class="comp-sub">${played(step) ? 'Played' : `After league matchday ${europe.dates[step].after}`}</span></div>${games.map(fixture => fixtureCard(fixture, Infinity, null, true)).join('')}</div>` : ''; };
    const steps = Array.from({ length: 8 }, (_, step) => step), done = steps.filter(played), ahead = steps.filter(step => !played(step));
    const nights = `${ahead.map(night).join('')}${done.length ? `<details class="history"${ahead.length ? '' : ' open'}><summary>Played nights (${done.length})</summary>${done.slice().reverse().map(night).join('')}</details>` : ''}`;
    const legShown = (round, leg) => played(europe.dates.findIndex(date => date.round === round && date.leg === leg));
    const tieCard = tie => {
      const legs = tie.legs.filter((_, index) => legShown(tie.round, index + 1)), complete = legs.length === (tie.round === 'F' ? 1 : 2), last = legs.at(-1)?.result;
      const total = id => legs.reduce((sum, leg) => sum + (leg.homeId === id ? leg.result.homeGoals : leg.result.awayGoals), 0);
      const team = id => `<div class="tie-team ${complete ? tie.winnerId === id ? 'winner' : 'loser' : ''} ${isManager(id) ? 'manager' : ''}">${kitDot(id)}<span>${esc(teamName(id))}</span><strong>${legs.length ? total(id) : ''}</strong></div>`;
      const pens = complete && last?.penalties;
      const note = [tie.round !== 'F' ? legs.map((leg, index) => `Leg ${index + 1}: ${esc(teamName(leg.homeId))} ${leg.result.homeGoals}–${leg.result.awayGoals}`).join(' · ') : '', pens ? `${esc(teamName(tie.winnerId))} win ${Math.max(pens.home, pens.away)}–${Math.min(pens.home, pens.away)} on penalties` : complete && last?.extraTime ? 'After extra time' : ''].filter(Boolean).join(' · ');
      return `<div class="tie">${team(tie.aId)}${team(tie.bId)}${note ? `<div class="tie-note">${note}</div>` : ''}</div>`;
    };
    const rounds = [['PO', 'Knockout play-off', 8], ['R16', 'Round of 16', 8], ['QF', 'Quarter-finals', 4], ['SF', 'Semi-finals', 2], ['F', 'Final', 1]].map(([round, name, size]) => {
      const ties = europe.ties.filter(tie => tie.round === round), first = europe.dates.findIndex(date => date.round === round);
      return `<div class="cup-round"><div class="eyebrow">${name}</div><small class="hint">${round === 'F' ? 'One game · neutral venue' : 'Two legs'} · ${played(first + (round === 'F' ? 0 : 1)) ? 'played' : `after league matchday ${europe.dates[first].after}`}</small>${ties.length ? ties.map(tieCard).join('') : Array.from({ length: size }, () => '<div class="tie empty"><span class="hint">To be decided</span></div>').join('')}</div>`;
    }).join('');
    const final = europe.ties.find(tie => tie.round === 'F'), crowned = europe.winnerId && played(europe.dates.length - 1);
    return `<div class="stack">${crowned ? `<section class="panel stack cup-winner"><div class="eyebrow">Champions of Europe</div><h2>🏆 ${esc(teamName(europe.winnerId))}</h2>${final ? `<p>Beat ${esc(teamName(final.winnerId === final.aId ? final.bId : final.aId))} in the final${final.legs[0].result.penalties ? ' on penalties' : final.legs[0].result.extraTime ? ' after extra time' : ` ${Math.max(final.aggA, final.aggB)}–${Math.min(final.aggA, final.aggB)}`}.</p>` : ''}</section>` : ''}
      <section class="panel stack"><div class="row"><h2>Champions League</h2><span class="pill">36 teams · 8 games · two-legged knockouts</span></div>${nights || '<p class="hint">No manager games in the league phase.</p>'}</section>
      <section class="panel stack"><h2>League phase</h2>${tableHtml}</section>
      <section class="panel stack"><h2>Knockouts</h2><div class="bracket">${rounds}</div></section></div>`;
  }
  function cupScreen() {
    const cup = room.league.cup, live = liveNow();
    const side = (tie, id, goals) => { const result = live?.cup && tie.result && cup.rounds[live.cupRound]?.ties.includes(tie) ? null : tie.result; const won = result && tie.winnerId === id; return `<div class="tie-team ${won ? 'winner' : result ? 'loser' : ''} ${isManager(id) ? 'manager' : ''}">${kitDot(id)}<span>${esc(teamName(id))}</span><strong>${result ? goals : ''}</strong></div>`; };
    const tieCard = (tie, size) => {
      if (!tie.homeId) return '<div class="tie empty"><span class="hint">To be decided</span></div>';
      if (tie.bye) return `<div class="tie">${side(tie, tie.homeId, '')}<div class="tie-note">Bye to the next round</div></div>`;
      const result = tie.result, pens = result?.penalties, note = !result ? '' : pens ? `${esc(teamName(pens.home > pens.away ? tie.homeId : tie.awayId))} win ${Math.max(pens.home, pens.away)}–${Math.min(pens.home, pens.away)} on penalties` : result.extraTime ? 'After extra time' : '';
      return `<div class="tie">${side(tie, tie.homeId, result?.homeGoals)}${side(tie, tie.awayId, result?.awayGoals)}${note ? `<div class="tie-note">${note}</div>` : ''}</div>`;
    };
    const columns = cup.rounds.map((round, index) => {
      // While a cup round is live, later rounds stay undecided so nothing is given away.
      const hidden = live?.cup && index > live.cupRound, ties = round.ties.length && !hidden ? round.ties : Array.from({ length: cup.size / 2 ** (index + 1) }, () => ({}));
      return `<div class="cup-round"><div class="eyebrow">${esc(round.name)}</div><small class="hint">${index < cup.round ? 'Played' : index === cup.round ? `Next · after matchday ${round.after}` : `After matchday ${round.after}`}${index === cup.rounds.length - 1 ? ' · neutral venue' : ''}</small>${ties.map(tie => tieCard(tie)).join('')}</div>`;
    }).join('');
    const lastPlayed = cup.round > 0 && !(live?.cup && live.cupRound === cup.round - 1) ? cup.rounds[cup.round - 1] : null;
    return `<div class="stack">${cup.winnerId && !live?.cup ? `<section class="panel stack cup-winner"><div class="eyebrow">FA Cup winners</div><h2>🏆 ${esc(teamName(cup.winnerId))}</h2></section>` : ''}<section class="panel stack"><div class="row"><h2>FA Cup</h2><span class="pill">${cup.size} teams · one game · extra time & penalties</span></div><div class="bracket">${columns}</div></section>${lastPlayed ? `<section class="panel stack"><h2>${esc(lastPlayed.name)} · results</h2>${lastPlayed.ties.filter(tie => !tie.bye).map(tie => fixtureCard(tie)).join('')}</section>` : ''}</div>`;
  }
  function leagueScreen() {
    const game = room.game;
    if (room.status !== 'complete') return `<section class="panel stack"><div class="eyebrow">After the auction</div><h2>Your league is coming</h2><p>Once all ${game.totalPlayers} players are signed, we’ll reveal the bargains and big spends. Arrange every XI, then everyone plays each other home and away.</p><button data-do="tab" data-id="auction">Back to the auction</button></section>`;
    const awards = LeagueCore.awards(game), check = LeagueCore.readiness(game), league = room.league, count = league ? LeagueCore.roundCount(league) : 0;
    const report = awardsReport(awards);
    if (!league) return `<div class="stack">${report}<section class="panel stack"><h2>Meet the teams</h2>${game.managers.map(manager => { const team = LeagueCore.team(game, manager); return `<div class="sale-row"><div><strong>${esc(manager.name)}</strong><small>${team.placed}/11 placed · ${money(team.spent)} spent${showRatings ? ` · ${team.overall} overall` : ''}</small></div><button data-do="team" data-id="${manager.id}">View XI</button></div>`; }).join('')}<p>${esc(check.message)}</p>${room.preview ? `<div class="premier-preview"><div class="hint">Your league · 20 teams</div>${[...game.managers.map(manager => ({ name: manager.name, strength: LeagueCore.team(game, manager).overall, manager: true })), ...room.preview].sort((a, b) => b.strength - a.strength).map(team => `<div class="sale-row ${team.manager ? 'manager-row' : ''}"><strong>${esc(team.name)}</strong><span class="pill">${team.manager ? 'Manager · ' : ''}${team.strength}</span></div>`).join('')}</div>` : ''}${premier() ? `<p class="hint">Premier League: your ${game.managers.length} XIs join ${20 - game.managers.length} of 38-0's clubs for 38 matchdays. Games against the clubs are instant; manager v manager games are played live.</p>` : ''}${room.isHost ? `<button class="primary" data-do="startLeague" ${disabled(!check.ready || !connected || busy)}>Start the home & away league →</button>` : '<p class="hint">The host will start once everyone has placed their XI.</p>'}</section></div>`;
    // While a matchday is live, the table and results wait for full time.
    const live = liveNow(), shown = live ? { ...league, round: live.round, fixtures: league.fixtures.map(fixture => fixture.round === live.round ? { ...fixture, result: null } : fixture) } : league;
    const finished = !live && room.finished, rows = LeagueCore.table(shown);
    const scorers = goldenBoot(shown);
    // Each competition gets its own colour-coded block: the league green, the FA Cup gold, the Champions League blue.
    const block = (kind, sub, cards, extra = '') => { const [icon, name] = { league: ['♜', premier() ? 'Premier League' : 'League'], cup: ['🏆', 'FA Cup'], ucl: ['⭐', 'Champions League'] }[kind]; return `<div class="comp comp-${kind}"><div class="comp-head"><span class="comp-name">${icon} ${name}</span><span class="comp-sub">${sub}</span></div>${cards}${extra}</div>`; };
    const compactCards = (list, emptyText) => list.map(item => fixtureCard(item, Infinity, null, true)).join('') || `<p class="hint">${emptyText}</p>`;
    // Managers' games first: what is next (with the controls), then the latest results. Then the table.
    const managerGame = fixture => !premier() || allFixtures || isManager(fixture.homeId) || isManager(fixture.awayId);
    const games = round => compactCards(shown.fixtures.filter(fixture => fixture.round === round && managerGame(fixture)), 'No manager games.');
    const resting = round => premier() ? [] : game.managers.filter(manager => !shown.fixtures.some(fixture => fixture.round === round && (fixture.homeId === manager.id || fixture.awayId === manager.id)));
    const restNote = round => resting(round).length ? `<p class="hint">Resting: ${resting(round).map(manager => esc(manager.name)).join(', ')}</p>` : '';
    const event = room.league.nextEvent, cupRound = league.cup && league.cup.round < league.cup.rounds.length ? league.cup.rounds[league.cup.round] : null;
    const latest = shown.round - 1, next = finished || live || event !== 'league' || room.window && room.window.stage !== 'done' ? null : shown.round, derbyNext = next !== null && shown.fixtures.some(fixture => fixture.round === next && isManager(fixture.homeId) && isManager(fixture.awayId));
    const cupNext = !live && event === 'cup' && cupRound ? block('cup', esc(cupRound.name), compactCards(cupRound.ties.filter(tie => !tie.bye && (!premier() || allFixtures || isManager(tie.homeId) || isManager(tie.awayId))), 'No managers in this round.')) : '';
    // A cup round played since the last league matchday is the latest football, so it leads the page.
    const cupDone = !live && league.cup ? league.cup.rounds.map((round, index) => ({ round, index })).filter(({ round, index }) => index < league.cup.round && round.after === shown.round).at(-1) : null;
    const cupLatest = cupDone ? block('cup', esc(cupDone.round.name), compactCards(cupDone.round.ties.filter(tie => !tie.bye && (!premier() || allFixtures || isManager(tie.homeId) || isManager(tie.awayId))), 'No managers in this round.'), league.cup.winnerId && cupDone.index === league.cup.rounds.length - 1 ? `<p class="comp-note">🏆 ${esc(teamName(league.cup.winnerId))} win the FA Cup</p>` : '') : '';
    const europe = league.europe, euroNext = !live && event === 'europe' && europe ? block('ucl', esc(euroDate(europe.step).name), compactCards(LeagueCore.euroTonight(europe).filter(managerMatch).map(match => ({ ...match, result: null })), 'No managers play tonight.')) : '';
    const euroLast = !live && europe && europe.step > 0 && europe.dates[europe.step - 1].after === shown.round ? europe.step - 1 : null;
    const euroLatest = euroLast !== null ? block('ucl', esc(euroDate(euroLast).name), compactCards(LeagueCore.euroTonight(europe, euroLast).filter(managerMatch), 'No managers played.'), europe.winnerId && euroLast === europe.dates.length - 1 ? `<p class="comp-note">🏆 ${esc(teamName(europe.winnerId))} are champions of Europe</p>` : '') : '';
    const windowCard = !live && (event === 'window' || (room.window && room.window.stage !== 'done')) ? `<div class="fixture-group window-banner"><div class="eyebrow">January transfer window</div><p>${!room.window ? 'The season is at its halfway point. Two new players per manager are ready for auction, with no squad limit.' : room.window.stage === 'auction' ? 'The window auction is under way in the Auction tab.' : 'Place your new signings in your XI on the Teams screen, then the host resumes the season.'}</p></div>` : '';
    const controls = finished ? '<button class="primary" data-do="tab" data-id="summary">See the season summary →</button>'
      : room.league.pending ? ''
      : room.window?.stage === 'auction' ? ''
      : room.window?.stage === 'arrange' ? (room.isHost ? `<button class="primary" data-do="closeWindow" ${disabled(!connected || busy)}>Close the window and resume the season →</button>` : '<p class="hint">Your host resumes the season once everyone is ready.</p>')
      : event === 'window' ? (room.isHost ? `<button class="primary" data-do="openWindow" ${disabled(!connected || busy || !!live)}>Open the January transfer window →</button>` : '<p class="hint">Your host opens the January window.</p>')
      : room.isHost ? `${matchViewControl()}<div class="actions"><button class="primary" data-do="playRound" ${disabled(!connected || busy || !!live)}>${live ? 'Matchday in play…' : event === 'europe' ? `Play ${euroDate(europe.step).round ? `the ${esc(euroDate(europe.step).name.replace(' · ', ', ').replace(/^./, c => c.toLowerCase()))}` : `Champions League matchday ${europe.step + 1}`} →` : event === 'cup' ? `Play the FA Cup ${esc(cupRound.name.toLowerCase())} →` : `Play matchday ${league.round + 1} →`}</button>${premier() && !LeagueCore.eventHasDerby(room.league) ? `<button data-do="skipToDerby" ${disabled(!connected || busy || !!live)}>Skip to the next manager match</button>` : ''}<button class="quiet" data-do="finishLeague" ${disabled(!connected || busy || !!live)}>Simulate remaining season</button></div>`
      : `${matchViewControl()}<p class="hint">Your host kicks off each matchday. Everyone watches it live.</p>`;
    const history = latest > 0 ? `<details class="history"><summary>Previous league results</summary>${Array.from({ length: latest }, (_, index) => latest - 1 - index).map(round => block('league', `Matchday ${round + 1}`, games(round))).join('')}</details>` : '';
    const fixturesPanel = `<section class="panel stack"><div class="row"><h2>${finished ? 'Season complete' : 'Your fixtures'}</h2>${premier() ? `<button class="quiet" data-do="all-fixtures">${allFixtures ? 'Only manager games' : 'Every game'}</button>` : ''}</div>
      ${cupNext || euroNext || windowCard || next !== null ? `<div class="eyebrow">Next up</div>${cupNext}${euroNext}${windowCard}${next !== null ? block('league', `Matchday ${next + 1}${derbyNext ? ' · manager match, played live' : ''}`, games(next), restNote(next)) : ''}` : ''}
      ${controls}
      ${euroLatest || cupLatest || latest >= 0 ? `<div class="eyebrow gap-top">Latest results</div>${euroLatest}${cupLatest}${latest >= 0 ? block('league', `Matchday ${latest + 1}`, games(latest), restNote(latest)) : ''}` : ''}
      ${history}</section>`;
    const tablePanel = `<section class="panel stack"><div class="row"><div><div class="eyebrow">${finished ? 'Final table' : `Matchday ${shown.round}/${count}`}</div><h2 class="gap-top">${finished ? `${esc(rows[0].name)} ${isManager(rows[0].id) || !premier() ? 'are champions!' : 'win the league'}` : 'The league table'}</h2></div><span class="pill">Home & away · 3 points for a win</span></div>${standings(rows)}</section>`;
    return `<div class="stack">${room.league.pending && !live ? halfTimePanel() : ''}${live ? `<section id="live-matchday" class="panel stack live-panel">${liveInner(live)}</section>` : ''}${fixturesPanel}${tablePanel}${scorers.length ? `<section class="panel stack"><h2>Golden boot</h2>${scorers.slice(0, 10).map(scorer => `<div class="sale-row"><strong>${esc(scorer.name)}</strong><span class="price">${scorer.goals} goal${scorer.goals === 1 ? "" : "s"}</span></div>`).join('')}</section>` : ''}${topAssists(shown).length ? `<section class="panel stack"><h2>Most assists</h2>${topAssists(shown).slice(0, 10).map(player => `<div class="sale-row"><strong>${esc(player.name)}</strong><span class="price">${player.assists} assist${player.assists === 1 ? "" : "s"}</span></div>`).join('')}</section>` : ''}<details><summary>Bargains & big spends</summary><div class="gap-top">${report}</div></details></div>`;
  }
  function render() {
    const focus = document.activeElement, focusId = focus?.id, value = focus && ['INPUT', 'SELECT'].includes(focus.tagName) ? focus.value : null;
    const caret = focus?.tagName === 'INPUT' && ['text', 'search'].includes(focus.type) ? [focus.selectionStart, focus.selectionEnd] : null;
    $('#sound-toggle').hidden = !room; $('#sound-toggle').textContent = sound.enabled ? 'Sound on' : 'Sound off'; $('#sound-toggle').setAttribute('aria-pressed', sound.enabled); $('#sound-toggle').dataset.icon = sound.enabled ? '🔊' : '🔇';
    $('#rating-toggle').hidden = !room?.game || !room.isHost; $('#rating-toggle').textContent = showRatings ? 'Hide ratings' : 'Show ratings'; $('#rating-toggle').dataset.icon = showRatings ? '★' : '☆';
    connection();
    $('#app').innerHTML = !room ? screen === 'setup' ? setup() : home() : room.ended ? endedScreen() : room.status === 'lobby' ? lobby() : navigation() + ({ auction: auctionOpen() ? auctionScreen : leagueScreen, teams: teamsScreen, transfers: transfersScreen, league: leagueScreen, cup: room.league?.cup ? cupScreen : leagueScreen, europe: room.league?.europe ? europeScreen : leagueScreen, summary: room.finished ? summaryScreen : leagueScreen }[tab] || auctionScreen)() + roomFooter();
    if (room?.game && tab === 'auction' && auctionOpen()) {
      $('.auction-layout').insertAdjacentHTML('afterend', skippedPlayers());
      if (room.round?.status === 'passed') $('.player-card .eyebrow').textContent = 'SKIPPED · QUEUED FOR LATER';
      if (room.round?.returning) {
        const label = $('.player-card .eyebrow');
        if (label && room.round.status === 'open') label.textContent = clock() < room.round.opensAt ? 'Bringing back a skipped player' : 'BACK FOR BIDDING';
      }
      if (room.game.skipped?.length && room.game.unseenCount === 0 && room.round?.status !== 'open') {
        const reveal = $('[data-do=reveal]'); if (reveal) reveal.textContent = 'Auction next skipped player →';
      }
    }
    if (room?.league && tab === 'league') {
      $('.scroll-table').classList.toggle('full-table', fullStats);
      $('.scroll-table').insertAdjacentHTML('afterend', `<button class="quiet mobile-stats" data-do="table-stats">${fullStats ? 'Show compact table' : 'Show full stats'}</button>`);
    }
    if (focusId) { const next = document.getElementById(focusId); if (next && !next.disabled) { if (value !== null && focusId !== 'bid-value') next.value = value; next.focus({ preventScroll: true }); if (caret) next.setSelectionRange(...caret); } }
    updateTimer();
  }
  function updateLive() {
    const live = liveNow(), key = live ? `${room.id}:${live.round}:${live.startsAt}` : null;
    if (key !== liveKey) {
      if (liveKey && !key) { liveKey = null; sound.whistle(); if (room.league?.pending) tab = 'league'; if (summaryPending) { summaryPending = false; tab = 'summary'; } render(); return; }
      liveKey = key; shownMinute = -1; liveGoals = goalsNow(live);
      if (liveClock(live) - (live.from ?? 0) < 2) sound.whistle();
    }
    if (!live) return;
    // Refresh the score, clock and commentary whenever the minute or the shown events change.
    let minute = `${liveMinute(live)}:${pensShown(live)}`;
    if (live.view === 'pitch') { const watched = watchedFixture(live), now = fixtureClock(live, watched); minute = `${Math.floor(now)}:${timelineFor(live, watched).events.filter(event => event.abs <= now).length}:${watched.id}:${pensShown(live)}`; }
    if (minute === shownMinute) return;
    shownMinute = minute;
    const goals = goalsNow(live); if (goals > liveGoals) { if (live.view === 'pitch') sound.roar(); else sound.goal(); } liveGoals = goals;
    const head = document.getElementById('live-head'), rest = document.getElementById('live-rest');
    if (head && rest) { head.innerHTML = liveHead(live); rest.innerHTML = liveRest(live); }
    if (live.view === 'pitch' && !frame) frame = requestAnimationFrame(animate);
  }
  function updateTimer() {
    updateLive();
    const round = room?.round;
    if (round?.status === 'open' && clock() >= round.opensAt && revealDrawn !== round.id) { revealDrawn = round.id; if (tab === 'auction') render(); return; }
    const timer = $('#timer'); if (!timer || !round) return;
    const seconds = round.deadline ? Math.max(0, Math.ceil((round.deadline - clock()) / 1000)) : null;
    timer.textContent = round.status !== 'open' ? 'Ended' : clock() < round.opensAt ? 'Revealing' : seconds === null ? 'Waiting' : seconds === 0 ? 'Settling…' : `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
    timer.classList.toggle('urgent', seconds !== null && seconds <= 10 && round.status === 'open');
    if (seconds === 0) $('#bid-form')?.querySelectorAll('button,input').forEach(element => { element.disabled = true; });
  }
  // Two designs: the elegant one by default, the classic one as a backup. Saved per device.
  const designLabel = () => { const classic = document.getElementById('ui-elegant').disabled; $('#design-toggle').textContent = classic ? '◐ Classic' : '◑ Elegant'; $('#design-toggle').dataset.icon = classic ? '◐' : '◑'; $('#design-toggle').setAttribute('aria-label', `Design: ${classic ? 'classic' : 'elegant'}. Tap to switch.`); };
  $('#design-toggle').addEventListener('click', () => { const sheet = document.getElementById('ui-elegant'); sheet.disabled = !sheet.disabled; try { localStorage.setItem('touchline-ui', sheet.disabled ? 'classic' : 'elegant'); } catch {} designLabel(); });
  designLabel();
  $('#sound-toggle').addEventListener('click', () => { sound.toggle(); render(); });
  document.addEventListener('pointerdown', () => sound.unlock(), true);
  $('#rating-toggle').addEventListener('click', () => action('ratings', { show: !showRatings }));
  $('#app').addEventListener('change', event => {
    if (event.target.form?.id === 'rules-form') queueMicrotask(queueRules);
    if (event.target.name === 'subs') { const form = event.target.form; form?.querySelectorAll('#capacity option').forEach(option => { option.textContent = `${option.value} managers · ${option.value * (event.target.checked ? 16 : 11)} players`; }); }
    if (event.target.id === 'my-formation') action('formation', { formation: event.target.value });
    if (event.target.name === 'sub-off') selectedOff = event.target.value;
    if (event.target.name === 'sub-on') selectedOn = event.target.value;
  });
  $('#app').addEventListener('input', event => {
    if (event.target.id === 'bid-value') bidText = event.target.value;
    if (event.target.form?.id === 'rules-form') queueMicrotask(queueRules);
    if (['season-from', 'season-to', 'rating-min', 'rating-max'].includes(event.target.id)) {
      const seasonInput = event.target.id.startsWith('season'), low = $(seasonInput ? '#season-from' : '#rating-min'), high = $(seasonInput ? '#season-to' : '#rating-max');
      if (+low.value > +high.value) (event.target === low ? high : low).value = event.target.value;
      $(seasonInput ? '#season-label' : '#rating-label').textContent = seasonInput ? `${seasons[+low.value]} – ${seasons[+high.value]}` : `${low.value} – ${high.value}`;
    }
  });
  $('#app').addEventListener('submit', async event => {
    event.preventDefault(); const form = event.target;
    if (form.id === 'rules-form') { queueRules(); clearTimeout(rulesTimer); saveRules(); return; }
    if (form.id === 'bid-form') {
      const value = $('#bid-value').value, price = Number(value);
      if (value === '' || !Number.isInteger(price) || price < 0) return toast('Bids are whole millions, e.g. 12 for £12m.');
      return action('bid', { price });
    }
    if (busy) return;
    const data = new FormData(form), displayName = String(data.get('name') || '').trim(); storage.set('name', displayName);
    let body;
    if (form.id === 'join-form') body = { name: displayName, code: String(data.get('code') || '') };
    else if (form.id === 'create-form') body = { name: displayName, capacity: +data.get('capacity'), config: { formation: data.get('formation'), mode: data.get('mode'), seasonFrom: seasons[+data.get('seasonFrom')], seasonTo: seasons[+data.get('seasonTo')], ratingMin: +data.get('ratingMin'), ratingMax: +data.get('ratingMax'), devMode: data.get('devMode') === 'on', subs: data.get('subs') === 'on', form: data.get('form') === 'on', cup: data.get('cup') === 'on', europe: data.get('europe') === 'on', chemistry: data.get('chemistry') === 'on', january: data.get('january') === 'on', competition: data.get('competition') === 'premier' ? 'premier' : 'friends' } };
    else return;
    busy = true; form.querySelector('button[type=submit],button:not([type])').disabled = true;
    try { await api(form.id === 'join-form' ? '/api/join' : '/api/create', body); connect(); }
    catch (error) { toast(error.message); }
    finally { busy = false; if (room) render(); else form.querySelector('button[type=submit],button:not([type])').disabled = false; }
  });
  $('#app').addEventListener('click', async event => {
    const button = event.target.closest('[data-do]'); if (!button || button.disabled) return;
    const type = button.dataset.do, id = button.dataset.id;
    if (type === 'setup' || type === 'home') { screen = type; render(); return; }
    if (type === 'tab') { tab = id; render(); window.scrollTo({ top: 0 }); return; }
    if (type === 'table-stats') { fullStats = !fullStats; render(); return; }
    if (type === 'team') { teamId = id; tab = 'teams'; selectedSlot = null; render(); window.scrollTo({ top: 0 }); return; }
    if (type === 'select-player') {
      if (selectedSlot === null) { toast('Tap a position on the pitch first, or drag this player onto it.'); return; }
      const slot = selectedSlot; selectedSlot = null; return action('place', { playerId: id, slot });
    }
    if (type === 'slot') {
      // Position first: choose a spot, then a player. A second spot moves or swaps.
      const board = room.game.managers.find(manager => manager.id === teamId).board, slot = +id, from = selectedSlot;
      if (from === null || from === slot) { selectedSlot = from === slot ? null : slot; render(); return; }
      selectedSlot = null;
      if (board[from]) return action('place', { playerId: board[from], slot });
      if (board[slot]) return action('place', { playerId: board[slot], slot: from });
      selectedSlot = slot; render(); return;
    }
    if (type === 'unplace') { selectedSlot = null; return action(type, { playerId: id }); }
    if (type === 'clearBoard') { selectedSlot = null; return action(type); }
    if (type === 'increment') { const min = minBid(room), value = Math.floor(Number(bidText)); bidText = String(Number.isFinite(value) && value >= min ? value + +id : min + +id); $('#bid-value').value = bidText; return; }
    if (type === 'copy-code' || type === 'share') {
      const url = `${location.origin}/?code=${room.code}`;
      // Straight to the clipboard (no share sheet); the button confirms it.
      const text = type === 'share' ? url : room.code, button = event.target.closest('button');
      let copied = false;
      try { await navigator.clipboard.writeText(text); copied = true; } catch {
        const field = document.createElement('textarea'); field.value = text; field.setAttribute('readonly', ''); field.style.position = 'fixed'; field.style.opacity = '0'; document.body.appendChild(field); field.select();
        try { copied = document.execCommand('copy'); } catch {} field.remove();
      }
      if (!copied) { toast(`Copy this: ${text}`); return; }
      if (button) { const label = button.textContent; button.textContent = 'Copied ✓'; button.classList.add('copied'); setTimeout(() => { if (button.isConnected) { button.textContent = label; button.classList.remove('copied'); } }, 1800); }
      toast(type === 'share' ? 'Invite link copied' : 'Room code copied');
      return;
    }
    if (type === 'endGame') { if (!endArmed) { endArmed = true; render(); setTimeout(() => { if (endArmed) { endArmed = false; render(); } }, 4000); return; } endArmed = false; return action('endGame'); }
    if (type === 'leave') { leaveRoom(); render(); return; }
    if (type === 'all-fixtures') { allFixtures = !allFixtures; render(); return; }
    if (type === 'pick-kit') return action('kit', { kit: id });
    if (type === 'squad-filter') { squadFilter = id; render(); return; }
    if (type === 'ht-slot' || type === 'ht-bench') {
      // Tap a player, then another: two on the pitch swap places; a pitch player and a substitute make a change.
      if (busy || !connected) return;
      const first = halfSelected;
      if (!first || first.id === id) { halfSelected = first?.id === id ? null : { id, bench: type === 'ht-bench' }; render(); return; }
      halfSelected = null;
      if (!first.bench && type === 'ht-slot') return action('swapHalf', { swap: [first.id, id] });
      if (!first.bench && type === 'ht-bench') return action('substitute', { off: first.id, on: id });
      if (first.bench && type === 'ht-slot') return action('substitute', { off: id, on: first.id });
      halfSelected = { id, bench: true }; render(); return;
    }
    if (type === 'make-sub') { if (!selectedOff || !selectedOn) return toast('Pick a player to come off and one to come on.'); const off = selectedOff, on = selectedOn; selectedOff = selectedOn = null; return action('substitute', { off, on }); }
    if (type === 'ready-half') return action('readyHalf', { ready: !room.league.pending?.ready?.[room.me] });
    if (type === 'resume' && resumable) { const id = resumable.id; busy = true; render(); try { await api(`/api/room/${id}`); connect(); } catch (error) { toast(error.message); storage.set('room', null); resumable = null; } finally { busy = false; render(); } return; }
    if (type === 'forget') { storage.set('room', null); resumable = null; render(); return; }
    if (type === 'watch') { watchFixture = id; shownMinute = -1; updateLive(); return; }
    if (type === 'matchView') return action('matchView', { view: id });
    if (type === 'rematch') {
      if (busy) return;
      busy = true; render();
      try { await api('/api/rematch', { roomId: room.id }); connect(); } catch (error) { toast(error.message); } finally { busy = false; render(); }
      return;
    }
    if (type === 'ready') return action(type, { ready: !room.members.find(member => member.managerId === room.me).ready });
    if (type === 'kick') return action(type, { managerId: id });
    if (type === 'transferHost') return action(type, { managerId: $('#next-host').value });
    return action(type);
  });
  function endDrag() {
    if (!drag) return;
    clearTimeout(drag.timer); drag.ghost?.remove(); document.querySelector('.drop-over')?.classList.remove('drop-over');
    document.body.classList.remove('dragging'); drag = null;
  }
  const dropTarget = event => { const element = document.elementFromPoint(event.clientX, event.clientY); return element?.closest('[data-drop-slot]') || element?.closest('[data-drop-squad]') || null; };
  // Pointer events cover mouse and touch. Re-renders can replace the dragged element, so track the player id.
  $('#app').addEventListener('pointerdown', event => {
    const source = event.target.closest('[data-drag-id]');
    if (!source || source.disabled || event.button > 0) return;
    endDrag();
    // Touch drags from the squad list need a short hold so the list can still scroll.
    const immediate = event.pointerType !== 'touch' || source.classList.contains('slot');
    drag = { id: source.dataset.dragId, label: source.dataset.dragLabel, line: source.dataset.dragLine, pointerId: event.pointerId, x: event.clientX, y: event.clientY, ready: immediate, active: false };
    if (!immediate) drag.timer = setTimeout(() => { if (drag) { drag.ready = true; navigator.vibrate?.(12); } }, 170);
  });
  window.addEventListener('pointermove', event => {
    if (!drag || event.pointerId !== drag.pointerId) return;
    if (!drag.active) {
      if (Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 6) return;
      if (!drag.ready) { endDrag(); return; }
      drag.active = true; document.body.classList.add('dragging');
      drag.ghost = Object.assign(document.createElement('div'), { className: `drag-ghost line-${drag.line}`, textContent: drag.label });
      document.body.append(drag.ghost);
    }
    drag.ghost.style.left = `${event.clientX}px`; drag.ghost.style.top = `${event.clientY}px`;
    const over = dropTarget(event), previous = document.querySelector('.drop-over');
    if (previous !== over) { previous?.classList.remove('drop-over'); over?.classList.add('drop-over'); }
  });
  window.addEventListener('pointerup', event => {
    if (!drag || event.pointerId !== drag.pointerId) return;
    const { id, active } = drag, target = active && dropTarget(event);
    endDrag();
    if (!active) return;
    suppressClick = true; setTimeout(() => { suppressClick = false; }, 60);
    const board = room?.game?.managers.find(manager => manager.id === room.me)?.board;
    if (!board || room.league) return;
    selectedSlot = null;
    if (target && target.dataset.dropSlot !== undefined) { const slot = +target.dataset.dropSlot; if (board[slot] !== id) action('place', { playerId: id, slot }); else render(); }
    else if (target && board.includes(id)) action('unplace', { playerId: id });
    else render();
  });
  window.addEventListener('pointercancel', endDrag);
  document.addEventListener('touchmove', event => { if (drag?.ready) event.preventDefault(); }, { passive: false });
  $('#app').addEventListener('click', event => { if (suppressClick) { suppressClick = false; event.stopPropagation(); event.preventDefault(); } }, true);
  // Play again moves the whole room: when anyone starts the rematch, everyone else joins its lobby.
  async function followNext() {
    if (!room?.next || !room.finished || busy) return;
    busy = true;
    try { await api('/api/rematch', { roomId: room.id }); connect(); toast('Everyone’s heading to the new lobby.'); }
    catch (error) { toast(error.message); } finally { busy = false; render(); }
  }
  function leaveRoom() {
    clearTimeout(reconnectTimer); if (socket) { socket.onclose = null; socket.close(); }
    socket = null; room = null; connected = false; storage.set('room', null); rulesDraft = null; rulesState = ''; clearTimeout(rulesTimer); resumable = null;
    try { sessionStorage.removeItem('touchline-online-tab-room'); } catch {} screen = 'home'; tab = 'auction'; liveKey = null; summaryPending = false;
    history.replaceState(null, '', '/');
  }
  // Look at a saved room without entering it, so the home screen can offer to rejoin.
  async function peek(id, code) {
    try {
      const response = await fetch(`/api/room/${id}`, { credentials: 'same-origin' });
      if ([403, 404].includes(response.status)) { storage.set('room', null); return; }
      const saved = (await response.json()).room;
      if (!saved) return;
      const stage = saved.status === 'lobby' ? 'Lobby' : saved.finished ? 'Season finished' : saved.league ? `League · matchday ${saved.league.round}` : saved.status === 'complete' ? 'Auction finished' : 'Auction in progress';
      resumable = { id, code: saved.code, label: `${stage} · ${saved.members.length}/${saved.capacity} managers` };
    } catch {}
  }
  async function init() {
    try {
      // Read the invite code first: restoring a saved room rewrites the address bar.
      const code = new URLSearchParams(location.search).get('code'), name = storage.get('name');
      const results = await Promise.all([api('/api/session', {}), api('/api/options')]); seasons = results[1].seasons;
      const id = storage.get('room');
      let tabRoom = null; try { tabRoom = sessionStorage.getItem('touchline-online-tab-room'); } catch {}
      if (id && tabRoom === id) { try { await api(`/api/room/${id}`); } catch (error) { if ([403, 404].includes(error.status)) storage.set('room', null); toast(error.message); } }
      else if (id) await peek(id, code);
      if (resumable && resumable.code === code) history.replaceState(null, '', '/');
      if (room?.finished && room.next && !code) { await followNext(); return; }
      // An invite link for a different room replaces the saved one, joining its lobby when we know the name.
      if (/^\d{4}$/.test(code || '') && room?.code !== code && resumable?.code !== code) {
        if (room) { leaveRoom(); history.replaceState(null, '', `/?code=${code}`); }
        if (name) { try { await api('/api/join', { name, code }); } catch (error) { toast(error.message); } }
      }
      if (room) connect();
      render();
    } catch (error) { $('#app').innerHTML = `<div class="panel stack error-panel"><h2>Couldn’t reach the game server</h2><p>${esc(error.message)}</p><p>Online play needs the Node server. Locally, run <strong>npm start</strong> and open <a href="http://localhost:4174">localhost:4174</a>.</p><button onclick="location.reload()">Try again</button></div>`; }
  }
  setInterval(updateTimer, 200);
  setInterval(() => { if (room && connected) api('/api/clock').catch(() => {}); }, 30000);
  window.addEventListener('online', () => { if (room && !connected) connect(); });
  init();
})();
