// Background of the sign-in page: messages travel along a grid, and ✓✓ lights up where one arrives.
(() => {
  const canvas = document.getElementById('authBackground');
  const ctx = canvas.getContext('2d');
  const still = window.matchMedia('(prefers-reduced-motion: reduce)');
  const CELL = 56;
  const COLORS = ['74, 222, 128', '45, 212, 191', '96, 165, 250'];
  const backdrop = document.createElement('canvas');
  let width = 0;
  let height = 0;
  let routes = [];
  let messages = [];
  let arrivals = [];
  let frame = 0;
  let last = 0;

  const pick = (list) => list[Math.floor(Math.random() * list.length)];

  /** A walk along the grid that never turns straight back. */
  function makeRoute(cols, rows) {
    let x = Math.floor(Math.random() * cols);
    let y = Math.floor(Math.random() * rows);
    let from = null;
    const points = [[x * CELL, y * CELL]];
    const turns = 3 + Math.floor(Math.random() * 4);
    for (let i = 0; i < turns; i += 1) {
      const directions = [[1, 0], [-1, 0], [0, 1], [0, -1]].filter(([dx, dy]) => !from || (from[0] !== 0) !== (dx !== 0) || (dy !== 0) !== (from[1] !== 0));
      const [dx, dy] = pick(directions);
      const steps = 1 + Math.floor(Math.random() * 4);
      const nx = Math.min(cols, Math.max(0, x + dx * steps));
      const ny = Math.min(rows, Math.max(0, y + dy * steps));
      if (nx === x && ny === y) continue;
      [x, y, from] = [nx, ny, [dx, dy]];
      points.push([x * CELL, y * CELL]);
    }
    const lengths = points.slice(1).map(([px, py], i) => Math.abs(px - points[i][0]) + Math.abs(py - points[i][1]));
    return { points, lengths, total: lengths.reduce((sum, n) => sum + n, 0) };
  }

  function pointAt(route, distance) {
    let rest = Math.max(0, Math.min(distance, route.total));
    for (let i = 0; i < route.lengths.length; i += 1) {
      if (rest <= route.lengths[i]) {
        const part = rest / route.lengths[i];
        const [ax, ay] = route.points[i];
        const [bx, by] = route.points[i + 1];
        return [ax + (bx - ax) * part, ay + (by - ay) * part];
      }
      rest -= route.lengths[i];
    }
    return route.points.at(-1);
  }

  function newMessage(started = false) {
    const route = pick(routes);
    return { route, color: pick(COLORS), speed: 90 + Math.random() * 90, at: started ? Math.random() * route.total : -Math.random() * 260 };
  }

  function drawBackdrop(scale) {
    backdrop.width = canvas.width;
    backdrop.height = canvas.height;
    const g = backdrop.getContext('2d');
    g.scale(scale, scale);
    const glow = g.createRadialGradient(width / 2, height * 0.42, 0, width / 2, height * 0.42, Math.max(width, height) * 0.62);
    glow.addColorStop(0, '#0a2019');
    glow.addColorStop(0.55, '#06120f');
    glow.addColorStop(1, '#030807');
    g.fillStyle = glow;
    g.fillRect(0, 0, width, height);
    g.fillStyle = 'rgba(74, 222, 128, 0.13)';
    for (let x = 0; x <= width; x += CELL) {
      for (let y = 0; y <= height; y += CELL) g.fillRect(x - 1, y - 1, 2, 2);
    }
    g.lineWidth = 1;
    for (const { points } of routes) {
      g.strokeStyle = 'rgba(74, 222, 128, 0.12)';
      g.beginPath();
      points.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
      g.stroke();
      g.fillStyle = 'rgba(74, 222, 128, 0.2)';
      for (const [x, y] of [points[0], points.at(-1)]) {
        g.beginPath();
        g.arc(x, y, 4, 0, Math.PI * 2);
        g.fill();
      }
    }
  }

  function drawMessage({ route, color, at }) {
    if (at < 0) return;
    const [x, y] = pointAt(route, at);
    for (let i = 14; i > 0; i -= 1) {
      const [tx, ty] = pointAt(route, at - i * 4);
      ctx.fillStyle = `rgba(${color}, ${(0.5 * (15 - i)) / 15})`;
      ctx.fillRect(tx - 1, ty - 1, 2, 2);
    }
    const glow = ctx.createRadialGradient(x, y, 0, x, y, 15);
    glow.addColorStop(0, `rgba(${color}, 0.55)`);
    glow.addColorStop(1, `rgba(${color}, 0)`);
    ctx.fillStyle = glow;
    ctx.fillRect(x - 15, y - 15, 30, 30);
    ctx.fillStyle = '#f0fdf4';
    ctx.beginPath();
    ctx.arc(x, y, 2.4, 0, Math.PI * 2);
    ctx.fill();
  }

  function drawArrival({ x, y, age }) {
    const alpha = Math.min(1, age * 5) * Math.max(0, 1 - Math.max(0, age - 0.7) / 0.9);
    ctx.save();
    ctx.translate(x + 9, y - 9 - age * 5);
    ctx.strokeStyle = `rgba(96, 200, 250, ${alpha})`;
    ctx.lineWidth = 1.8;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    for (const dx of [0, 5]) {
      ctx.moveTo(dx, 0);
      ctx.lineTo(dx + 3, 3.4);
      ctx.lineTo(dx + 9, -4);
    }
    ctx.stroke();
    ctx.strokeStyle = `rgba(74, 222, 128, ${alpha * 0.6})`;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(x - (x + 9), y - (y - 9 - age * 5), 5 + age * 10, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  function draw() {
    ctx.drawImage(backdrop, 0, 0, width, height);
    messages.forEach(drawMessage);
    arrivals.forEach(drawArrival);
  }

  function tick(now) {
    frame = requestAnimationFrame(tick);
    // 30 frames a second are enough here.
    if (now - last < 32) return;
    const seconds = Math.min(0.1, (now - last) / 1000);
    last = now;
    messages = messages.map((message) => {
      message.at += message.speed * seconds;
      if (message.at < message.route.total) return message;
      const [x, y] = message.route.points.at(-1);
      arrivals.push({ x, y, age: 0 });
      return newMessage();
    });
    for (const arrival of arrivals) arrival.age += seconds;
    arrivals = arrivals.filter((arrival) => arrival.age < 1.6);
    draw();
  }

  /** Move only while somebody can see it, and not for people who asked for less motion. */
  function run() {
    cancelAnimationFrame(frame);
    if (still.matches) draw();
    else if (!document.hidden) frame = requestAnimationFrame(tick);
  }

  function resize() {
    const scale = Math.min(2, window.devicePixelRatio || 1);
    width = window.innerWidth;
    height = window.innerHeight;
    canvas.width = Math.round(width * scale);
    canvas.height = Math.round(height * scale);
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    const amount = Math.min(46, Math.max(12, Math.round((width * height) / 34000)));
    routes = [];
    while (routes.length < amount) {
      const route = makeRoute(Math.ceil(width / CELL), Math.ceil(height / CELL));
      if (route.total >= CELL * 3) routes.push(route);
    }
    messages = Array.from({ length: Math.round(amount * 0.45) }, () => newMessage(true));
    arrivals = [];
    drawBackdrop(scale);
    draw();
    run();
  }

  let resizeTimer = 0;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(resize, 120);
  });
  document.addEventListener('visibilitychange', run);
  still.addEventListener('change', run);
  resize();
})();
