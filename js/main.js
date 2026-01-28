/**
 * main.js — Aura-Sys Three.js scene orchestrator.
 *
 * Sources (switchable at runtime):
 *   SIMULATOR — built-in Web Worker (default, no deps)
 *   LIVE      — sys_bridge.py via WebSocket (real /proc data)
 */

import * as THREE         from 'three';
import { OrbitControls }  from 'three/addons/controls/OrbitControls.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass }     from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass }from 'three/addons/postprocessing/UnrealBloomPass.js';
import { ShaderPass }     from 'three/addons/postprocessing/ShaderPass.js';
import { CSS2DRenderer, CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js';

import { NODES, CONNECTIONS, BUS_COLORS, buildNodeMap } from './topology.js';
import { loadDBC, decodeFrame, setDBC }                 from './parser.js';
import { RingBuffer }                                    from './ringBuffer.js';
import { ParticleSystem }                                from './particles.js';
import { AudioEngine }                                   from './audio.js';
import { EntropyEngine }                                 from './entropy.js';
import { HUD }                                           from './hud.js';
import { WSSource }                                      from './ws_source.js';
import {
  NodeVertexShader, NodeFragmentShader,
  BusLineVertexShader, BusLineFragmentShader,
  GridVertexShader, GridFragmentShader,
} from './shaders.js';

// ── App state ──────────────────────────────────────────────────────────────────
const state = {
  ghostMode:      true,
  entropyMode:    false,
  influenceGraph: false,
  audioEnabled:   false,
  isReplaying:    false,
  simSpeed:       1.0,
  paused:         false,
  liveMode:       false,   // true = WebSocket bridge; false = Worker
};

// ── Globals ────────────────────────────────────────────────────────────────────
let renderer, camera, scene, composer, controls, labelRenderer;
let nodeMeshes    = {};
let nodeMaterials = {};
let busLines      = {};
let shockwaves    = [];
let influenceEdges= [];
let nodeMap;

let particles, audio, entropy, hud, ringBuffer;
let worker;       // simulator Web Worker
let wsSource;     // live /proc bridge

const pulseTimers    = {};
const nodeActivity   = {};
const influenceMatrix= {};

let clock      = new THREE.Clock();
let fpsFrames  = 0;
let fpsLast    = performance.now();
let _logThrottle = 0;

// Refs to non-standard scene properties (post-process + grid)
let _gridMat, _finalPass;

// ──────────────────────────────────────────────────────────────────────────────
// INIT
// ──────────────────────────────────────────────────────────────────────────────
async function init() {
  nodeMap    = buildNodeMap();
  ringBuffer = new RingBuffer(72000);
  audio      = new AudioEngine();
  entropy    = new EntropyEngine(64);
  hud        = new HUD();

  // DBC is optional for system mode (signals are in meta) — load quietly
  try { await loadDBC('./data/default_dbc.json'); } catch (_) {}

  setupRenderer();
  setupCamera();
  setupLights();
  setupGrid();
  buildNodes();
  buildBusLines();
  setupLabelRenderer();

  particles = new ParticleSystem(scene);
  particles.setNodeMap(nodeMap);
  particles.setGhostMode(state.ghostMode);

  setupPostProcessing();
  setupWorker();
  setupWSSource();
  setupControls();
  setupEventListeners();

  hud.onScrub = (pos) => {
    state.isReplaying = pos < 0.999;
    if (!state.isReplaying) {
      hud.notify('▶ Back to live', 'info');
    }
  };

  // Time Machine replay loop — drip-feeds ring buffer frames when scrubbing
  setInterval(() => {
    if (!state.isReplaying) return;
    const pos = hud.getScrubberPos();          // 0 = oldest, 1 = live
    const totalFrames = ringBuffer.size;
    if (totalFrames < 2) return;
    // Determine the window: show ~2s worth of frames around the scrub position
    const targetIdx = Math.floor(pos * (totalFrames - 1));
    const windowSize = Math.min(20, totalFrames);
    const startIdx   = Math.max(0, targetIdx - windowSize);
    const frames     = ringBuffer.slice(startIdx, targetIdx + 1);
    for (const frame of frames) {
      if (!frame) continue;
      // Re-drive visuals only (no ring buffer push, no audio spam)
      pulseNode(frame.nodeId);
      const bytes = frame.data?.length
        ? frame.data
        : [Math.round((frame.meta?.usage_pct ?? 0) * 2.55)];
      const entLevel = entropy.update(frame.nodeId, bytes);
      updateNodeEntropy(frame.nodeId, entLevel);
    }
  }, 200);

  setInterval(() => audio.checkSilence(NODES.map(n => n.id)), 8000);
  setInterval(updateBusLoad, 400);
  setInterval(rebuildInfluenceGraph, 3000);

  animate();
  window.dispatchEvent(new Event('aura-sys-ready'));
  hud.notify('⬡ Aura-Sys ready — simulator running', 'success');
}

// ── Renderer ──────────────────────────────────────────────────────────────────
function setupRenderer() {
  renderer = new THREE.WebGLRenderer({ canvas: document.getElementById('canvas'), antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.setClearColor(0x020408);
  renderer.toneMapping        = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 0.9;
  scene = new THREE.Scene();
  scene.fog = new THREE.FogExp2(0x020408, 0.022);
}

function setupCamera() {
  camera = new THREE.PerspectiveCamera(55, window.innerWidth / window.innerHeight, 0.1, 200);
  camera.position.set(0, 10, 18);
  camera.lookAt(0, 0, 0);
}

function setupLights() {
  scene.add(new THREE.AmbientLight(0x0a1a2a, 2.5));
  const dir = new THREE.DirectionalLight(0xffffff, 0.4);
  dir.position.set(5, 10, 5);
  scene.add(dir);

  const pl1 = new THREE.PointLight(0xFF6B35, 1.0, 14);
  pl1.position.set(0, -1, -3);
  scene.add(pl1);

  const pl2 = new THREE.PointLight(0x00E5FF, 0.7, 12);
  pl2.position.set(-3, 1, 0);
  scene.add(pl2);

  const pl3 = new THREE.PointLight(0x39FF14, 0.5, 10);
  pl3.position.set(0, 2, 4);
  scene.add(pl3);
}

function setupGrid() {
  const geo   = new THREE.PlaneGeometry(50, 50, 1, 1);
  const mat   = new THREE.ShaderMaterial({
    uniforms:       { time: { value: 0 } },
    vertexShader:   GridVertexShader,
    fragmentShader: GridFragmentShader,
    transparent: true, depthWrite: false, side: THREE.DoubleSide,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.rotation.x = -Math.PI / 2;
  mesh.position.y = -1.4;
  scene.add(mesh);
  _gridMat = mat;

  const helper = new THREE.GridHelper(48, 48, 0x0a1a28, 0x061018);
  helper.position.y = -1.39;
  scene.add(helper);
}

function buildNodes() {
  for (const node of NODES) {
    const geo   = new THREE.SphereGeometry(1, 32, 32);   // one geo per node
    const color = new THREE.Color(node.color);
    const mat   = new THREE.ShaderMaterial({
      uniforms: {
        baseColor:      { value: color },
        entropyColor:   { value: new THREE.Color(0x0088ff) },
        entropyBlend:   { value: 0.0 },
        pulseIntensity: { value: 0.0 },
        gatewayPulse:   { value: node.isGateway ? 1.0 : 0.0 },
        time:           { value: 0.0 },
      },
      vertexShader: NodeVertexShader, fragmentShader: NodeFragmentShader,
      transparent: true,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.scale.setScalar(node.radius);
    mesh.position.set(...node.pos);
    mesh.userData = { nodeId: node.id, node };
    scene.add(mesh);
    nodeMeshes[node.id]    = mesh;
    nodeMaterials[node.id] = mat;
    addNodeLabel(node);
  }
}

function addNodeLabel(node) {
  const div = document.createElement('div');
  div.className   = 'node-label';
  div.textContent = node.name;
  div.dataset.nodeId = node.id;

  const label = new CSS2DObject(div);
  // Position the anchor just below the sphere's bottom edge.
  // CSS2DRenderer centers the element on the anchor by default, so we
  // shift the div downward by 50% of its own height via CSS transform
  // so the top of the label sits at the anchor point (= bottom of sphere).
  label.position.set(0, -(node.radius + 0.15), 0);
  div.style.transform = 'translateY(50%)';
  label.userData = { nodeId: node.id };

  // Attach to the node mesh so it moves with it
  nodeMeshes[node.id].add(label);
}

function buildBusLines() {
  for (const [srcId, dstId, busType] of CONNECTIONS) {
    const sn = nodeMap[srcId], dn = nodeMap[dstId];
    if (!sn || !dn) continue;
    const curve = new THREE.LineCurve3(
      new THREE.Vector3(...sn.pos), new THREE.Vector3(...dn.pos)
    );
    const geo = new THREE.TubeGeometry(curve, 1, 0.014, 6, false);
    const mat = new THREE.ShaderMaterial({
      uniforms: {
        lineColor: { value: new THREE.Color(BUS_COLORS[busType] ?? 0xffffff) },
        time:      { value: 0 },
        busLoad:   { value: 0 },
      },
      vertexShader: BusLineVertexShader, fragmentShader: BusLineFragmentShader,
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    });
    scene.add(new THREE.Mesh(geo, mat));
    busLines[`${srcId}→${dstId}`] = { mat, busType };
  }
}

function setupPostProcessing() {
  composer = new EffectComposer(renderer);
  composer.addPass(new RenderPass(scene, camera));
  composer.addPass(new UnrealBloomPass(
    new THREE.Vector2(window.innerWidth, window.innerHeight),
    0.45,   // strength  (was 1.5 — way too bright)
    0.4,    // radius
    0.85    // threshold (only very bright pixels bloom)
  ));
  const fp = new ShaderPass({
    uniforms: { tDiffuse: { value: null }, time: { value: 0 } },
    vertexShader: `varying vec2 vUv;void main(){vUv=uv;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0);}`,
    fragmentShader: `
      uniform sampler2D tDiffuse; uniform float time; varying vec2 vUv;
      void main(){
        vec2 d=vUv-0.5; float dist=length(d);
        vec2 sd=dist>0.0001?d/dist:vec2(0.0);
        vec2 off=sd*dist*0.003;
        float r=texture2D(tDiffuse,clamp(vUv+off,0.0,1.0)).r;
        float g=texture2D(tDiffuse,vUv).g;
        float b=texture2D(tDiffuse,clamp(vUv-off,0.0,1.0)).b;
        float vig=1.0-smoothstep(0.5,1.2,dist*1.4);
        gl_FragColor=vec4(vec3(r,g,b)*vig,1.0);
      }`,
  });
  composer.addPass(fp);
  _finalPass = fp;
}

function setupControls() {
  controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping    = true;
  controls.dampingFactor    = 0.06;
  controls.minDistance      = 3;
  controls.maxDistance      = 40;
  controls.minPolarAngle    = 0;              // can look straight down from above
  controls.maxPolarAngle    = Math.PI;        // can look straight up from below
  controls.enablePan        = true;           // allow panning in all directions
  controls.panSpeed         = 0.8;
  controls.screenSpacePanning = true;         // pan moves up/down in screen space (not floor-locked)
  controls.target.set(0, 0, 0);
}

function setupLabelRenderer() {
  labelRenderer = new CSS2DRenderer();
  labelRenderer.setSize(window.innerWidth, window.innerHeight);
  labelRenderer.domElement.style.position = 'absolute';
  labelRenderer.domElement.style.top      = '0';
  labelRenderer.domElement.style.left     = '0';
  labelRenderer.domElement.style.pointerEvents = 'none';
  labelRenderer.domElement.style.zIndex   = '5';  // below HUD panels (z-index: 100)
  document.body.appendChild(labelRenderer.domElement);
}

// ── Data sources ───────────────────────────────────────────────────────────────
function setupWorker() {
  worker = new Worker('./js/simulator.js');
  worker.onmessage = ({ data }) => {
    if (state.liveMode) return;  // muted while WS feed is active
    if (data.type === 'frame') onFrame(data.frame);
    if (data.type === 'error') onError(data.frame);
    if (data.type === 'hello') hud.onMachineInfo?.(data);
  };
  worker.onerror = e => console.error('[Worker]', e);
}

function setupWSSource() {
  wsSource = new WSSource('ws://127.0.0.1:8765');

  wsSource.onframe = (frame, msg) => {
    if (!state.liveMode) return;
    // Dynamically hide core nodes beyond the machine's actual core count
    if (msg?.total_cores && msg.total_cores !== _detectedCores) {
      _detectedCores = msg.total_cores;
      _applyCoreMask(_detectedCores);
    }
    onFrame(frame);
  };
  wsSource.onerror = (frame) => {
    if (!state.liveMode) return;
    onError(frame);
  };
  wsSource.onstatus = ({ connected, msg }) => {
    updateLiveIndicator(connected);
    hud.notify(connected ? `📡 Live data: ${msg}` : `⚠ ${msg}`, connected ? 'success' : 'warning');
  };
  wsSource.onhello = (info) => {
    hud.onMachineInfo?.(info);
    hud.notify(`🖥 ${info.hostname}  •  ${info.num_cores}-core  •  ${info.ram_total_mb} MB RAM`, 'success');
    if (info.num_cores) _applyCoreMask(info.num_cores);
  };
}

let _detectedCores = 8;

/** Hide/show core node meshes + labels based on actual core count */
function _applyCoreMask(numCores) {
  for (let i = 0; i < 16; i++) {
    const mesh = nodeMeshes[`cpu_core_${i}`];
    if (mesh) mesh.visible = i < numCores;
    // Also hide the CSS label
    const div = document.querySelector(`.node-label[data-node-id="cpu_core_${i}"]`);
    if (div) div.style.display = i < numCores ? '' : 'none';
  }
}

function activateLiveMode() {
  state.liveMode = true;
  worker.postMessage({ cmd: 'pause' });
  ringBuffer.clear();
  wsSource.connect();
  styleToggle('btn-live', true);
  document.getElementById('btn-live').textContent = '📡 Live System';
  updateLiveIndicator(false);
  hud.notify('📡 Connecting to sys_bridge.py…', 'info');
}

function deactivateLiveMode() {
  state.liveMode = false;
  wsSource.disconnect();
  worker.postMessage({ cmd: 'resume' });
  styleToggle('btn-live', false);
  document.getElementById('btn-live').textContent = '📡 Live System';
  updateLiveIndicator(false);
  hud.notify('🔬 Switched to built-in simulator', 'info');
}

function updateLiveIndicator(connected) {
  const el = document.getElementById('live-indicator');
  if (!el) return;
  if (!state.liveMode) {
    el.textContent = '◉ SIMULATOR';
    el.className   = 'live-badge live-sim';
  } else if (connected) {
    el.textContent = '◉ LIVE /proc';
    el.className   = 'live-badge live-on';
  } else {
    el.textContent = '◌ CONNECTING…';
    el.className   = 'live-badge live-wait';
  }
}

// ── Frame processing ───────────────────────────────────────────────────────────
function onFrame(frame) {
  if (state.isReplaying) return;

  ringBuffer.push(frame);
  nodeActivity[frame.nodeId] = Date.now();

  // Entropy (use data bytes, or usage_pct to synthesize a byte)
  const bytes = frame.data?.length
    ? frame.data
    : [Math.round((frame.meta?.usage_pct ?? 0) * 2.55)];
  const entLevel = entropy.update(frame.nodeId, bytes);
  updateNodeEntropy(frame.nodeId, entLevel);

  // Update node label if it carries a live label
  if (frame.meta?.label) updateNodeLiveLabel(frame.nodeId, frame.meta.label);

  // Selected-node signal panel
  const now = performance.now();
  if (hud._selectedNode?.id === frame.nodeId && now - _logThrottle > 150) {
    hud.showNodeMeta(hud._selectedNode, frame.meta ?? {}, entLevel);
  }

  // Spawn particle — route to connected destination (kernel for most, cpu_pkg for cores)
  const src = nodeMap[frame.nodeId];
  const dstId = frame.nodeId.startsWith('cpu_core_') ? 'cpu_pkg' : 'kernel';
  const dst = nodeMap[dstId] ?? nodeMap['kernel'];
  if (src && dst) {
    particles.spawnPacket(frame, src.pos, dst.pos, BUS_COLORS[frame.bus] ?? 0xffffff);
  }

  audio.onFrame(frame);
  pulseNode(frame.nodeId);

  if (now - _logThrottle > 33) {
    hud.logFrame(frame);
    _logThrottle = now;
  }

  trackInfluence(frame.nodeId, 'kernel');
}

function onError(frame) {
  ringBuffer.push(frame);
  nodeActivity[frame.nodeId] = Date.now();
  audio.onError(frame);
  flashNodeError(frame.nodeId);
  hud.logFrame(frame);
  hud.notify(`⚡ Fault: ${frame.nodeId}  (${frame.meta?.label ?? frame.bus})`, 'error');
}

// ── Node visual state ──────────────────────────────────────────────────────────
function pulseNode(id) { pulseTimers[id] = 1.0; }

function flashNodeError(id) {
  const mat = nodeMaterials[id];
  if (!mat) return;
  mat.uniforms.entropyColor.value.setHex(0xFF1744);
  mat.uniforms.entropyBlend.value = 1.0;
  setTimeout(() => updateNodeEntropy(id, entropy.getLevel(id)), 1800);
}

function updateNodeEntropy(id, level) {
  const mat = nodeMaterials[id];
  if (!mat) return;
  if (state.entropyMode) {
    const rgb = EntropyEngine.levelToColor(level).match(/\d+/g);
    mat.uniforms.entropyColor.value.setRGB(rgb[0] / 255, rgb[1] / 255, rgb[2] / 255);
    mat.uniforms.entropyBlend.value = 0.88;
  } else {
    mat.uniforms.entropyBlend.value = 0.0;
  }
}

// Live label sprites: update canvas texture per frame for hot nodes
const _labelCanvases = {};

// Live label update — show metric as a second line under the node name, never replace it
function updateNodeLiveLabel(id, label) {
  const now = performance.now();
  const last = _labelCanvases[id]?.last ?? 0;
  if (now - last < 500) return;
  _labelCanvases[id] = { last: now };

  const div = document.querySelector(`.node-label[data-node-id="${id}"]`);
  if (!div) return;
  const node = nodeMap[id];
  if (!node) return;
  // Keep name on first line, metric on second line
  div.innerHTML = `<span class="node-label-name">${node.name}</span><span class="node-label-metric">${label}</span>`;
}

// ── Shockwave ──────────────────────────────────────────────────────────────────
function spawnShockwave(pos, color = 0xFF1744) {
  const geo  = new THREE.RingGeometry(0.01, 0.4, 48);
  const mat  = new THREE.MeshBasicMaterial({ color, transparent: true, side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending });
  const ring = new THREE.Mesh(geo, mat);
  ring.position.copy(pos);
  ring.lookAt(camera.position);
  scene.add(ring);
  shockwaves.push({ mesh: ring, mat, t: 0, maxR: 5 + Math.random() * 3 });
}

function updateShockwaves(dt) {
  for (let i = shockwaves.length - 1; i >= 0; i--) {
    const sw = shockwaves[i];
    sw.t += dt * 1.6;
    sw.mesh.scale.setScalar(1 + sw.t * sw.maxR);
    sw.mat.opacity = Math.max(0, 0.7 * (1 - sw.t));
    sw.mesh.lookAt(camera.position);
    if (sw.t >= 1) {
      scene.remove(sw.mesh);
      sw.mesh.geometry.dispose(); sw.mat.dispose();
      shockwaves.splice(i, 1);
    }
  }
}

// ── Influence graph ────────────────────────────────────────────────────────────
function trackInfluence(src, dst) {
  const key = `${src}→${dst}`;
  influenceMatrix[key] = (influenceMatrix[key] ?? 0) + 1;
}

function rebuildInfluenceGraph() {
  if (!state.influenceGraph) return;
  for (const e of influenceEdges) { scene.remove(e); e.geometry?.dispose(); e.material?.dispose(); }
  influenceEdges = [];
  const pairs = Object.entries(influenceMatrix).sort((a, b) => b[1] - a[1]).slice(0, 40);
  const max   = pairs[0]?.[1] ?? 1;
  for (const [key, count] of pairs) {
    const [srcId, dstId] = key.split('→');
    const sn = nodeMap[srcId], dn = nodeMap[dstId];
    if (!sn || !dn) continue;
    const geo = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(...sn.pos), new THREE.Vector3(...dn.pos),
    ]);
    const mat = new THREE.LineBasicMaterial({
      color: 0xFFFFFF, transparent: true, opacity: 0.12 + (count / max) * 0.5,
      blending: THREE.AdditiveBlending, depthWrite: false,
    });
    const line = new THREE.Line(geo, mat);
    scene.add(line);
    influenceEdges.push(line);
  }
}

// ── Bus load ───────────────────────────────────────────────────────────────────
function updateBusLoad() {
  const loads = ringBuffer.getBusLoad(1000);
  hud.updateBusLoad(loads);
  hud.pushWaveSample(loads);
  for (const { mat, busType } of Object.values(busLines)) {
    mat.uniforms.busLoad.value = loads[busType] ?? 0;
  }
}

// ── Event listeners ────────────────────────────────────────────────────────────
function setupEventListeners() {
  window.addEventListener('resize', () => {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
    composer.setSize(window.innerWidth, window.innerHeight);
    labelRenderer.setSize(window.innerWidth, window.innerHeight);
  });

  // Node click
  const raycaster = new THREE.Raycaster();
  const mouse     = new THREE.Vector2();
  renderer.domElement.addEventListener('click', (e) => {
    mouse.x = (e.clientX / window.innerWidth)  * 2 - 1;
    mouse.y = -(e.clientY / window.innerHeight) * 2 + 1;
    raycaster.setFromCamera(mouse, camera);
    const hits = raycaster.intersectObjects(Object.values(nodeMeshes));
    if (hits.length) {
      const { node } = hits[0].object.userData;
      if (node) hud.showNodeMeta(node, {}, entropy.getLevel(node.id));
    } else {
      hud.hideNode();
    }
  });

  bind('btn-live', () => {
    if (state.liveMode) deactivateLiveMode();
    else                activateLiveMode();
  });

  bind('btn-ghost', () => {
    state.ghostMode = !state.ghostMode;
    particles.setGhostMode(state.ghostMode);
    styleToggle('btn-ghost', state.ghostMode);
    hud.notify(state.ghostMode ? '👻 Ghost trails ON' : '👻 Ghost trails OFF', 'info');
  });

  bind('btn-entropy', () => {
    state.entropyMode = !state.entropyMode;
    styleToggle('btn-entropy', state.entropyMode);
    for (const node of NODES) updateNodeEntropy(node.id, entropy.getLevel(node.id));
    hud.notify(state.entropyMode ? '🧠 Entropy heatmap ON' : '🧠 Entropy heatmap OFF', 'info');
  });

  bind('btn-influence', () => {
    state.influenceGraph = !state.influenceGraph;
    styleToggle('btn-influence', state.influenceGraph);
    if (!state.influenceGraph) {
      for (const e of influenceEdges) { scene.remove(e); e.geometry?.dispose(); e.material?.dispose(); }
      influenceEdges = [];
    } else rebuildInfluenceGraph();
    hud.notify(state.influenceGraph ? '🕸 Dependency graph ON' : '🕸 Dependency graph OFF', 'info');
  });

  bind('btn-audio', () => {
    if (!audio.ctx) { audio.init(); state.audioEnabled = true; }
    else { state.audioEnabled = !state.audioEnabled; audio.setEnabled(state.audioEnabled); }
    styleToggle('btn-audio', state.audioEnabled);
    hud.notify(state.audioEnabled ? '🔊 Audio ON' : '🔊 Audio OFF', 'info');
  });

  bind('btn-error-storm', () => {
    worker.postMessage({ cmd: 'errorStorm' });
    audio.onErrorStorm?.();
    hud.notify('⚡ Fault storm injected!', 'error');
    for (const node of NODES) {
      const pos = new THREE.Vector3(...node.pos);
      setTimeout(() => spawnShockwave(pos, BUS_COLORS[node.bus] ?? 0xFF1744), Math.random() * 700);
    }
  });

  bind('btn-pause', () => {
    state.paused = !state.paused;
    worker.postMessage({ cmd: state.paused ? 'pause' : 'resume' });
    document.getElementById('btn-pause').textContent = state.paused ? '▶ Resume' : '⏸ Pause';
    hud.notify(state.paused ? '⏸ Paused' : '▶ Running', 'info');
  });

  bind('btn-reset-cam', () => {
    camera.position.set(0, 10, 18);
    controls.target.set(0, 0, 0);
    hud.notify('📷 Camera reset', 'info');
  });

  // DBC file upload
  const dbcInput = document.getElementById('dbc-upload');
  dbcInput?.addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (ev) => {
      try {
        const json = JSON.parse(ev.target.result);
        setDBC(json);
        hud.notify(`📂 DBC loaded: ${file.name}`, 'success');
      } catch {
        hud.notify('❌ Invalid DBC JSON file', 'error');
      }
    };
    reader.readAsText(file);
    // Reset so the same file can be re-loaded
    dbcInput.value = '';
  });

  const speedSlider = document.getElementById('speed-slider');
  speedSlider?.addEventListener('input', () => {
    const v = parseFloat(speedSlider.value);
    state.simSpeed = v;
    worker.postMessage({ cmd: 'setSpeed', value: v });
    hud.updateSpeed(v);
  });
}

function bind(id, fn) { document.getElementById(id)?.addEventListener('click', fn); }
function styleToggle(id, active) { document.getElementById(id)?.classList.toggle('active', active); }

// ── Render loop ────────────────────────────────────────────────────────────────
function animate() {
  requestAnimationFrame(animate);
  const dt   = Math.min(clock.getDelta(), 0.1);
  const now  = performance.now();
  const time = clock.elapsedTime;

  // FPS
  fpsFrames++;
  if (now - fpsLast >= 1000) {
    hud.updateFPS(fpsFrames);
    fpsFrames = 0; fpsLast = now;
  }

  // Shader time uniforms
  for (const mat of Object.values(nodeMaterials)) mat.uniforms.time.value = time;
  for (const { mat } of Object.values(busLines))  mat.uniforms.time.value = time;
  if (_gridMat)   _gridMat.uniforms.time.value  = time;
  if (_finalPass) _finalPass.uniforms.time.value = time;

  // Pulse decay
  for (const [id, val] of Object.entries(pulseTimers)) {
    const nv = Math.max(0, val - dt * 4);
    pulseTimers[id] = nv;
    const mat = nodeMaterials[id];
    if (mat) mat.uniforms.pulseIntensity.value = nv;
  }

  // Kernel rotation
  const gw = nodeMeshes['kernel'];
  if (gw) gw.rotation.y += dt * 0.35;

  particles.update(dt, now);
  updateShockwaves(dt);
  hud.drawWave();
  controls.update();
  composer.render();
  labelRenderer.render(scene, camera);
}

// ── Boot ───────────────────────────────────────────────────────────────────────
init().catch(err => {
  console.error('[Aura-Sys]', err);
  const el = document.getElementById('boot-error');
  if (el) { el.textContent = 'Init error: ' + err.message; el.style.display = 'block'; }
});
