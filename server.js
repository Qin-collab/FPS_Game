const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');
const { performance } = require('perf_hooks');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: '*' },
  perMessageDeflate: false,
  httpCompression: false,
});

app.use(express.static(path.join(__dirname, 'public')));

const TICK_RATE = 20;
const TICK_MS = 1000 / TICK_RATE;
const MAP_SIZE = 80;
const MAP_HALF = MAP_SIZE / 2;
const MAX_HP = 100;
const RESPAWN_TIME = 3000;
const BULLET_DAMAGE = 25;
const MOVE_SPEED = 0.3;
const GRAVITY = 0.008;
const JUMP_VEL = 0.15;
const GROUND_Y = 1.6;
const PLAYER_RADIUS = 0.4;
const HIT_RADIUS_SQ = 2.25; // 1.5^2, avoid sqrt in hit detection

const GAME_DURATION = 600000; // 10 minutes in ms
const INTERMISSION = 5000;    // 5 seconds between rounds

let gameStartTime = Date.now();
let gameEndTime = gameStartTime + GAME_DURATION;
let gamePhase = 'playing'; // 'playing' | 'intermission'

const players = {};

const spawns = [
  { x: 0, y: 1.6, z: 0 },
  { x: 30, y: 1.6, z: 30 },
  { x: -30, y: 1.6, z: -30 },
  { x: 30, y: 1.6, z: -30 },
  { x: -30, y: 1.6, z: 30 },
  { x: 0, y: 1.6, z: 40 },
  { x: 0, y: 1.6, z: -40 },
  { x: 40, y: 1.6, z: 0 },
  { x: -40, y: 1.6, z: 0 },
];

const wallDefs = [
  { x: 15, z: 15, w: 6, h: 4, d: 1 },
  { x: 15, z: 15, w: 1, h: 4, d: 6 },
  { x: -15, z: -15, w: 6, h: 4, d: 1 },
  { x: -15, z: -15, w: 1, h: 4, d: 6 },
  { x: 15, z: -15, w: 1, h: 4, d: 8 },
  { x: -15, z: 15, w: 8, h: 4, d: 1 },
  { x: 0, z: 25, w: 10, h: 3, d: 1 },
  { x: 0, z: -25, w: 10, h: 3, d: 1 },
  { x: 25, z: 0, w: 1, h: 3, d: 10 },
  { x: -25, z: 0, w: 1, h: 3, d: 10 },
  { x: 35, z: 20, w: 4, h: 5, d: 4 },
  { x: -35, z: -20, w: 4, h: 5, d: 4 },
  { x: -35, z: 20, w: 4, h: 5, d: 4 },
  { x: 35, z: -20, w: 4, h: 5, d: 4 },
  { x: 0, z: 0, w: 3, h: 2, d: 3 },
];

// Pre-compute AABB for each wall
const walls = wallDefs.map(w => ({
  x: w.x, z: w.z, w: w.w, h: w.h, d: w.d,
  minX: w.x - w.w / 2 - PLAYER_RADIUS,
  maxX: w.x + w.w / 2 + PLAYER_RADIUS,
  minZ: w.z - w.d / 2 - PLAYER_RADIUS,
  maxZ: w.z + w.d / 2 + PLAYER_RADIUS,
}));

const wallsForClient = wallDefs.map(w => ({ x: w.x, y: w.h / 2, z: w.z, w: w.w, h: w.h, d: w.d }));

function getSpawnPoint() {
  return spawns[Math.floor(Math.random() * spawns.length)];
}

function startNewRound() {
  gameStartTime = Date.now();
  gameEndTime = gameStartTime + GAME_DURATION;
  gamePhase = 'playing';

  for (const id in players) {
    const p = players[id];
    p.score = 0;
    p.kills = 0;
    p.deaths = 0;
    p.hp = MAX_HP;
    p.alive = true;
    if (p.respawnTimer) clearTimeout(p.respawnTimer);
    p.respawnTimer = null;
    const spawn = getSpawnPoint();
    p.x = spawn.x; p.y = spawn.y; p.z = spawn.z;
    p.vx = 0; p.vy = 0; p.vz = 0;
  }

  io.emit('roundStart', { duration: GAME_DURATION });
}

function endRound() {
  gamePhase = 'intermission';

  const rankings = Object.values(players)
    .map(p => ({ id: p.id, name: p.name, score: p.score, kills: p.kills, deaths: p.deaths, team: p.team }))
    .sort((a, b) => b.score - a.score);

  io.emit('gameOver', { rankings });

  setTimeout(() => {
    if (Object.keys(players).length > 0) {
      startNewRound();
    }
  }, INTERMISSION);
}

io.on('connection', (socket) => {
  console.log(`Player connected: ${socket.id}`);

  const spawn = getSpawnPoint();
  players[socket.id] = {
    id: socket.id,
    name: `Player${Math.floor(Math.random() * 9999)}`,
    x: spawn.x, y: spawn.y, z: spawn.z,
    vx: 0, vy: 0, vz: 0,
    rotY: 0, rotX: 0,
    hp: MAX_HP,
    alive: true,
    score: 0,
    kills: 0,
    deaths: 0,
    respawnTimer: null,
    lastShot: 0,
    team: Math.random() < 0.5 ? 'red' : 'blue',
  };

  socket.emit('init', {
    id: socket.id,
    walls: wallsForClient,
    mapSize: MAP_SIZE,
    gameEndTime,
    gamePhase,
  });

  socket.on('setName', (name) => {
    if (players[socket.id]) {
      players[socket.id].name = (name || '').substring(0, 16) || 'Player';
    }
  });

  socket.on('input', (data) => {
    const p = players[socket.id];
    if (!p || !p.alive || gamePhase !== 'playing') return;

    const forwardX = -Math.sin(p.rotY);
    const forwardZ = -Math.cos(p.rotY);
    const rightX = Math.cos(p.rotY);
    const rightZ = -Math.sin(p.rotY);

    let dx = 0, dz = 0;
    if (data.forward)  { dx += forwardX; dz += forwardZ; }
    if (data.backward) { dx -= forwardX; dz -= forwardZ; }
    if (data.left)     { dx -= rightX;  dz -= rightZ; }
    if (data.right)    { dx += rightX;  dz += rightZ; }

    if (dx !== 0 || dz !== 0) {
      const len = Math.sqrt(dx * dx + dz * dz);
      const inv = MOVE_SPEED / len;
      dx *= inv;
      dz *= inv;
    }

    if (data.jump && p.y <= GROUND_Y + 0.01) {
      p.vy = JUMP_VEL;
    }

    p.vx = dx;
    p.vz = dz;
    p.rotY = data.rotY || 0;
    p.rotX = data.rotX || 0;
  });

  socket.on('shoot', (data) => {
    const p = players[socket.id];
    if (!p || !p.alive || gamePhase !== 'playing') return;

    const now = performance.now();
    if (now - p.lastShot < 150) return;
    p.lastShot = now;

    const ox = p.x, oy = p.y, oz = p.z;
    const dx = data.dirX, dy = data.dirY, dz = data.dirZ;

    let closestId = null;
    let closestT = Infinity;

    const idArray = Object.keys(players);
    for (let i = 0, len = idArray.length; i < len; i++) {
      const oid = idArray[i];
      if (oid === socket.id) continue;
      const other = players[oid];
      if (!other.alive) continue;

      const ex = other.x - ox;
      const ey = other.y - oy;
      const ez = other.z - oz;

      const t = ex * dx + ey * dy + ez * dz;
      if (t < 0 || t > 200) continue;

      const cx = ox + dx * t;
      const cy = oy + dy * t;
      const cz = oz + dz * t;

      const ddx = cx - other.x;
      const ddy = cy - other.y;
      const ddz = cz - other.z;
      const distSq = ddx * ddx + ddy * ddy + ddz * ddz;

      if (distSq < HIT_RADIUS_SQ && t < closestT) {
        closestT = t;
        closestId = oid;
      }
    }

    if (closestId) {
      const target = players[closestId];
      target.hp -= BULLET_DAMAGE;

      io.emit('hit', {
        shooterId: socket.id,
        targetId: closestId,
        hp: target.hp,
      });

      if (target.hp <= 0) {
        target.hp = 0;
        target.alive = false;
        target.deaths++;
        p.kills++;
        p.score += 100;

        io.emit('kill', {
          killerId: socket.id,
          killerName: p.name,
          victimId: closestId,
          victimName: target.name,
        });

        target.respawnTimer = setTimeout(() => {
          if (gamePhase !== 'playing') return;
          const spawn = getSpawnPoint();
          target.x = spawn.x;
          target.y = spawn.y;
          target.z = spawn.z;
          target.hp = MAX_HP;
          target.alive = true;
          io.to(target.id).emit('respawn');
        }, RESPAWN_TIME);
      }
    }
  });

  socket.on('disconnect', () => {
    console.log(`Player disconnected: ${socket.id}`);
    if (players[socket.id] && players[socket.id].respawnTimer) {
      clearTimeout(players[socket.id].respawnTimer);
    }
    delete players[socket.id];
    io.emit('playerLeft', { id: socket.id });

    if (Object.keys(players).length === 0 && gamePhase === 'playing') {
      // Don't end round if no players, just wait
    }
  });
});

// Physics tick
function physicsTick() {
  const ids = Object.keys(players);
  for (let i = 0, len = ids.length; i < len; i++) {
    const p = players[ids[i]];
    if (!p.alive) continue;

    p.vy -= GRAVITY;
    p.x += p.vx;
    p.y += p.vy;
    p.z += p.vz;

    if (p.y < GROUND_Y) {
      p.y = GROUND_Y;
      p.vy = 0;
    }

    if (p.x < -MAP_HALF) p.x = -MAP_HALF;
    else if (p.x > MAP_HALF) p.x = MAP_HALF;
    if (p.z < -MAP_HALF) p.z = -MAP_HALF;
    else if (p.z > MAP_HALF) p.z = MAP_HALF;

    for (let j = 0, wLen = walls.length; j < wLen; j++) {
      const w = walls[j];
      if (p.x > w.minX && p.x < w.maxX &&
          p.z > w.minZ && p.z < w.maxZ) {
        const oL = p.x - w.minX;
        const oR = w.maxX - p.x;
        const oF = p.z - w.minZ;
        const oB = w.maxZ - p.z;
        const min = Math.min(oL, oR, oF, oB);
        if (min === oL) p.x = w.minX;
        else if (min === oR) p.x = w.maxX;
        else if (min === oF) p.z = w.minZ;
        else p.z = w.maxZ;
      }
    }
  }
}

// Broadcast state
function broadcastState() {
  if (gamePhase === 'playing') {
    const now = Date.now();
    if (now >= gameEndTime) {
      endRound();
      return;
    }
  }

  const ids = Object.keys(players);
  const len = ids.length;
  const state = new Array(len);

  for (let i = 0; i < len; i++) {
    const p = players[ids[i]];
    state[i] = [
      ids[i],
      +p.x.toFixed(2),
      +p.y.toFixed(2),
      +p.z.toFixed(2),
      +p.rotY.toFixed(3),
      +p.rotX.toFixed(3),
      p.hp,
      p.alive ? 1 : 0,
      p.name,
      p.team,
      p.score,
      p.kills,
      p.deaths,
    ];
  }

  io.volatile.emit('state', state);

  // Send timer every second (lightweight)
  if (gamePhase === 'playing') {
    const remaining = Math.max(0, gameEndTime - Date.now());
    io.volatile.emit('timer', { remaining, phase: gamePhase });
  }
}

// Optimized game loop using setImmediate
let lastTick = performance.now();
let accumulator = 0;

function gameLoop() {
  const now = performance.now();
  const delta = now - lastTick;
  lastTick = now;
  accumulator += delta;

  while (accumulator >= TICK_MS) {
    physicsTick();
    accumulator -= TICK_MS;
  }

  broadcastState();
  setImmediate(gameLoop);
}

setImmediate(gameLoop);

const PORT = process.env.PORT || 3000;
server.listen(PORT, '0.0.0.0', () => {
  console.log(`\n  FPS Game Server running on http://0.0.0.0:${PORT}`);
  console.log(`  Local:  http://localhost:${PORT}`);
  console.log(`  Other players can connect via your IP`);
  console.log(`  Round duration: ${GAME_DURATION / 1000}s\n`);
});
