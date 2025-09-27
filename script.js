// BAT & BRAINS — NES-style arena, twin-stick-ish melee
// CodePen-friendly, no external assets. Mouse aim + click. Start/Stop gate audio.
// Update: Bat now correctly follows aim in both idle and swing states (no left-lock).
// Update: Background music now plays from external MP3 (looped).

window.addEventListener('DOMContentLoaded', () => {
  // ---------- DOM ----------
  const cvs = document.getElementById('game');
  const ctx = cvs.getContext('2d');
  const startBtn = document.getElementById('startBtn');
  const stopBtn  = document.getElementById('stopBtn');
  const statusEl = document.getElementById('status');
  const hudEl = document.querySelector('.hud');

  const difficulty = document.getElementById('difficulty');
  const difficultyOut = document.getElementById('difficultyOut');
  const masterVol = document.getElementById('masterVol');
  const masterVolOut = document.getElementById('masterVolOut');
  const sfxVol = document.getElementById('sfxVol');
  const sfxVolOut = document.getElementById('sfxVolOut');
  const musicVol = document.getElementById('musicVol');
  const musicVolOut = document.getElementById('musicVolOut');

  // Slider readouts
  const fmt = v => (+v).toFixed( (''+v).includes('.') ? 2 : 0 );
  const linkSlider = (input, out) => {
    const upd = ()=> out.value = fmt(input.value);
    input.addEventListener('input', upd); upd();
  };
  linkSlider(difficulty, difficultyOut);
  linkSlider(masterVol, masterVolOut);
  linkSlider(sfxVol, sfxVolOut);
  linkSlider(musicVol, musicVolOut);

  // ---------- State ----------
  let running = false;
  let lastTime = 0;
  const W = cvs.width, H = cvs.height;

  // Camera (simple screenshake on hits)
  let shakeT = 0, shakeMag = 0;

  // Input
  const keys = {};
  const mouse = { x: W/2, y: H/2, down:false };

  // Entities
  const zombies = [];
  const gibs = [];     // chunks from zombie bodies (break into pieces)
  const blood = [];    // blood particle splatter

  // Spawn control
  let spawnAcc = 0;

  // Player
  const player = {
    x: W/2, y: H/2,
    r: 10,   // collision radius (NES-ish)
    speed: 2.0,
    angle: 0,
    hp: 5,
    invulnT: 0,
    swingCT: 0,
    swingWind: 0,
    swingDur: 140, // ms
    swingCooldown: 250, // ms
    score: 0,
  };

  // ---------- GameAudio ----------
  const GameAudio = (() => {
    let ctxA = null;
    let master, sfx, music;
    let noiseBuf = null;
    let bgm = null; // external MP3

    function makeNoiseBuffer() {
      const sr = ctxA.sampleRate;
      const length = sr * 1.0;
      const buf = ctxA.createBuffer(1, length, sr);
      const data = buf.getChannelData(0);
      for (let i=0;i<length;i++) data[i] = Math.random()*2-1;
      return buf;
    }

    function init() {
      if (ctxA) return;
      ctxA = new (window.AudioContext || window.webkitAudioContext)();

      master = ctxA.createGain(); master.gain.value = +masterVol.value;
      sfx = ctxA.createGain(); sfx.gain.value = +sfxVol.value;
      music = ctxA.createGain(); music.gain.value = +musicVol.value;

      sfx.connect(master); music.connect(master); master.connect(ctxA.destination);
      noiseBuf = makeNoiseBuffer();

      startMusic();
    }

    // --- MP3 background music ---
    function startMusic() {
      stopMusic();
      bgm = new window.Audio("https://thelossless.neocities.org/Zombies/Unchained.mp3");
      bgm.loop = true;
      bgm.volume = +musicVol.value;
      bgm.play().catch(err => console.log("Music play error:", err));
    }

    function stopMusic() {
      if (bgm) {
        bgm.pause();
        bgm = null;
      }
    }

    function blip(freq, a=0.01, d=0.12, s=0.0, type='square', glide=0, vol=0.08, bus=sfx) {
      if (!ctxA) return;
      const o = ctxA.createOscillator();
      const g = ctxA.createGain();
      o.type = type; o.frequency.value = freq;
      o.connect(g).connect(bus);
      const t = ctxA.currentTime;
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(vol, t+a);
      g.gain.linearRampToValueAtTime(s, t+a+d);
      g.gain.linearRampToValueAtTime(0, t+a+d+0.05);
      o.start(t);
      o.stop(t+a+d+0.07);
      if (glide>0) o.frequency.linearRampToValueAtTime(freq*1.03, t+glide);
    }

    function noiseHit(dur=0.08, vol=0.35, hp=1200, lp=8000, bus=sfx) {
      if (!ctxA) return;
      const src = ctxA.createBufferSource(); src.buffer = noiseBuf;
      const g = ctxA.createGain();
      const hpf = ctxA.createBiquadFilter(); hpf.type='highpass'; hpf.frequency.value = hp;
      const lpf = ctxA.createBiquadFilter(); lpf.type='lowpass'; lpf.frequency.value = lp;
      src.connect(hpf).connect(lpf).connect(g).connect(bus);
      const t = ctxA.currentTime;
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(vol, t+0.01);
      g.gain.exponentialRampToValueAtTime(0.0001, t+dur);
      src.start(t); src.stop(t+dur+0.02);
    }

    function thud() { blip(110, 0.005, 0.09, 0, 'square', 0, 0.15, sfx); }
    function swing() { blip(600, 0.003, 0.06, 0, 'square', 0, 0.12, sfx); }
    function splat() { noiseHit(0.10, 0.28, 400, 2400, sfx); }
    function dmg() { blip(220, 0.001, 0.12, 0, 'square', 0, 0.18, sfx); }

    function setMaster(v){ if (master) master.gain.value = v; }
    function setSFX(v){ if (sfx) sfx.gain.value = v; }
    function setMusic(v){ if (bgm) bgm.volume = v; }

    function shutdown() {
      stopMusic();
      if (ctxA) { ctxA.close(); }
      ctxA = null; master = sfx = music = null;
    }

    return { init, shutdown, setMaster, setSFX, setMusic, thud, swing, splat, dmg };
  })();

  // ---------- Helpers ----------
  const clamp = (v,a,b)=>Math.max(a,Math.min(b,v));
  function rand(a,b){ return Math.random()*(b-a)+a; }
  function randi(a,b){ return (Math.random()*(b-a+1)|0)+a; }
  function dist2(ax,ay,bx,by){ const dx=ax-bx, dy=ay-by; return dx*dx+dy*dy; }

  // NES-style chunky pixels
  const PIX = 4;
  function pRect(x,y,w,h, col) {
    ctx.fillStyle = col;
    ctx.fillRect(Math.round(x/PIX)*PIX, Math.round(y/PIX)*PIX, Math.round(w/PIX)*PIX, Math.round(h/PIX)*PIX);
  }

  // ---------- Entities ----------
  function spawnZombie() {
    const edge = randi(0,3);
    let x,y;
    if (edge===0) { x=-20; y=rand(0,H); }
    else if (edge===1) { x=W+20; y=rand(0,H); }
    else if (edge===2) { x=rand(0,W); y=-20; }
    else { x=rand(0,W); y=H+20; }
    zombies.push({
      x,y, r:9, hp:2,
      speed: rand(0.6, 1.0) + (+difficulty.value-1)*0.1,
      t:randi(0,9999),
      wob: rand(0.4, 1.0),
      hue: randi(80,110),
    });
  }

  function addBlood(x,y, angle, count=10) {
    for (let i=0;i<count;i++){
      const a = angle + rand(-0.8, 0.8);
      const sp = rand(1.5, 3.5);
      blood.push({
        x, y, vx: Math.cos(a)*sp, vy: Math.sin(a)*sp,
        life: rand(280, 520),
        r: rand(1.5, 2.8),
      });
    }
  }

  function addGibs(z) {
    const parts = randi(4,7);
    for (let i=0;i<parts;i++){
      const a = rand(0, Math.PI*2);
      const sp = rand(0.8, 2.2);
      gibs.push({
        x:z.x, y:z.y, vx:Math.cos(a)*sp, vy:Math.sin(a)*sp,
        rot: rand(0, Math.PI*2),
        vr: rand(-0.2, 0.2),
        life: rand(600, 1200),
        col: i%2 ? '#6bbf3b' : '#8cdf57',
      });
    }
  }

  function damagePlayer() {
    if (player.invulnT>0) return;
    player.hp -= 1;
    player.invulnT = 800;
    GameAudio.dmg();
    shake(200, 6);
    if (player.hp<=0) gameOver();
  }

  function shake(t, mag){ shakeT = t; shakeMag = mag; }

  function reset() {
    zombies.length = 0;
    blood.length = 0;
    gibs.length = 0;
    player.x = W/2; player.y = H/2;
    player.hp = 5; player.score = 0;
    player.invulnT = 0; player.swingCT = 0; player.swingWind = 0;
    spawnAcc = 0;
  }

  function gameOver() {
    running = false;
    statusEl.textContent = `Game Over — Score: ${player.score}. Press Start to try again.`;
    GameAudio.shutdown();
  }

  // ---------- Input ----------
  window.addEventListener('keydown', (e)=>{
    keys[e.key] = true;
    if (e.key === ' ') { mouse.down = true; }
  });
  window.addEventListener('keyup', (e)=>{
    keys[e.key] = false;
    if (e.key === ' ') { mouse.down = false; }
  });
  cvs.addEventListener('mousemove', (e)=>{
    const rect = cvs.getBoundingClientRect();
    mouse.x = (e.clientX - rect.left) * (cvs.width / rect.width);
    mouse.y = (e.clientY - rect.top) * (cvs.height / rect.height);
  });
  cvs.addEventListener('mousedown', ()=> mouse.down = true);
  window.addEventListener('mouseup', ()=> mouse.down = false);

  // ---------- Update / Render ----------
  function step(ts) {
    if (!running) return;
    const dt = Math.min(34, ts - lastTime || 16);
    lastTime = ts;
    const dts = dt/1000;

    // Sliders -> audio
    GameAudio.setMaster(+masterVol.value);
    GameAudio.setSFX(+sfxVol.value);
    GameAudio.setMusic(+musicVol.value);

    // Spawn
    const spawnRate = 0.5 + (+difficulty.value-1)*0.45;
    spawnAcc += dts * spawnRate;
    while (spawnAcc>1) { spawnAcc -= 1; spawnZombie(); }

    // Player movement
    let vx = 0, vy = 0;
    if (keys['w']||keys['ArrowUp']) vy -= 1;
    if (keys['s']||keys['ArrowDown']) vy += 1;
    if (keys['a']||keys['ArrowLeft']) vx -= 1;
    if (keys['d']||keys['ArrowRight']) vx += 1;
    if (vx||vy){ const n = Math.hypot(vx,vy); vx/=n; vy/=n; }
    player.x = clamp(player.x + vx*player.speed*60*dts, 10, W-10);
    player.y = clamp(player.y + vy*player.speed*60*dts, 10, H-10);

    // Aim
    player.angle = Math.atan2(mouse.y - player.y, mouse.x - player.x);

    // Swing
    player.swingCT = Math.max(0, player.swingCT - dt);
    player.swingWind = Math.max(0, player.swingWind - dt);
    if (mouse.down && player.swingCT<=0 && player.swingWind<=0) {
      player.swingWind = 70;
      player.swingCT = player.swingCooldown + player.swingDur;
      GameAudio.swing();
    }

    // Zombies
    for (let z of zombies) {
      const dx = player.x - z.x, dy = player.y - z.y;
      const d = Math.hypot(dx,dy) || 1;
      const s = z.speed * (0.6 + 0.4*Math.sin(z.t*0.02));
      z.x += (dx/d) * s * 60 * dts;
      z.y += (dy/d) * s * 60 * dts;
      z.t += dt;

      const touchR = player.r + z.r - 2;
      if (dist2(z.x,z.y, player.x,player.y) < touchR*touchR) {
        damagePlayer();
        z.x -= (dx/d)*8; z.y -= (dy/d)*8;
      }
    }

    // Swing geometry
    const isSwinging = (player.swingCT>player.swingCooldown);
    const swingPhase = clamp( (player.swingCT - player.swingCooldown)/player.swingDur, 0, 1);
    const arcCenter = player.angle + (swingPhase-0.5)*Math.PI*1.1;
    const reach = 42;

    if (isSwinging) {
      for (let i=zombies.length-1;i>=0;i--){
        const z = zombies[i];
        const dx = z.x - player.x, dy = z.y - player.y;
        const d = Math.hypot(dx,dy);
        if (d < reach + z.r) {
          const a = Math.atan2(dy,dx);
          const da = Math.atan2(Math.sin(a-arcCenter), Math.cos(a-arcCenter));
          if (Math.abs(da) < 0.8) {
            z.hp -= 1;
            addBlood(z.x, z.y, a, randi(8,14));
            const kb = 8;
            z.x += Math.cos(a)*kb; z.y += Math.sin(a)*kb;
            shake(120, 4);
            GameAudio.thud();

            if (z.hp<=0) {
              addGibs(z);
              GameAudio.splat();
              player.score += 10;
              zombies.splice(i,1);
              hudEl.classList.remove('flash'); void hudEl.offsetWidth; hudEl.classList.add('flash');
            }
          }
        }
      }
    }

    // Update blood
    for (let i=blood.length-1;i>=0;i--){
      const p = blood[i];
      p.x += p.vx; p.y += p.vy;
      p.vx *= 0.98; p.vy = p.vy*0.98 + 0.04;
      p.life -= dt;
      if (p.life<=0 || p.x< -5 || p.x>W+5 || p.y>H+10) blood.splice(i,1);
    }

    // Update gibs
    for (let i=gibs.length-1;i>=0;i--){
      const g = gibs[i];
      g.x += g.vx; g.y += g.vy;
      g.vx *= 0.98; g.vy = g.vy*0.98 + 0.03;
      g.rot += g.vr;
      g.life -= dt;
      if (g.life<=0) gibs.splice(i,1);
    }

    if (player.invulnT>0) player.invulnT -= dt;

    // Render
    render(isSwinging, swingPhase, arcCenter, reach);

    requestAnimationFrame(step);
  }

  // --- Bat drawing helper ---
  function drawBat(angle, swingPhase, isSwinging) {
    ctx.save();
    const handOffset = 6;
    const offX = Math.cos(angle)*2 - Math.sin(angle)*handOffset;
    const offY = Math.sin(angle)*2 + Math.cos(angle)*handOffset;
    ctx.translate(player.x + offX, player.y + offY);
    ctx.rotate(angle);

    const baseBarrel = 22;
    const extra = isSwinging ? (swingPhase*6) : 0;
    const barrelLen = baseBarrel + extra;

    ctx.fillStyle = '#8b5a2b';
    ctx.fillRect(0, -2, 18, 4);
    ctx.fillStyle = '#cfa56f';
    ctx.fillRect(18, -3, barrelLen, 6);
    ctx.fillStyle = '#e6c088';
    ctx.fillRect(18 + barrelLen, -3, 4, 6);

    ctx.restore();
  }

  function render(isSwinging, swingPhase, arcCenter, reach) {
    let ox=0, oy=0;
    if (shakeT>0){ shakeT -= dtClamp(16); const k = (shakeT/200); ox = rand(-1,1)*shakeMag*k; oy = rand(-1,1)*shakeMag*k; }

    ctx.save();
    ctx.translate(ox, oy);

    ctx.fillStyle = '#0a0c12';
    ctx.fillRect(0,0,W,H);

    const tile = 16;
    for (let y=0;y<H;y+=tile){
      for (let x=0;x<W;x+=tile){
        const on = ((x+y)/tile|0)%2===0;
        ctx.fillStyle = on ? '#0c111c' : '#0b0f18';
        ctx.fillRect(x,y,tile,tile);
      }
    }

    for (const p of blood){
      ctx.fillStyle = '#821b1f';
      pRect(p.x, p.y, p.r, p.r, ctx.fillStyle);
    }

    for (const g of gibs){
      ctx.save();
      ctx.translate(g.x, g.y);
      ctx.rotate(g.rot);
      ctx.fillStyle = g.col;
      pRect(-3, -2, 6, 4, g.col);
      ctx.restore();
    }

    for (const z of zombies){
      ctx.fillStyle = '#2b3f1c'; pRect(z.x-10, z.y-7, 20, 14, ctx.fillStyle);
      ctx.fillStyle = '#6bbf3b'; pRect(z.x-6, z.y-10, 12, 8, ctx.fillStyle);
      ctx.fillStyle = '#991111'; pRect(z.x-3, z.y-8, 2, 2, ctx.fillStyle); pRect(z.x+1, z.y-8, 2, 2, ctx.fillStyle);
      ctx.fillStyle = '#8cdf57'; pRect(z.x-12, z.y-3, 6, 3, ctx.fillStyle); pRect(z.x+6, z.y-3, 6, 3, ctx.fillStyle);
      ctx.fillStyle = '#2e4022'; pRect(z.x-7, z.y+7, 5, 6, ctx.fillStyle); pRect(z.x+2, z.y+7, 5, 6, ctx.fillStyle);
    }

    const flick = (player.invulnT>0) && (((player.invulnT/60)|0)%2===0);
    if (!flick) {
      ctx.fillStyle = '#2c2c38'; pRect(player.x-9, player.y-8, 18, 16, ctx.fillStyle);
      ctx.fillStyle = '#ffcc66'; pRect(player.x-6, player.y-14, 12, 8, ctx.fillStyle);
      ctx.fillStyle = '#00e0a0'; pRect(player.x-5, player.y-11, 10, 2, ctx.fillStyle);
      ctx.fillStyle = '#444';    pRect(player.x-8, player.y+8, 6, 5, ctx.fillStyle);
      ctx.fillStyle = '#444';    pRect(player.x+2, player.y+8, 6, 5, ctx.fillStyle);
    }

    if (isSwinging) {
      const base = player.angle;
      const arc = (swingPhase-0.5)*Math.PI*1.1;
      const ang = base + arc;
      drawBat(ang, swingPhase, true);
      ctx.globalAlpha = 0.06;
      ctx.strokeStyle = '#fff';
      ctx.beginPath();
      ctx.arc(player.x, player.y, 42, base - Math.PI*0.55, base + Math.PI*0.55);
      ctx.stroke();
      ctx.globalAlpha = 1;
    } else {
      drawBat(player.angle, 0, false);
    }

    ctx.restore();

    ctx.fillStyle = '#cfe6ff';
    ctx.font = '12px ui-monospace';
    ctx.fillText(`HP: ${Math.max(0,player.hp)}   Score: ${player.score}`, 10, 16);
  }

  function dtClamp(max){ return Math.min(max, 16); }

  // ---------- Wiring ----------
  function start() {
    if (running) return;
    reset();
    lastTime = performance.now();
    running = true;
    statusEl.textContent = 'Survive the waves!';
    GameAudio.init();
    requestAnimationFrame(step);
  }

  function stop() {
    if (!running) { statusEl.textContent = 'Stopped.'; }
    running = false;
    GameAudio.shutdown();
  }

  startBtn.addEventListener('click', start);
  stopBtn.addEventListener('click', stop);

  statusEl.textContent = 'Ready. Press Start.';
});