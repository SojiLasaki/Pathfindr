import { buildRoute, locate, pointAt, nextManeuver, laneAdvice, formatDistance } from './guidance.js';

const $ = (id) => document.getElementById(id);
const imperial = /-(US|GB|LR|MM)$/i.test(navigator.language);

// Limits that keep API usage (and billing) low.
const REROUTE_COOLDOWN_MS = 30000;
const MAX_REROUTES = 5;

const ARROWS = {
  left: 'M17 21V11a3 3 0 0 0-3-3H5m5-5L5 8l5 5',
  right: 'M7 21V11a3 3 0 0 1 3-3h9m-5-5 5 5-5 5',
  straight: 'M12 21V4m-6 6 6-6 6 6',
};

let trip = null;
let laneCount = 3;
let currentLane = 1;
let voiceOn = true;
let mapsPromise = null;

function status(message, isError = false) {
  $('status').textContent = message;
  $('status').classList.toggle('error', isError);
}

async function startCamera() {
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 } },
      audio: false,
    });
    $('camera').srcObject = stream;
  } catch {
    status('Camera unavailable. Allow camera access over HTTPS; guidance still works without it.', true);
  }
}

// Loaded only when a real route is requested, so the sample drive costs nothing.
function loadMaps() {
  mapsPromise ??= new Promise((resolve, reject) => {
    const key = window.PATHFINDR_CONFIG?.googleMapsApiKey;
    if (!key) return reject(new Error('Add your Google Maps key to config.js (see config.example.js).'));
    window.gm_authFailure = () => status('Google rejected the API key. Check its restrictions and billing.', true);
    window.onMapsReady = resolve;
    const script = document.createElement('script');
    script.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(key)}&v=weekly&loading=async&callback=onMapsReady`;
    script.onerror = () => {
      mapsPromise = null;
      reject(new Error('Could not load Google Maps. Check your connection.'));
    };
    document.head.append(script);
  });
  return mapsPromise;
}

const plain = (p) => ({
  lat: typeof p.lat === 'function' ? p.lat() : p.lat,
  lng: typeof p.lng === 'function' ? p.lng() : p.lng,
});

const stripHtml = (html) => new DOMParser()
  .parseFromString(html.replaceAll('<div', ' <div'), 'text/html').body.textContent;

async function requestRoutes(origin, destination) {
  const { Route, DirectionsService } = await google.maps.importLibrary('routes');
  const request = { origin, destination, travelMode: 'DRIVING' };
  try {
    return (await Route.computeRoutes({ ...request, fields: ['legs'] })).routes;
  } catch (error) {
    // Some older keys only have the legacy Directions API enabled.
    try {
      const { routes } = await new DirectionsService().route(request);
      return routes.map((route) => ({
        legs: route.legs.map((leg) => ({
          steps: leg.steps.map((s) => ({ ...s, instructions: stripHtml(s.instructions) })),
        })),
      }));
    } catch {
      console.error(error);
      throw new Error('Google could not route this trip. Check the addresses, and that the Routes API is enabled for your key.');
    }
  }
}

async function fetchRoute(origin, destination) {
  await loadMaps();
  const routes = await requestRoutes(origin, destination);
  if (!routes?.length) throw new Error('No driving route found.');
  return buildRoute(routes[0].legs.flatMap((leg) => leg.steps).map((step) => ({
    maneuver: step.maneuver,
    instruction: step.instructions,
    path: step.path.map(plain),
  })));
}

function sampleRoute() {
  const at = (north, east) => ({ lat: 37.33 + north / 111320, lng: -122.03 + east / 88500 });
  const step = (maneuver, instruction, a, b) => ({ maneuver, instruction, path: [at(...a), at(...b)] });
  return buildRoute([
    step('DEPART', 'Head north', [0, 0], [700, 0]),
    step('TURN_LEFT', 'Turn left onto Sample Avenue', [700, 0], [700, -900]),
    step('RAMP_RIGHT', 'Take the ramp on the right', [700, -900], [1500, -900]),
    step('TURN_RIGHT', 'Turn right onto Demo Street', [1500, -900], [1500, -500]),
  ]);
}

const getPosition = () => new Promise((resolve, reject) => {
  navigator.geolocation.getCurrentPosition(
    (p) => resolve({ lat: p.coords.latitude, lng: p.coords.longitude }),
    () => reject(new Error('Location unavailable. Allow location access, or enter a start and use preview.')),
    { enableHighAccuracy: true, timeout: 15000 },
  );
});

async function drawMap(t) {
  $('map').hidden = !t.destination;
  if (!t.destination) return;
  const { Map, Polyline, Circle } = await google.maps.importLibrary('maps');
  if (trip !== t) return;
  t.map ??= new Map($('map'), {
    zoom: 16, center: t.route.points[0], disableDefaultUI: true, gestureHandling: 'none',
    colorScheme: 'DARK', keyboardShortcuts: false,
  });
  t.line?.setMap(null);
  t.line = new Polyline({ map: t.map, path: t.route.points, strokeColor: '#0a84ff', strokeWeight: 6 });
  t.dot ??= new Circle({ map: t.map, radius: 12, fillColor: '#fff', fillOpacity: 1, strokeColor: '#0a84ff', strokeWeight: 4 });
}

function speak(text) {
  if (!voiceOn || !window.speechSynthesis) return;
  speechSynthesis.cancel();
  speechSynthesis.speak(new SpeechSynthesisUtterance(text));
}

function renderLanes(targets) {
  $('lanes').replaceChildren(...Array.from({ length: laneCount }, (_, i) => {
    const lane = document.createElement('button');
    lane.type = 'button';
    lane.className = `lane${targets.includes(i) ? ' target' : ''}${i === currentLane ? ' current' : ''}`;
    lane.setAttribute('aria-label', `Lane ${i + 1} from left${targets.includes(i) ? ', recommended' : ''}`);
    lane.setAttribute('aria-pressed', String(i === currentLane));
    lane.innerHTML = `<b>↑</b><span>${i === currentLane ? 'You' : i + 1}</span>`;
    lane.onclick = () => { currentLane = i; render(); };
    return lane;
  }));
}

function render() {
  if (!trip?.position) return;
  const { route, travelled, speed } = trip;
  const next = nextManeuver(route, travelled);
  const advice = laneAdvice({ ...next, speed, laneCount, currentLane });
  const arrived = route.total - travelled < 30;
  if (arrived) Object.assign(advice, { title: "You've arrived", detail: 'Park when it is safe', level: 'ok' });

  const side = /LEFT/i.test(next.maneuver) ? 'left' : /RIGHT/i.test(next.maneuver) ? 'right' : 'straight';
  $('arrow').firstElementChild.setAttribute('d', ARROWS[side]);
  $('gap').textContent = formatDistance(next.distance, imperial);
  $('instruction').textContent = next.instruction || 'Continue';
  $('advice').textContent = advice.title;
  $('detail').textContent = advice.detail;
  $('director').className = `director glass ${advice.level}`;
  $('remaining').textContent = `${formatDistance(route.total - travelled, imperial)} remaining${trip.simulated ? ' · Preview' : ''}`;

  // Rebuild only on change so keyboard focus and taps aren't lost on every GPS fix.
  const lanesKey = `${laneCount}|${currentLane}|${advice.targets}`;
  if (lanesKey !== trip.lanesKey) {
    const hadFocus = [...$('lanes').children].includes(document.activeElement);
    trip.lanesKey = lanesKey;
    renderLanes(advice.targets);
    if (hadFocus) $('lanes').children[currentLane].focus();
  }

  if (advice.title !== trip.spoken) {
    trip.spoken = advice.title;
    speak(advice.level === 'move' ? `${advice.title}. ${next.instruction}` : advice.title);
  }
}

function moveTo(position, speed) {
  const here = locate(trip.route, position);
  Object.assign(trip, { position, speed, travelled: here.along });
  trip.map?.setCenter(position);
  trip.dot?.setCenter(position);
  render();
  return here.off;
}

function drive(t) {
  const speed = 14; // m/s
  let metres = 0;
  moveTo(t.route.points[0], speed);
  t.timer = setInterval(() => {
    metres = Math.min(metres + speed / 2, t.route.total);
    moveTo(pointAt(t.route, metres), speed);
    if (metres >= t.route.total) clearInterval(t.timer);
  }, 500);
}

function follow(t) {
  let offCount = 0;
  let lastReroute = Date.now();
  let reroutes = 0;
  t.watch = navigator.geolocation.watchPosition(async ({ coords }) => {
    if (trip !== t) return;
    const position = { lat: coords.latitude, lng: coords.longitude };
    const off = moveTo(position, coords.speed || 0);
    offCount = off > 60 && coords.accuracy < 50 ? offCount + 1 : 0;
    if (offCount < 3 || reroutes >= MAX_REROUTES || Date.now() - lastReroute < REROUTE_COOLDOWN_MS) return;

    offCount = 0;
    reroutes++;
    lastReroute = Date.now();
    try {
      const route = await fetchRoute(position, t.destination);
      if (trip !== t) return;
      t.route = route;
      await drawMap(t);
      moveTo(position, coords.speed || 0);
    } catch {
      $('remaining').textContent = 'Could not reroute. Showing the previous route.';
    }
  }, () => {
    $('remaining').textContent = 'Waiting for GPS signal…';
  }, { enableHighAccuracy: true, maximumAge: 1000 });
}

async function begin(route, { simulated, destination }) {
  trip = { route, simulated, destination, travelled: 0 };
  const t = trip;
  $('setup').hidden = true;
  $('hud').hidden = false;
  try {
    await drawMap(t);
  } catch {
    $('map').hidden = true;
  }
  if (trip !== t) return;
  (simulated ? drive : follow)(t);
  navigator.wakeLock?.request('screen').then((lock) => {
    if (trip === t) t.lock = lock;
    else lock.release();
  }).catch(() => {});
}

function end() {
  clearInterval(trip.timer);
  if (trip.watch !== undefined) navigator.geolocation.clearWatch(trip.watch);
  trip.line?.setMap(null);
  trip.dot?.setMap(null);
  trip.lock?.release();
  window.speechSynthesis?.cancel();
  trip = null;
  $('map').replaceChildren();
  $('hud').hidden = true;
  $('setup').hidden = false;
}

$('trip').addEventListener('submit', async (event) => {
  event.preventDefault();
  const from = $('from').value.trim();
  const destination = $('to').value.trim();
  // A typed start isn't where the device is, so it can only be previewed.
  const simulated = $('simulate').checked || Boolean(from);
  $('go').disabled = $('sample').disabled = true;
  status('Finding your route…');
  try {
    const route = await fetchRoute(from || await getPosition(), destination);
    status('');
    await begin(route, { simulated, destination });
  } catch (error) {
    status(error.message, true);
  } finally {
    $('go').disabled = $('sample').disabled = false;
  }
});

$('sample').onclick = () => begin(sampleRoute(), { simulated: true });
$('end').onclick = end;
$('voice').onclick = () => {
  voiceOn = !voiceOn;
  $('voice').textContent = voiceOn ? 'Voice on' : 'Voice off';
  $('voice').setAttribute('aria-pressed', String(voiceOn));
  if (!voiceOn) window.speechSynthesis?.cancel();
};
const setLanes = (n) => {
  laneCount = Math.max(2, Math.min(5, n));
  currentLane = Math.min(currentLane, laneCount - 1);
  render();
};
$('fewer').onclick = () => setLanes(laneCount - 1);
$('more').onclick = () => setLanes(laneCount + 1);

startCamera();
