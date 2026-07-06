let scene, camera, renderer;
let socket, myId;
let playerMeshes = {};
let walls = [];
let wallDefs = [];
let curMapSize = 80;
let moveForward = false, moveBackward = false, moveLeft = false, moveRight = false;
let jumpPressed = false;
let mouseDown = false;
let fireMode = 'auto';
let yaw = 0, pitch = 0;
let isLocked = false;
let lastShotTime = 0;
let myState = null;
let lastServerState = null;
let timeRemaining = 0;
let gameRunning = false;
let minimapCanvas, minimapCtx;
let lastFrameTime = 0;
let controlMode = 'pc';
let touchSensitivity = 0.004;

const MOUSE_SENSITIVITY = 0.002;

document.getElementById('control-mode').addEventListener('change', function() {
  const isTouch = this.value === 'touch';
  document.getElementById('touch-sensitivity-group').style.display = isTouch ? 'block' : 'none';
  document.getElementById('controls-pc').style.display = isTouch ? 'none' : 'block';
  document.getElementById('controls-touch').style.display = isTouch ? 'block' : 'none';
});

function joinGame() {
  const name = document.getElementById('player-name').value.trim() || 'Player';
  let ip = document.getElementById('server-ip').value.trim() || window.location.host;
  if (!ip.includes(':')) ip += ':3000';

  controlMode = document.getElementById('control-mode').value;
  const sensVal = document.getElementById('touch-sensitivity').value;
  touchSensitivity = sensVal === 'low' ? 0.002 : sensVal === 'high' ? 0.008 : 0.004;

  document.getElementById('menu-screen').style.display = 'none';
  document.getElementById('game-container').style.display = 'block';

  socket = io(`http://${ip}`, { reconnection: true, reconnectionDelay: 1000 });

  socket.on('connect', () => {
    socket.emit('setName', name);
    gameRunning = true;
  });

  socket.on('connect_error', () => {
    alert('无法连接到服务器');
    document.getElementById('menu-screen').style.display = 'flex';
    document.getElementById('game-container').style.display = 'none';
  });

  socket.on('init', (data) => {
    myId = data.id;
    initScene(data.walls, data.mapSize);
    initControls();
    initMinimap();
    if (controlMode === 'touch') {
      initTouchControls();
      document.getElementById('touch-controls').style.display = 'block';
    }
    if (data.gameEndTime) {
      timeRemaining = Math.max(0, data.gameEndTime - Date.now());
    }
    gameRunning = data.gamePhase === 'playing';
    requestAnimationFrame(animate);
  });

  socket.on('state', (stateArr) => {
    const state = {};
    for (let i = 0; i < stateArr.length; i++) {
      const s = stateArr[i];
      state[s[0]] = {
        x: s[1], y: s[2], z: s[3],
        rotY: s[4], rotX: s[5],
        hp: s[6], alive: s[7] === 1,
        name: s[8], team: s[9],
        score: s[10], kills: s[11], deaths: s[12],
      };
    }

    lastServerState = state;

    for (const id in state) {
      const s = state[id];
      if (id === myId) {
        myState = s;
        camera.position.set(s.x, s.y, s.z);
        continue;
      }
      const mesh = playerMeshes[id];
      if (mesh) {
        mesh.position.set(s.x, s.y, s.z);
        mesh.rotation.set(0, s.rotY, 0);
        const hpFill = mesh.getObjectByName('hpFill');
        if (hpFill) {
          const ratio = Math.max(0, s.hp / 100);
          hpFill.scale.x = ratio;
          hpFill.position.x = -(1 - ratio) * 0.5;
        }
        const hpBar = mesh.getObjectByName('hpBar');
        if (hpBar) hpBar.visible = s.alive;
        const ns = mesh.getObjectByName('nameSprite');
        if (ns) ns.visible = s.alive;
      } else if (s.alive) {
        createPlayerMesh(id, s);
      }
    }

    for (const id in playerMeshes) {
      if (!state[id]) {
        scene.remove(playerMeshes[id]);
        delete playerMeshes[id];
      }
    }

    if (myState) updateHUD(myState);
    if (state) updateLeaderboard(state);
  });

  socket.on('timer', (data) => {
    timeRemaining = data.remaining;
  });

  socket.on('roundStart', () => {
    gameRunning = true;
    document.getElementById('game-over-screen').style.display = 'none';
    document.getElementById('death-screen').style.display = 'none';
    timeRemaining = 600000;
  });

  socket.on('gameOver', (data) => {
    gameRunning = false;
    showGameOver(data.rankings);
  });

  socket.on('playerLeft', (data) => {
    if (playerMeshes[data.id]) {
      scene.remove(playerMeshes[data.id]);
      delete playerMeshes[data.id];
    }
  });

  socket.on('hit', (data) => {
    if (data.targetId === myId) showDamageOverlay();
    if (data.shooterId === myId) showHitMarker();
  });

  socket.on('kill', (data) => {
    addKillFeed(data.killerName, data.victimName);
    if (data.victimId === myId) showDeathScreen(data.killerName);
  });

  socket.on('respawn', () => {
    hideDeathScreen();
  });
}

function initScene(wallsData, mSize) {
  curMapSize = mSize;
  wallDefs = wallsData;
  scene = new THREE.Scene();
  scene.background = new THREE.Color(0x1a1a2e);
  scene.fog = new THREE.FogExp2(0x1a1a2e, 0.008);

  camera = new THREE.PerspectiveCamera(75, window.innerWidth / window.innerHeight, 0.1, 500);
  camera.position.set(0, 1.6, 0);

  renderer = new THREE.WebGLRenderer({ canvas: document.getElementById('game-canvas'), antialias: true });
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;

  scene.add(new THREE.AmbientLight(0x404060, 0.6));

  const dirLight = new THREE.DirectionalLight(0xffffff, 0.8);
  dirLight.position.set(50, 100, 50);
  dirLight.castShadow = true;
  dirLight.shadow.mapSize.set(2048, 2048);
  dirLight.shadow.camera.near = 0.5;
  dirLight.shadow.camera.far = 300;
  dirLight.shadow.camera.left = -60;
  dirLight.shadow.camera.right = 60;
  dirLight.shadow.camera.top = 60;
  dirLight.shadow.camera.bottom = -60;
  scene.add(dirLight);

  scene.add(new THREE.HemisphereLight(0x444488, 0x223344, 0.4));

  const groundMat = new THREE.MeshStandardMaterial({ color: 0x2a2a3e, roughness: 0.9 });
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(mSize, mSize), groundMat);
  ground.rotation.x = -Math.PI / 2;
  ground.receiveShadow = true;
  scene.add(ground);

  scene.add(new THREE.GridHelper(mSize, 40, 0x333355, 0x222244));

  const wallColors = [0x445566, 0x556677, 0x667788, 0x4a5a6a, 0x5a6a7a];
  wallsData.forEach((w, i) => {
    const geo = new THREE.BoxGeometry(w.w, w.h, w.d);
    const mat = new THREE.MeshStandardMaterial({ color: wallColors[i % wallColors.length], roughness: 0.7, metalness: 0.1 });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(w.x, w.y, w.z);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    scene.add(mesh);
    walls.push(mesh);

    const edges = new THREE.LineSegments(
      new THREE.EdgesGeometry(geo),
      new THREE.LineBasicMaterial({ color: 0x667788, transparent: true, opacity: 0.3 })
    );
    mesh.add(edges);
  });

  const boundary = new THREE.Mesh(
    new THREE.BoxGeometry(mSize, 0.5, mSize),
    new THREE.MeshStandardMaterial({ color: 0x333355, roughness: 0.9, transparent: true, opacity: 0.3 })
  );
  boundary.position.y = -0.25;
  boundary.receiveShadow = true;
  scene.add(boundary);

  window.addEventListener('resize', () => {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
  });
}

function initMinimap() {
  minimapCanvas = document.getElementById('minimap');
  minimapCtx = minimapCanvas.getContext('2d');
}

function renderMinimap() {
  if (!minimapCtx || !myState || !lastServerState) return;

  const ctx = minimapCtx;
  const size = 180;
  const half = size / 2;
  const scale = size / curMapSize;
  const px = myState.x;
  const pz = myState.z;

  ctx.clearRect(0, 0, size, size);

  ctx.fillStyle = 'rgba(10, 12, 20, 0.85)';
  ctx.fillRect(0, 0, size, size);

  ctx.save();
  ctx.translate(half, half);

  ctx.strokeStyle = 'rgba(100, 120, 160, 0.3)';
  ctx.lineWidth = 0.5;
  for (let g = -40; g <= 40; g += 10) {
    const sx = (g - px) * scale;
    ctx.beginPath();
    ctx.moveTo(sx, -half);
    ctx.lineTo(sx, half);
    ctx.stroke();
    const sz = (g - pz) * scale;
    ctx.beginPath();
    ctx.moveTo(-half, sz);
    ctx.lineTo(half, sz);
    ctx.stroke();
  }

  ctx.strokeStyle = 'rgba(100, 140, 200, 0.4)';
  ctx.lineWidth = 1.5;
  const bHalf = (curMapSize / 2 - px) * scale;
  ctx.strokeRect(-bHalf, -bHalf, curMapSize * scale, curMapSize * scale);

  ctx.fillStyle = 'rgba(60, 75, 95, 0.7)';
  ctx.strokeStyle = 'rgba(100, 120, 150, 0.5)';
  ctx.lineWidth = 1;
  for (let i = 0; i < wallDefs.length; i++) {
    const w = wallDefs[i];
    const wx = (w.x - px) * scale;
    const wz = (w.z - pz) * scale;
    const ww = w.w * scale;
    const wd = w.d * scale;
    ctx.fillRect(wx - ww / 2, wz - wd / 2, ww, wd);
    ctx.strokeRect(wx - ww / 2, wz - wd / 2, ww, wd);
  }

  for (const id in lastServerState) {
    if (id === myId) continue;
    const p = lastServerState[id];
    if (!p.alive) continue;

    const ex = (p.x - px) * scale;
    const ez = (p.z - pz) * scale;
    if (Math.abs(ex) > half + 10 || Math.abs(ez) > half + 10) continue;

    const isEnemy = p.team !== myState.team;
    if (isEnemy) {
      ctx.fillStyle = '#ff3333';
      ctx.shadowColor = '#ff0000';
      ctx.shadowBlur = 6;
      ctx.beginPath();
      ctx.arc(ex, ez, 4, 0, Math.PI * 2);
      ctx.fill();
      ctx.shadowBlur = 0;
    } else {
      ctx.fillStyle = '#3388ff';
      ctx.shadowColor = '#3388ff';
      ctx.shadowBlur = 4;
      ctx.beginPath();
      ctx.arc(ex, ez, 3.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.shadowBlur = 0;
    }
  }

  ctx.save();
  ctx.rotate(-yaw);
  ctx.fillStyle = '#44ff44';
  ctx.shadowColor = '#44ff44';
  ctx.shadowBlur = 6;
  ctx.beginPath();
  ctx.moveTo(0, -7);
  ctx.lineTo(-4, 5);
  ctx.lineTo(0, 2);
  ctx.lineTo(4, 5);
  ctx.closePath();
  ctx.fill();
  ctx.shadowBlur = 0;
  ctx.restore();

  ctx.restore();
}

function createPlayerMesh(id, data) {
  const group = new THREE.Group();
  group.name = id;
  const bodyColor = data.team === 'red' ? 0xcc3333 : 0x3333cc;

  const body = new THREE.Mesh(
    new THREE.CylinderGeometry(0.35, 0.35, 1.2, 8),
    new THREE.MeshStandardMaterial({ color: bodyColor, roughness: 0.6 })
  );
  body.castShadow = true;
  group.add(body);

  const head = new THREE.Mesh(
    new THREE.SphereGeometry(0.25, 8, 8),
    new THREE.MeshStandardMaterial({ color: 0xddccaa, roughness: 0.5 })
  );
  head.position.y = 0.85;
  head.castShadow = true;
  group.add(head);

  const gun = new THREE.Mesh(
    new THREE.BoxGeometry(0.08, 0.08, 0.6),
    new THREE.MeshStandardMaterial({ color: 0x333333, roughness: 0.4, metalness: 0.6 })
  );
  gun.position.set(0.4, 0.1, -0.3);
  group.add(gun);

  const hpBarBg = new THREE.Mesh(
    new THREE.PlaneGeometry(1, 0.12),
    new THREE.MeshBasicMaterial({ color: 0x333333, transparent: true, opacity: 0.7 })
  );
  hpBarBg.position.y = 1.4;
  hpBarBg.name = 'hpBar';
  group.add(hpBarBg);

  const hpFill = new THREE.Mesh(
    new THREE.PlaneGeometry(1, 0.1),
    new THREE.MeshBasicMaterial({ color: 0x44ff44 })
  );
  hpFill.position.y = 1.4;
  hpFill.position.z = 0.01;
  hpFill.name = 'hpFill';
  group.add(hpFill);

  const canvas = document.createElement('canvas');
  canvas.width = 256; canvas.height = 64;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = 'rgba(0,0,0,0.5)';
  ctx.fillRect(0, 0, 256, 64);
  ctx.fillStyle = '#fff';
  ctx.font = 'bold 32px Arial';
  ctx.textAlign = 'center';
  ctx.fillText(data.name || 'Player', 128, 44);

  const nameSprite = new THREE.Sprite(
    new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(canvas), transparent: true })
  );
  nameSprite.position.y = 1.7;
  nameSprite.scale.set(2, 0.5, 1);
  nameSprite.name = 'nameSprite';
  group.add(nameSprite);

  group.position.set(data.x, data.y, data.z);
  scene.add(group);
  playerMeshes[id] = group;
}

function initControls() {
  const canvas = document.getElementById('game-canvas');

  canvas.addEventListener('click', () => {
    if (!isLocked) canvas.requestPointerLock();
  });

  document.addEventListener('pointerlockchange', () => {
    isLocked = document.pointerLockElement === canvas;
    document.body.style.cursor = isLocked ? 'none' : 'default';
  });

  document.addEventListener('mousemove', (e) => {
    if (!isLocked) return;
    yaw -= e.movementX * MOUSE_SENSITIVITY;
    pitch -= e.movementY * MOUSE_SENSITIVITY;
    pitch = Math.max(-Math.PI / 2 + 0.01, Math.min(Math.PI / 2 - 0.01, pitch));
  });

  document.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    if (!isLocked) { canvas.requestPointerLock(); return; }
    mouseDown = true;
    shoot();
  });

  document.addEventListener('mouseup', (e) => {
    if (e.button === 0) mouseDown = false;
  });

  document.addEventListener('keydown', (e) => {
    switch (e.code) {
      case 'KeyW': moveForward = true; break;
      case 'KeyS': moveBackward = true; break;
      case 'KeyA': moveLeft = true; break;
      case 'KeyD': moveRight = true; break;
      case 'Space': e.preventDefault(); jumpPressed = true; break;
      case 'KeyB':
        fireMode = fireMode === 'auto' ? 'semi' : 'auto';
        updateFireModeHUD();
        break;
    }
  });

  document.addEventListener('keyup', (e) => {
    switch (e.code) {
      case 'KeyW': moveForward = false; break;
      case 'KeyS': moveBackward = false; break;
      case 'KeyA': moveLeft = false; break;
      case 'KeyD': moveRight = false; break;
      case 'Space': jumpPressed = false; break;
    }
  });

  document.addEventListener('keydown', (e) => {
    if (e.code === 'Tab') { e.preventDefault(); document.getElementById('leaderboard').style.display = 'block'; }
  });
  document.addEventListener('keyup', (e) => {
    if (e.code === 'Tab') document.getElementById('leaderboard').style.display = 'none';
  });
}

function initTouchControls() {
  const zone = document.getElementById('joystick-zone');
  const base = document.getElementById('joystick-base');
  const thumb = document.getElementById('joystick-thumb');
  const aimZone = document.getElementById('touch-aim-zone');
  const btnJump = document.getElementById('btn-jump');
  const btnFire = document.getElementById('btn-fire');
  const btnMode = document.getElementById('btn-mode');

  const baseR = 60;
  let joyTouchId = null;
  let joyStartX = 0, joyStartY = 0;

  zone.addEventListener('touchstart', (e) => {
    e.preventDefault();
    const t = e.changedTouches[0];
    joyTouchId = t.identifier;
    const rect = base.getBoundingClientRect();
    joyStartX = rect.left + rect.width / 2;
    joyStartY = rect.top + rect.height / 2;
  }, { passive: false });

  zone.addEventListener('touchmove', (e) => {
    e.preventDefault();
    for (let i = 0; i < e.changedTouches.length; i++) {
      const t = e.changedTouches[i];
      if (t.identifier !== joyTouchId) continue;
      let dx = t.clientX - joyStartX;
      let dy = t.clientY - joyStartY;
      const dist = Math.sqrt(dx * dx + dy * dy);
      if (dist > baseR) { dx = dx / dist * baseR; dy = dy / dist * baseR; }
      thumb.style.transform = `translate(${dx}px, ${dy}px)`;

      moveForward = false; moveBackward = false; moveLeft = false; moveRight = false;
      if (dist > 10) {
        const angle = Math.atan2(dx, -dy);
        if (angle > -0.75 && angle < 0.75) moveForward = true;
        if (angle > 2.35 || angle < -2.35) moveBackward = true;
        if (angle > 0.75 && angle < 2.35) moveRight = true;
        if (angle < -0.75 && angle > -2.35) moveLeft = true;
      }
    }
  }, { passive: false });

  const resetJoystick = (e) => {
    for (let i = 0; i < e.changedTouches.length; i++) {
      if (e.changedTouches[i].identifier === joyTouchId) {
        joyTouchId = null;
        thumb.style.transform = 'translate(0, 0)';
        moveForward = false; moveBackward = false; moveLeft = false; moveRight = false;
        break;
      }
    }
  };
  zone.addEventListener('touchend', resetJoystick);
  zone.addEventListener('touchcancel', resetJoystick);

  let aimTouchId = null;
  let aimLastX = 0, aimLastY = 0;

  aimZone.addEventListener('touchstart', (e) => {
    e.preventDefault();
    const t = e.changedTouches[0];
    aimTouchId = t.identifier;
    aimLastX = t.clientX;
    aimLastY = t.clientY;
  }, { passive: false });

  aimZone.addEventListener('touchmove', (e) => {
    e.preventDefault();
    for (let i = 0; i < e.changedTouches.length; i++) {
      const t = e.changedTouches[i];
      if (t.identifier !== aimTouchId) continue;
      const dx = t.clientX - aimLastX;
      const dy = t.clientY - aimLastY;
      aimLastX = t.clientX;
      aimLastY = t.clientY;
      yaw -= dx * touchSensitivity;
      pitch -= dy * touchSensitivity;
      pitch = Math.max(-Math.PI / 2 + 0.01, Math.min(Math.PI / 2 - 0.01, pitch));
    }
  }, { passive: false });

  const clearAim = (e) => {
    for (let i = 0; i < e.changedTouches.length; i++) {
      if (e.changedTouches[i].identifier === aimTouchId) { aimTouchId = null; break; }
    }
  };
  aimZone.addEventListener('touchend', clearAim);
  aimZone.addEventListener('touchcancel', clearAim);

  btnFire.addEventListener('touchstart', (e) => {
    e.preventDefault();
    mouseDown = true;
    shoot();
  }, { passive: false });
  btnFire.addEventListener('touchend', (e) => { e.preventDefault(); mouseDown = false; }, { passive: false });
  btnFire.addEventListener('touchcancel', () => { mouseDown = false; });

  btnJump.addEventListener('touchstart', (e) => { e.preventDefault(); jumpPressed = true; }, { passive: false });
  btnJump.addEventListener('touchend', (e) => { e.preventDefault(); jumpPressed = false; }, { passive: false });
  btnJump.addEventListener('touchcancel', () => { jumpPressed = false; });

  btnMode.addEventListener('touchstart', (e) => {
    e.preventDefault();
    fireMode = fireMode === 'auto' ? 'semi' : 'auto';
    updateFireModeHUD();
    btnMode.textContent = fireMode === 'auto' ? '自动' : '单发';
  }, { passive: false });
}

function shoot() {
  const now = performance.now();
  if (now - lastShotTime < 150) return;
  lastShotTime = now;

  const dir = new THREE.Vector3(0, 0, -1).applyQuaternion(camera.quaternion);
  createMuzzleFlash(dir);
  socket.emit('shoot', { dirX: dir.x, dirY: dir.y, dirZ: dir.z });
}

function createMuzzleFlash(dir) {
  const flash = new THREE.Mesh(
    new THREE.SphereGeometry(0.15, 6, 6),
    new THREE.MeshBasicMaterial({ color: 0xffaa00, transparent: true, opacity: 0.8 })
  );
  flash.position.copy(camera.position).add(dir.clone().multiplyScalar(2));
  scene.add(flash);

  const light = new THREE.PointLight(0xff8800, 2, 10);
  light.position.copy(flash.position);
  scene.add(light);

  setTimeout(() => { scene.remove(flash); scene.remove(light); }, 50);
}

function updateFireModeHUD() {
  const el = document.getElementById('fire-mode');
  if (!el) return;
  el.textContent = fireMode === 'auto' ? '全自动' : '单发';
  el.style.color = fireMode === 'auto' ? '#ffaa00' : '#44ccff';
  const btnMode = document.getElementById('btn-mode');
  if (btnMode) btnMode.textContent = fireMode === 'auto' ? '自动' : '单发';
}

function updateHUD(p) {
  const healthFill = document.getElementById('health-fill');
  const healthText = document.getElementById('health-text');
  const hp = Math.max(0, p.hp);
  healthFill.style.width = hp + '%';
  healthText.textContent = Math.round(hp);

  if (hp > 60) healthFill.style.background = 'linear-gradient(90deg, #44cc44, #44ff44)';
  else if (hp > 30) healthFill.style.background = 'linear-gradient(90deg, #ccaa22, #ffcc44)';
  else healthFill.style.background = 'linear-gradient(90deg, #cc2222, #ff4444)';

  document.getElementById('respawn-msg').style.display = p.alive ? 'none' : 'block';

  updateTimer();
}

function updateTimer() {
  const el = document.getElementById('timer-display');
  if (!gameRunning) { el.style.display = 'none'; return; }
  el.style.display = 'block';

  const secs = Math.max(0, Math.ceil(timeRemaining / 1000));
  const min = Math.floor(secs / 60);
  const sec = secs % 60;
  el.textContent = `${min}:${sec.toString().padStart(2, '0')}`;

  if (secs <= 60) el.style.color = '#ff4444';
  else if (secs <= 120) el.style.color = '#ffaa22';
  else el.style.color = '#ffffff';
}

function updateLeaderboard(state) {
  const entries = Object.values(state)
    .sort((a, b) => b.score - a.score)
    .map(p => `
      <div class="lb-row">
        <span class="lb-name" style="color:${p.team === 'red' ? '#ff6666' : '#6688ff'}">${p.name}</span>
        <span class="lb-stat">${p.kills}/${p.deaths}</span>
        <span class="lb-stat">${p.score}</span>
      </div>
    `).join('');

  document.getElementById('leaderboard').innerHTML = `
    <h3>排行榜 (TAB)</h3>
    <div class="lb-row" style="color:#888;font-size:11px;">
      <span class="lb-name">玩家</span><span class="lb-stat">K/D</span><span class="lb-stat">分数</span>
    </div>
    ${entries}
  `;
}

function showGameOver(rankings) {
  const screen = document.getElementById('game-over-screen');
  const list = document.getElementById('final-rankings');
  const winner = document.getElementById('winner-name');

  if (rankings.length > 0) {
    winner.textContent = rankings[0].name;
    winner.style.color = rankings[0].team === 'red' ? '#ff6666' : '#6688ff';
  }

  list.innerHTML = rankings.map((p, i) => `
    <div class="final-row">
      <span class="final-rank">#${i + 1}</span>
      <span class="final-name" style="color:${p.team === 'red' ? '#ff6666' : '#6688ff'}">${p.name}</span>
      <span class="final-stat">${p.kills}/${p.deaths}</span>
      <span class="final-stat">${p.score}</span>
    </div>
  `).join('');

  screen.style.display = 'flex';
}

function showHitMarker() {
  const el = document.getElementById('hit-marker');
  el.style.display = 'block';
  setTimeout(() => el.style.display = 'none', 150);
}

function showDamageOverlay() {
  const el = document.getElementById('damage-overlay');
  el.style.display = 'block';
  setTimeout(() => el.style.display = 'none', 200);
}

function showDeathScreen(killerName) {
  document.getElementById('death-screen').style.display = 'flex';
  document.getElementById('killer-name').textContent = `被 ${killerName} 击杀`;
}

function hideDeathScreen() {
  document.getElementById('death-screen').style.display = 'none';
}

function addKillFeed(killer, victim) {
  const feed = document.getElementById('kill-feed');
  const entry = document.createElement('div');
  entry.className = 'kill-entry';
  entry.innerHTML = `<strong>${killer}</strong> 击杀了 <strong>${victim}</strong>`;
  feed.appendChild(entry);
  setTimeout(() => entry.remove(), 4000);
}

function animate(now) {
  requestAnimationFrame(animate);

  if (lastFrameTime === 0) lastFrameTime = now;
  const dt = now - lastFrameTime;
  lastFrameTime = now;

  if (gameRunning && timeRemaining > 0) {
    timeRemaining = Math.max(0, timeRemaining - dt);
  }

  if (mouseDown && fireMode === 'auto') shoot();

  if (socket && socket.connected) {
    socket.volatile.emit('input', {
      forward: moveForward,
      backward: moveBackward,
      left: moveLeft,
      right: moveRight,
      jump: jumpPressed,
      rotY: yaw,
      rotX: pitch,
    });
  }

  camera.rotation.set(0, 0, 0);
  camera.rotateY(yaw);
  camera.rotateX(pitch);

  if (myState && !myState.alive) {
    camera.rotateX(pitch * 0.3 - pitch);
  }

  renderer.render(scene, camera);
  renderMinimap();
  updateTimer();
}

document.getElementById('server-ip').value = window.location.hostname + ':3000';
