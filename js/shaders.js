/**
 * Custom GLSL shaders for Aura-Bus visual effects.
 */

/** ── NODE SPHERE SHADER ─────────────────────────────────────────────────────
 * Renders ECU nodes with a Fresnel rim glow, animated radial pulse ring,
 * and blend-able entropy heatmap color.
 */
export const NodeVertexShader = /* glsl */`
  varying vec3 vNormal;
  varying vec3 vViewDir;
  varying vec2 vUv;
  uniform float time;

  void main() {
    vNormal  = normalize(normalMatrix * normal);
    vUv      = uv;
    vec4 worldPos = modelMatrix * vec4(position, 1.0);
    vViewDir = normalize(cameraPosition - worldPos.xyz);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

export const NodeFragmentShader = /* glsl */`
  varying vec3 vNormal;
  varying vec3 vViewDir;
  varying vec2 vUv;

  uniform vec3  baseColor;
  uniform vec3  entropyColor;
  uniform float entropyBlend;
  uniform float pulseIntensity;   // 0..1, decays after packet hit
  uniform float time;
  uniform float gatewayPulse;     // 0..1 for gateway special effect

  void main() {
    // Fresnel rim
    float fresnel = pow(1.0 - max(dot(vNormal, vViewDir), 0.0), 2.5);

    // Entropy heatmap blend
    vec3 color = mix(baseColor, entropyColor, entropyBlend);

    // Core glow — keep it subtle so bloom doesn't blow out
    float core = 0.18 + 0.45 * fresnel;

    // Radial pulse ring: bright ring that sweeps from 0 to 1 and fades
    float dist = length(vUv - 0.5) * 2.0;
    float ring  = pulseIntensity * (1.0 - abs(dist - pulseIntensity)) * 1.8;
    ring = max(ring, 0.0);

    // Gateway special: rotating scan line
    float scan = gatewayPulse * (0.3 + 0.3 * sin(time * 4.0 + vUv.y * 12.0));

    vec3 finalColor = color * (core + ring + scan);
    float alpha = 0.85 + fresnel * 0.15;

    gl_FragColor = vec4(finalColor, alpha);
  }
`;

/** ── PACKET PARTICLE SHADER ──────────────────────────────────────────────── */
export const ParticleVertexShader = /* glsl */`
  attribute float alpha;
  varying float vAlpha;
  void main() {
    vAlpha = alpha;
    vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
    gl_PointSize = 4.0 * (300.0 / -mvPosition.z);
    gl_Position  = projectionMatrix * mvPosition;
  }
`;

export const ParticleFragmentShader = /* glsl */`
  uniform vec3  color;
  varying float vAlpha;
  void main() {
    float r = length(gl_PointCoord - vec2(0.5));
    if (r > 0.5) discard;
    float alpha = vAlpha * (1.0 - r * 2.0);
    gl_FragColor = vec4(color, alpha);
  }
`;

/** ── BUS LINE SHADER ─────────────────────────────────────────────────────── */
export const BusLineVertexShader = /* glsl */`
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

export const BusLineFragmentShader = /* glsl */`
  uniform vec3  lineColor;
  uniform float time;
  uniform float busLoad;  // 0..1
  varying vec2  vUv;

  void main() {
    // Animated flow dots along the line
    float flow  = fract(vUv.x * 8.0 - time * 0.8);
    float dot   = smoothstep(0.35, 0.5, flow) * smoothstep(0.65, 0.5, flow);
    float base  = 0.15 + busLoad * 0.3;
    float alpha = base + dot * 0.55;
    gl_FragColor = vec4(lineColor, alpha);
  }
`;

/** ── GRID FLOOR SHADER ───────────────────────────────────────────────────── */
export const GridFragmentShader = /* glsl */`
  varying vec2 vUv;
  uniform float time;

  void main() {
    vec2 grid = abs(fract(vUv * 20.0 - 0.5) - 0.5) / fwidth(vUv * 20.0);
    float line = min(grid.x, grid.y);
    float g = 1.0 - min(line, 1.0);
    gl_FragColor = vec4(0.1, 0.3, 0.5, g * 0.12);
  }
`;

export const GridVertexShader = /* glsl */`
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;
