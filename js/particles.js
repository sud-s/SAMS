/**
 * particles.js — Packet Trail / Ghost Mode particle system.
 *
 * Each CAN frame dispatches a glowing "packet" that travels along
 * the bus line from source node to gateway (or destination). Multiple
 * packets in flight simultaneously create the neon-comet effect.
 *
 * High-freq nodes (engine at 100Hz) produce tight trails that look
 * like continuous lightning bolts. Low-freq nodes produce isolated
 * bright flashes.
 */

import * as THREE from 'three';

const TRAIL_LIFETIME = 2000; // ms ghost trail duration
const MAX_PARTICLES  = 4000;

export class ParticleSystem {
  constructor(scene) {
    this.scene     = scene;
    this.packets   = []; // active traveling packets
    this._impacts  = []; // impact flash particles
    this.nodeMap   = null;
    this._ghostMode = true;

    // Geometry pool
    this._geometry = new THREE.BufferGeometry();
    const positions = new Float32Array(MAX_PARTICLES * 3);
    const alphas    = new Float32Array(MAX_PARTICLES);
    const colors    = new Float32Array(MAX_PARTICLES * 3);
    this._geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    this._geometry.setAttribute('alpha',    new THREE.BufferAttribute(alphas, 1));
    this._geometry.setAttribute('color',    new THREE.BufferAttribute(colors, 3));

    this._material = new THREE.ShaderMaterial({
      uniforms: {},
      vertexShader: `
        attribute float alpha;
        attribute vec3 color;
        varying float vAlpha;
        varying vec3 vColor;
        void main() {
          vAlpha = alpha;
          vColor = color;
          vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
          gl_PointSize = max(2.0, 6.0 * (200.0 / -mvPosition.z));
          gl_Position  = projectionMatrix * mvPosition;
        }
      `,
      fragmentShader: `
        varying float vAlpha;
        varying vec3 vColor;
        void main() {
          float r = length(gl_PointCoord - vec2(0.5));
          if (r > 0.5) discard;
          float soft = 1.0 - smoothstep(0.2, 0.5, r);
          gl_FragColor = vec4(vColor * (1.0 + soft * 0.5), vAlpha * soft);
        }
      `,
      transparent: true,
      depthWrite:  false,
      blending:    THREE.AdditiveBlending,
    });

    this._points = new THREE.Points(this._geometry, this._material);
    scene.add(this._points);

    // Trail history: nodeId → [{pos, time, color}]
    this._trails = {};
  }

  setNodeMap(nodeMap) { this.nodeMap = nodeMap; }
  setGhostMode(v)     { this._ghostMode = v; }

  /**
   * Spawn a packet traveling from srcNode to dstNode.
   * Returns immediately; the packet animates in update().
   */
  spawnPacket(frame, srcPos, dstPos, busColor) {
    const color = new THREE.Color(busColor);
    
    // For error frames, use red
    const isError = frame.type === 'error';
    if (isError) color.setHex(0xFF1744);

    this.packets.push({
      src:       new THREE.Vector3(...srcPos),
      dst:       new THREE.Vector3(...dstPos),
      t:         0,       // 0 → 1 travel progress
      speed:     isError ? 2.8 : (1.2 + Math.random() * 0.8),
      color,
      born:      performance.now(),
      nodeId:    frame.nodeId,
      isError,
      trail:     [], // positions left behind
    });
  }

  update(dt, now) {
    // Advance all packets
    for (let i = this.packets.length - 1; i >= 0; i--) {
      const p = this.packets[i];
      p.t += dt * p.speed;

      // Save trail position
      if (this._ghostMode) {
        const pos = new THREE.Vector3().lerpVectors(p.src, p.dst, Math.min(p.t, 1));
        p.trail.push({ pos: pos.clone(), time: now });
      }

      if (p.t >= 1.0) {
        // Packet arrived — explode flash at destination
        this._spawnImpact(p.dst, p.color, p.isError);
        this.packets.splice(i, 1);
      }
    }

    // Rebuild point buffer from active packets + ghost trails
    let idx = 0;
    const posArr   = this._geometry.attributes.position.array;
    const alphaArr = this._geometry.attributes.alpha.array;
    const colArr   = this._geometry.attributes.color.array;

    const writePoint = (x, y, z, a, r, g, b) => {
      if (idx >= MAX_PARTICLES) return;
      posArr[idx*3]   = x; posArr[idx*3+1] = y; posArr[idx*3+2] = z;
      alphaArr[idx]   = a;
      colArr[idx*3]   = r; colArr[idx*3+1] = g; colArr[idx*3+2] = b;
      idx++;
    };

    // Current packet heads
    for (const p of this.packets) {
      const pos = new THREE.Vector3().lerpVectors(p.src, p.dst, Math.min(p.t, 1));
      writePoint(pos.x, pos.y, pos.z, 1.0, p.color.r, p.color.g, p.color.b);

      // Ghost trail
      if (this._ghostMode) {
        for (const tp of p.trail) {
          const age   = (now - tp.time) / TRAIL_LIFETIME;
          if (age >= 1) continue;
          const alpha = (1 - age) * 0.7;
          writePoint(tp.pos.x, tp.pos.y, tp.pos.z, alpha, p.color.r, p.color.g, p.color.b);
        }
        // Trim old trail points
        const cutoff = now - TRAIL_LIFETIME;
        p.trail = p.trail.filter(tp => tp.time > cutoff);
      }
    }

    // Impact flashes
    for (let i = this._impacts.length - 1; i >= 0; i--) {
      const imp = this._impacts[i];
      const age = (now - imp.born) / imp.lifetime;
      if (age >= 1) { this._impacts.splice(i, 1); continue; }
      const alpha = (1 - age);
      const scale = 1 + age * 2;
      for (let j = 0; j < imp.count; j++) {
        const off = imp.offsets[j];
        writePoint(
          imp.pos.x + off.x * scale,
          imp.pos.y + off.y * scale,
          imp.pos.z + off.z * scale,
          alpha * 0.8, imp.color.r, imp.color.g, imp.color.b
        );
      }
    }

    // Zero out remaining slots
    for (let i = idx; i < MAX_PARTICLES; i++) {
      alphaArr[i] = 0;
    }

    this._geometry.attributes.position.needsUpdate = true;
    this._geometry.attributes.alpha.needsUpdate    = true;
    this._geometry.attributes.color.needsUpdate    = true;
    this._geometry.setDrawRange(0, idx);
  }

  // ── Impact flash ────────────────────────────────────────────────────────────
  _spawnImpact(pos, color, isError) {
    const count   = isError ? 24 : 10;
    const offsets = [];
    const radius  = isError ? 0.4 : 0.25;
    for (let i = 0; i < count; i++) {
      const theta = Math.random() * Math.PI * 2;
      const phi   = Math.acos(2 * Math.random() - 1);
      offsets.push(new THREE.Vector3(
        radius * Math.sin(phi) * Math.cos(theta),
        radius * Math.sin(phi) * Math.sin(theta),
        radius * Math.cos(phi),
      ));
    }
    this._impacts.push({
      pos:      pos.clone(),
      color:    color.clone(),
      offsets,
      count,
      born:     performance.now(),
      lifetime: isError ? 800 : 350,
    });
  }

  dispose() {
    this.scene.remove(this._points);
    this._geometry.dispose();
    this._material.dispose();
  }
}
