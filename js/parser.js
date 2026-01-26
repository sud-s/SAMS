/**
 * parser.js — DBC-lite signal decoder.
 * Converts raw CAN payload bytes into named, scaled signal values.
 */

let dbcMap = null;

export async function loadDBC(url = './data/default_dbc.json') {
  const res = await fetch(url);
  dbcMap = await res.json();
}

/** Programmatically replace the DBC map (e.g. from a user-uploaded file) */
export function setDBC(json) {
  dbcMap = json;
}

/**
 * Decode a frame's data bytes into named signals.
 * Returns an array of { name, value, unit, pct } objects.
 */
export function decodeFrame(frame) {
  if (!dbcMap) return [];
  const msgDef = dbcMap[frame.canId];
  if (!msgDef || !msgDef.signals) return [];

  return msgDef.signals.map(sig => {
    // Read bytes at startByte (little-endian, length in bytes)
    let raw = 0;
    const data = frame.data || [];
    for (let i = 0; i < sig.length; i++) {
      const b = data[sig.startByte + i] ?? 0;
      raw |= (b << (8 * i));
    }
    const value = raw * sig.factor + sig.offset;
    const pct   = sig.max !== sig.min
      ? Math.max(0, Math.min(1, (value - sig.min) / (sig.max - sig.min)))
      : 0;
    return {
      name:  sig.name,
      value: +value.toFixed(2),
      unit:  sig.unit,
      min:   sig.min,
      max:   sig.max,
      pct,
    };
  });
}

/** Get the DBC message name for a given CAN ID */
export function getMessageName(canId) {
  return dbcMap?.[canId]?.name ?? canId;
}

/** Get the node ID from DBC for a given CAN ID */
export function getNodeFromCanId(canId) {
  return dbcMap?.[canId]?.node ?? null;
}
