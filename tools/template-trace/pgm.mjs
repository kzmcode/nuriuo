import { readFileSync } from 'node:fs';
export function readPgm(p) {
  const b = readFileSync(p);
  let i = 0, f = [];
  while (f.length < 4) { while (b[i] === 0x20 || b[i] === 0x0a) i++; let s = ''; while (b[i] !== 0x20 && b[i] !== 0x0a) s += String.fromCharCode(b[i++]); f.push(s); }
  i++;
  return { w: +f[1], h: +f[2], d: b.subarray(i) };
}
