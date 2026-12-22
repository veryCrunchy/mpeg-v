/**
 * Draws the brand's signal line on a canvas and lets it move. The geometry is
 * read from the artwork file itself (its centre line, its pixel squares and its
 * gradient), so at rest the canvas matches the static image.
 *
 * The line behaves like a string: ripples enter from the left, the pointer
 * pulls it, and waves travel along it. Where the artwork turns into pixels the
 * movement snaps to that part's pixel size, so the same wave loses resolution
 * on its way to the right.
 *
 * The movement is held within limits so the mark stays readable: the line is
 * never drawn further than LIMIT from its resting place, the pointer only
 * reaches it from close by, and it leans as one smooth bump instead of bending
 * point by point.
 */
const MAX_WIDTH = 1800;
/** Canvas height beyond the artwork, top and bottom, as a share of its height. */
const HEADROOM = 0.15;
const NODE = 6;
const SPEED = 520;
const STEP = 1 / 120;
/** The furthest the line is ever drawn from its resting place. */
const LIMIT = 20;
/** How far the pointer can lean the line, and from how far away it reaches. */
const PULL = 15, GRAB = 80;
/** The fastest a stroke of the pointer can throw the line, per step. */
const SWING = 1.1;
/** How far the pointer's light reaches along the line. */
const GLOW = 130;
const clamp = (value: number, low: number, high: number) =>
  Math.min(high, Math.max(low, value));
/** Eases a movement into the limit instead of cutting it off. */
const bend = (value: number) => LIMIT * Math.tanh(value / LIMIT);

interface Square {
  x: number;
  y: number;
  size: number;
  /** Movement snaps to this many artwork units. */
  quantum: number;
}

export async function startSignalLine(
  frame: HTMLElement,
  canvas: HTMLCanvasElement,
  source: string,
): Promise<() => void> {
  const context = canvas.getContext("2d");
  const text = await (await fetch(source)).text();
  const art = new DOMParser().parseFromString(text, "image/svg+xml");
  const view = art.documentElement.getAttribute("viewBox")?.split(/[\s,]+/)
    .map(Number);
  const paths = [...art.querySelectorAll("path")];
  const line = paths.find((path) => path.hasAttribute("stroke"));
  const pixels = paths.find((path) => !path.hasAttribute("stroke"));
  const gradient = art.querySelector("linearGradient");
  if (!context || !view || view.length !== 4 || !line || !pixels || !gradient) {
    throw new Error("The signal artwork could not be read.");
  }
  const [, viewY, viewWidth, viewHeight] = view as [number, number, number, number];
  const attribute = (node: Element, name: string) =>
    Number(node.getAttribute(name));
  const thickness = attribute(line, "stroke-width");
  // The stroke is drawn only up to where the pixels take over.
  const solid = Number(line.getAttribute("stroke-dasharray")?.split(/[\s,]+/)[0]);
  const stops = [...gradient.querySelectorAll("stop")].map((stop) =>
    [attribute(stop, "offset"), stop.getAttribute("stop-color") ?? "#fff"] as const
  );

  // Sampling needs the path in a document.
  const holder = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  holder.setAttribute("width", "0");
  holder.setAttribute("height", "0");
  holder.style.position = "absolute";
  const probe = document.createElementNS("http://www.w3.org/2000/svg", "path");
  probe.setAttribute("d", line.getAttribute("d") ?? "");
  holder.append(probe);
  document.body.append(holder);
  const length = probe.getTotalLength();
  const smooth: [number, number][] = [];
  const start = probe.getPointAtLength(0).x, end = probe.getPointAtLength(length).x;
  const nodes = Math.ceil((end - start) / NODE) + 1;
  const centre = new Float32Array(nodes).fill(NaN);
  const node = (x: number) => (x - start) / NODE;
  for (let at = 0; at <= length; at += 3) {
    const point = probe.getPointAtLength(at);
    if (at <= solid) smooth.push([point.x, point.y]);
    const index = Math.round(node(point.x));
    // Where the line doubles back over a column, the first pass wins.
    if (index >= 0 && index < nodes && Number.isNaN(centre[index]!)) {
      centre[index] = point.y;
    }
  }
  const last = probe.getPointAtLength(solid);
  smooth.push([last.x, last.y]);
  holder.remove();
  for (let index = 1; index < nodes; index++) {
    if (Number.isNaN(centre[index]!)) centre[index] = centre[index - 1]!;
  }

  const squares: Square[] = [];
  for (
    const match of (pixels.getAttribute("d") ?? "").matchAll(
      /M(-?[\d.]+) (-?[\d.]+)h([\d.]+)v/g,
    )
  ) {
    const size = Number(match[3]);
    squares.push({
      x: Number(match[1]),
      y: Number(match[2]),
      size,
      quantum: size < 4.5 ? 3.125 : size < 8 ? 6.25 : 12.5,
    });
  }
  // The last column repeats to the right edge on screens wider than the artwork.
  const lastX = Math.max(...squares.map((square) => square.x));
  const column = squares.filter((square) => square.x === lastX);
  const pitch = column[0]?.quantum ?? 12.5;

  // The string: one value per node, stepped with the wave equation.
  let before = new Float32Array(nodes), now = new Float32Array(nodes), next = new Float32Array(nodes);
  const pointer = { x: 0, y: 0, active: false, at: 0, mouse: true };
  // How firmly the pointer holds the line, where it leans it to, and how
  // brightly it lights it.
  let hold = 0, lean = 0, light = 0;
  let scale = 1, left = 0, top = 0, ratio = 1, fill: CanvasGradient | undefined;
  let visibleLeft = 0, visibleRight = viewWidth;

  function layout() {
    const width = frame.clientWidth, height = frame.clientHeight;
    if (!width || !height) return;
    ratio = Math.min(window.devicePixelRatio || 1, 2);
    scale = Math.min(width, MAX_WIDTH) / viewWidth;
    left = (width - viewWidth * scale) / 2;
    top = HEADROOM * height;
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * (1 + 2 * HEADROOM) * ratio);
    visibleLeft = -left / scale;
    visibleRight = (width - left) / scale;
    context!.setTransform(ratio * scale, 0, 0, ratio * scale, ratio * left, ratio * (top - viewY * scale));
    fill = context!.createLinearGradient(
      attribute(gradient!, "x1"),
      attribute(gradient!, "y1"),
      attribute(gradient!, "x2"),
      attribute(gradient!, "y2"),
    );
    for (const [offset, colour] of stops) fill.addColorStop(offset, colour);
  }
  const between = (values: Float32Array, x: number) => {
    const position = clamp(node(x), 0, nodes - 1.001);
    const index = Math.floor(position), part = position - index;
    return values[index]! * (1 - part) + values[index + 1]! * part;
  };
  const offset = (x: number) => bend(between(now, x));

  /** How far the pointer is from the resting line, measured straight across. */
  function reach() {
    const from = Math.max(0, Math.floor(node(pointer.x - GRAB)));
    const to = Math.min(nodes - 2, Math.ceil(node(pointer.x + GRAB)));
    let nearest = Infinity;
    for (let index = from; index <= to; index++) {
      const x = start + index * NODE, y = centre[index]!, rise = centre[index + 1]! - y;
      const along = clamp(
        ((pointer.x - x) * NODE + (pointer.y - y) * rise) / (NODE * NODE + rise * rise),
        0,
        1,
      );
      nearest = Math.min(
        nearest,
        Math.hypot(pointer.x - x - along * NODE, pointer.y - y - along * rise),
      );
    }
    return nearest;
  }
  function grip() {
    const distance = pointer.active ? reach() : Infinity;
    // The hold fades out as the pointer moves away from the line.
    hold = distance < GRAB ? 1 - (distance / GRAB) ** 2 : 0;
    // One lean for the whole stretch under the pointer, so it moves as a bump.
    lean = Math.sign(pointer.y - between(centre, pointer.x)) * Math.min(PULL, distance * 0.5);
  }

  function step(time: number) {
    const r2 = (SPEED * STEP / NODE) ** 2, damping = 0.45 * STEP / 2;
    const edge = (SPEED * STEP - NODE) / (SPEED * STEP + NODE);
    // Ripples come in bursts just left of the visible edge, like sound arriving.
    const burst = Math.max(0, Math.sin(time * 0.31) + Math.sin(time * 0.53 + 1.3) + Math.sin(time * 0.17 + 4)) / 3;
    const feed = Math.max(1, Math.min(nodes - 2, Math.round(node(visibleLeft - 40))));
    for (let index = 1; index < nodes - 1; index++) {
      let force = -2.5 * now[index]!;
      if (index === feed) force += 14_000 * burst * Math.sin(time * 6.6);
      if (hold) {
        const x = start + index * NODE, near = Math.exp(-(((x - pointer.x) / 48) ** 2));
        if (near > 0.01) force += near * hold * 150 * (lean - now[index]!);
      }
      next[index] = clamp(
        (2 * now[index]! - (1 - damping) * before[index]! +
          r2 * (now[index + 1]! - 2 * now[index]! + now[index - 1]!) + STEP * STEP * force) / (1 + damping),
        -2 * LIMIT,
        2 * LIMIT,
      );
    }
    // Both ends let waves leave instead of bouncing them back.
    next[0] = now[1]! + edge * (next[1]! - now[0]!);
    next[nodes - 1] = now[nodes - 2]! + edge * (next[nodes - 2]! - now[nodes - 1]!);
    [before, now, next] = [now, next, before];
  }

  function draw() {
    const paint = context!;
    paint.save();
    paint.setTransform(1, 0, 0, 1, 0, 0);
    paint.clearRect(0, 0, canvas.width, canvas.height);
    paint.restore();
    paint.strokeStyle = paint.fillStyle = fill!;
    paint.lineWidth = thickness;
    paint.lineJoin = "round";
    paint.beginPath();
    let begun = false;
    for (const [x, y] of smooth) {
      if (x < visibleLeft - 60) continue;
      if (begun) paint.lineTo(x, y + offset(x));
      else paint.moveTo(x, y + offset(x));
      begun = true;
    }
    paint.stroke();
    const snapped = (square: Square, x: number) =>
      Math.round(offset(x + square.size / 2) / square.quantum) * square.quantum;
    paint.beginPath();
    for (const square of squares) {
      paint.rect(square.x, square.y + snapped(square, square.x), square.size, square.size);
    }
    for (let x = lastX + pitch; x < visibleRight; x += pitch) {
      for (const square of column) {
        paint.rect(x, square.y + snapped(square, x), square.size, square.size);
      }
    }
    paint.fill();
    if (light < 0.01) return;
    // The pointer lights whatever part of the line is near it, smooth or pixels.
    const glow = paint.createRadialGradient(pointer.x, pointer.y, 0, pointer.x, pointer.y, GLOW);
    for (const part of [0, 0.2, 0.4, 0.6, 0.8, 1]) {
      glow.addColorStop(part, `rgb(255 255 255 / ${0.5 * light * (1 - part) ** 2})`);
    }
    paint.globalCompositeOperation = "source-atop";
    paint.fillStyle = glow;
    paint.fillRect(pointer.x - GLOW, pointer.y - GLOW, 2 * GLOW, 2 * GLOW);
    paint.globalCompositeOperation = "source-over";
  }

  let request = 0, clock = 0, previous = 0, shown = true, stopped = false;
  function tick(stamp: number) {
    request = 0;
    if (stopped) return;
    // A long pause (a hidden tab) is not caught up; the string just carries on.
    const elapsed = Math.min(0.05, previous ? (stamp - previous) / 1000 : STEP);
    previous = stamp;
    // A finger leaves no hover behind, so a touch lets go after a moment.
    if (pointer.active && !pointer.mouse && stamp - pointer.at > 1500) pointer.active = false;
    grip();
    light += ((pointer.active ? 1 : 0) - light) * Math.min(1, elapsed * 9);
    for (let spent = 0; spent < elapsed; spent += STEP) step(clock += STEP);
    draw();
    schedule();
  }
  function schedule() {
    if (!request && shown && !document.hidden && !stopped) {
      request = requestAnimationFrame(tick);
    }
  }
  function moved(event: PointerEvent) {
    const box = frame.getBoundingClientRect();
    const x = (event.clientX - box.left - left) / scale;
    const y = (event.clientY - box.top) / scale + viewY;
    const inside = event.clientY > box.top - 40 && event.clientY < box.bottom + 40;
    if (inside && pointer.active && hold) {
      // A quick stroke across the line plucks it, up to a set speed however
      // fast or often the pointer moves.
      const lift = clamp(y - pointer.y, -40, 40) * 0.06 * hold;
      const from = Math.max(1, Math.floor(node(x - 120))), to = Math.min(nodes - 2, Math.ceil(node(x + 120)));
      for (let index = from; index <= to; index++) {
        const span = start + index * NODE - x;
        const speed = now[index]! - before[index]! + Math.exp(-((span / 48) ** 2)) * lift;
        before[index] = now[index]! - clamp(speed, -SWING, SWING);
      }
    }
    pointer.x = x;
    pointer.y = y;
    pointer.active = inside;
    pointer.mouse = event.pointerType === "mouse";
    pointer.at = performance.now();
  }
  const away = () => (pointer.active = false);
  const resized = new ResizeObserver(() => {
    layout();
    schedule();
  });
  const seen = new IntersectionObserver(([entry]) => {
    shown = Boolean(entry?.isIntersecting);
    previous = 0;
    schedule();
  });
  const woke = () => {
    previous = 0;
    schedule();
  };
  layout();
  resized.observe(frame);
  seen.observe(frame);
  window.addEventListener("pointermove", moved, { passive: true });
  document.documentElement.addEventListener("pointerleave", away);
  document.addEventListener("visibilitychange", woke);
  schedule();
  return () => {
    stopped = true;
    cancelAnimationFrame(request);
    resized.disconnect();
    seen.disconnect();
    window.removeEventListener("pointermove", moved);
    document.documentElement.removeEventListener("pointerleave", away);
    document.removeEventListener("visibilitychange", woke);
  };
}
