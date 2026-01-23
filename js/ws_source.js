/**
 * ws_source.js — Aura-Sys Live WebSocket data source.
 *
 * Reconnecting WebSocket client that connects to sys_bridge.py
 * and emits the same { type, frame } events the simulator does,
 * plus a `hello` event with machine info when first connected.
 *
 * Usage:
 *   import { WSSource } from './ws_source.js';
 *   const src = new WSSource();
 *   src.onframe  = (frame)  => { ... };
 *   src.onerror  = (frame)  => { ... };
 *   src.onstatus = (info)   => { ... };  // { connected, msg }
 *   src.onhello  = (info)   => { ... };  // { hostname, kernel, num_cores, ... }
 *   src.connect();
 *   src.disconnect();
 */

export class WSSource {
  constructor(url = 'ws://127.0.0.1:8765') {
    this.url          = url;
    this.ws           = null;
    this.connected    = false;
    this._dead        = false;
    this._reconnDelay = 1000;
    this._reconnTimer = null;
    this._pingTimer   = null;

    // Callbacks
    this.onframe  = null;
    this.onerror  = null;
    this.onstatus = null;
    this.onhello  = null;
  }

  connect() {
    this._dead = false;
    this._reconnDelay = 1000;
    this._tryConnect();
  }

  disconnect() {
    this._dead = true;
    clearTimeout(this._reconnTimer);
    clearInterval(this._pingTimer);
    if (this.ws) {
      try { this.ws.close(1000, 'client disconnect'); } catch (_) {}
      this.ws = null;
    }
    this.connected = false;
  }

  send(obj) {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(obj));
    }
  }

  // ── Private ────────────────────────────────────────────────────────────────

  _tryConnect() {
    if (this._dead) return;
    console.info(`[WSSource] Connecting → ${this.url}`);

    this.ws = new WebSocket(this.url);

    this.ws.onopen = () => {
      this.connected    = true;
      this._reconnDelay = 1000; // reset back-off
      console.info('[WSSource] ✓ Connected');
      this._startPing();
    };

    this.ws.onclose = (ev) => {
      this.connected = false;
      clearInterval(this._pingTimer);
      console.warn(`[WSSource] Closed (code=${ev.code}) — retrying in ${this._reconnDelay}ms`);
      this.onstatus?.({ connected: false, msg: `Bridge offline — reconnecting in ${this._reconnDelay / 1000}s…` });

      if (!this._dead) {
        this._reconnTimer = setTimeout(() => {
          this._reconnDelay = Math.min(this._reconnDelay * 2, 8000);
          this._tryConnect();
        }, this._reconnDelay);
      }
    };

    this.ws.onerror = () => {
      // onerror always precedes onclose; let onclose handle reconnect
    };

    this.ws.onmessage = ({ data }) => {
      let msg;
      try { msg = JSON.parse(data); } catch { return; }

      switch (msg.type) {
        case 'hello':
          // Bridge sends machine info on connect
          this.onstatus?.({ connected: true, msg: `Live: ${msg.hostname}` });
          this.onhello?.(msg);
          break;

        case 'frame':
          this.onframe?.(msg.frame, msg);
          break;

        case 'error':
          this.onerror?.(msg.frame);
          break;

        case 'status':
          this.onstatus?.(msg);
          break;

        case 'pong':
          // keepalive ack
          break;
      }
    };
  }

  _startPing() {
    clearInterval(this._pingTimer);
    this._pingTimer = setInterval(() => this.send({ cmd: 'ping' }), 8000);
  }
}
