// Pure route + lane logic (no DOM, no network).

const R = 6371000;
const rad = (d) => (d * Math.PI) / 180;

export function distance(a, b) {
  const x = rad(b.lng - a.lng) * Math.cos(rad((a.lat + b.lat) / 2));
  const y = rad(b.lat - a.lat);
  return Math.hypot(x, y) * R;
}

/** steps: [{ maneuver, instruction, path: [{lat,lng}] }] */
export function buildRoute(steps) {
  const points = [];
  const along = [];
  const stepStarts = [];
  let total = 0;
  for (const step of steps) {
    stepStarts.push(total);
    for (const p of step.path) {
      if (points.length) total += distance(points.at(-1), p);
      points.push(p);
      along.push(total);
    }
  }
  return { steps, points, along, stepStarts, total };
}

/** Snap a position to the route: metres travelled and metres off the line. */
export function locate(route, pos) {
  let best = { along: 0, off: Infinity };
  const k = Math.cos(rad(pos.lat));
  const xy = (p) => [rad(p.lng - pos.lng) * k * R, rad(p.lat - pos.lat) * R];
  for (let i = 1; i < route.points.length; i++) {
    const [ax, ay] = xy(route.points[i - 1]);
    const [bx, by] = xy(route.points[i]);
    const dx = bx - ax;
    const dy = by - ay;
    const len = dx * dx + dy * dy;
    const t = len ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len)) : 0;
    const off = Math.hypot(ax + t * dx, ay + t * dy);
    if (off < best.off) {
      best = { off, along: route.along[i - 1] + t * (route.along[i] - route.along[i - 1]) };
    }
  }
  return best;
}

export function pointAt(route, metres) {
  const i = route.along.findIndex((d) => d >= metres);
  if (i <= 0) return i === 0 ? route.points[0] : route.points.at(-1);
  const a = route.points[i - 1];
  const b = route.points[i];
  const t = (metres - route.along[i - 1]) / (route.along[i] - route.along[i - 1] || 1);
  return { lat: a.lat + (b.lat - a.lat) * t, lng: a.lng + (b.lng - a.lng) * t };
}

// Accepts both Routes API (TURN_LEFT) and legacy Directions (turn-left) names.
export function classify(maneuver) {
  const m = String(maneuver || '').toUpperCase().replaceAll('-', '_');
  const side = m.includes('LEFT') ? 'left' : m.includes('RIGHT') ? 'right' : null;
  const gentle = /SLIGHT|FORK|RAMP|KEEP/.test(m);
  return { side, gentle };
}

export function nextManeuver(route, travelled) {
  for (let i = 1; i < route.steps.length; i++) {
    const gap = route.stepStarts[i] - travelled;
    const step = route.steps[i];
    if (gap > 5 && classify(step.maneuver).side) {
      return { ...step, distance: gap };
    }
  }
  return { maneuver: 'ARRIVE', instruction: 'Arrive at your destination', distance: Math.max(0, route.total - travelled) };
}

/** Lanes are numbered 0 (leftmost) to laneCount - 1. */
export function laneAdvice({ maneuver, distance: gap, speed = 0, laneCount, currentLane }) {
  const all = [...Array(laneCount).keys()];
  const { side, gentle } = classify(maneuver);
  // Start lane changes ~30 s ahead, never less than 500 m or more than 1600 m.
  const window = Math.min(1600, Math.max(500, speed * 30));

  if (!side || gap > window) {
    return { targets: all, shift: 0, level: 'ok', title: 'Stay in your lane', detail: 'No lane change needed yet' };
  }

  const width = gentle ? Math.max(1, Math.floor(laneCount / 2)) : 1;
  const targets = side === 'left' ? all.slice(0, width) : all.slice(-width);
  const goal = targets.includes(currentLane)
    ? currentLane
    : side === 'left' ? targets.at(-1) : targets[0];
  const shift = goal - currentLane;

  if (!shift) {
    return { targets, shift, level: 'ok', title: 'Hold this lane', detail: `You're set to go ${side}` };
  }
  if (gap < 60) {
    return { targets, shift, level: 'late', title: 'Continue safely', detail: "Don't cut across. We'll find another way" };
  }
  const n = Math.abs(shift);
  const dir = shift < 0 ? 'left' : 'right';
  return {
    targets,
    shift,
    level: 'move',
    title: n === 1 ? `Move one lane ${dir}` : `Move ${n} lanes ${dir}`,
    detail: 'Signal and check your blind spot',
  };
}

export function formatDistance(m, imperial) {
  if (imperial) {
    const ft = m * 3.28084;
    return ft < 1000 ? `${Math.round(ft / 50) * 50} ft` : `${(m / 1609.344).toFixed(1)} mi`;
  }
  return m < 1000 ? `${Math.round(m / 10) * 10} m` : `${(m / 1000).toFixed(1)} km`;
}
