/** Rebuild the GPU-ready Yale BSC5 catalog from the archived official CDS/VizieR TSV. */
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const crypto = require('node:crypto');
const root = path.resolve(__dirname, '..');
// Color samples from three-geospatial's data generator (MIT, Shota Matsuda),
// keyed by their actual B−V values: its table omits 0.85 and 1.50.
const colors = ['-.40:9bb2ff','-.35:9eb5ff','-.30:a3b9ff','-.25:aabfff','-.20:b2c5ff','-.15:bbccff',
  '-.10:c4d2ff','-.05:ccd8ff','0:d3ddff','.05:dae2ff','.10:dfe5ff','.15:e4e9ff','.20:e9ecff',
  '.25:eeefff','.30:f3f2ff','.35:f8f6ff','.40:fef9ff','.45:fff9fb','.50:fff7f5','.55:fff5ef',
  '.60:fff3ea','.65:fff1e5','.70:ffefe0','.75:ffeddb','.80:ffebd6','.90:ffe8ce','.95:ffe6ca',
  '1:ffe5c6','1.05:ffe3c3','1.10:ffe2bf','1.15:ffe0bb','1.20:ffdfb8','1.25:ffddb4','1.30:ffdbb0',
  '1.35:ffdaad','1.40:ffd8a9','1.45:ffd6a5','1.55:ffd29c','1.60:ffd096','1.65:ffcc8f','1.70:ffc885',
  '1.75:ffc178','1.80:ffb765','1.85:ffa94b','1.90:ff9523','1.95:ff7b00','2:ff5200']
  .map(value => { const [bv, hex] = value.split(':'); return [Number(bv), ...[0,2,4].map(i => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255; return c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4;
  })]; });
/** Interpolate linear RGB at the measured B−V; missing colors use the reference 0.6 fallback. @param {number} bv Color index. @returns {number[]} Linear RGB. @example colorAt(0.6); */
function colorAt(bv) {
  bv = Math.max(-.4, Math.min(2, bv));
  let hi = 1; while (hi < colors.length - 1 && colors[hi][0] < bv) hi++;
  const a = colors[hi - 1], b = colors[hi], t = (bv - a[0]) / (b[0] - a[0]);
  return [1,2,3].map(i => a[i] + (b[i] - a[i]) * t);
}
/** SHA256 provenance for reproducible source and generated data. @param {Buffer} bytes Input. @returns {string} Hex digest. @example digest(bytes); */
function digest(bytes) { return crypto.createHash('sha256').update(bytes).digest('hex'); }
const source = fs.readFileSync(path.join(root, 'scripts/data/bsc5-catalog.gz'));
const records = []; let omitted = 0, fallbackColors = 0;
for (const line of zlib.gunzipSync(source).toString('ascii').split(/\r?\n/)) {
  if (!line.trim()) continue;
  const [hr, raText, decText, magnitudeText, bvText] = line.split('\t').map(s => s.trim());
  if (!/^\d+$/.test(hr)) continue;
  // VizieR returns J2000 sexagesimal RA and signed declination separately.
  // The sign applies to the entire D/M/S sum, including negative zero degrees.
  if (!raText || !decText || !magnitudeText) { omitted++; continue; }
  const [h,m,s] = raText.split(/\s+/).map(Number), [d,dm,ds] = decText.slice(1).split(/\s+/).map(Number);
  const ra = (h * 15 + m / 4 + s / 240) * Math.PI / 180;
  const dec = (decText[0] === '-' ? -1 : 1) * (d + dm / 60 + ds / 3600) * Math.PI / 180;
  const magnitude = Number(magnitudeText);
  if (![ra,dec,magnitude].every(Number.isFinite) || Math.abs(dec) > Math.PI / 2 || magnitude < -2 || magnitude > 8)
    throw new Error(`Invalid CDS record ${line.slice(0,4)}`);
  if (!bvText) fallbackColors++;
  records.push({ hr: Number(hr), ra, dec, magnitude, rgb: colorAt(bvText ? Number(bvText) : .6) });
}
records.sort((a,b) => a.magnitude - b.magnitude || a.hr - b.hr);
if (records.length !== 9096 || omitted !== 14) throw new Error(`Unexpected catalog size: ${records.length}, omitted ${omitted}`);
// 16-byte versioned header followed by 16-byte instanced vertices: f32 xyz, unorm8 magnitude/R/G/B.
const bytes = Buffer.alloc(16 + records.length * 16); bytes.write('GFSC'); bytes.writeUInt32LE(1,4);
bytes.writeUInt32LE(records.length,8); bytes.writeUInt32LE(16,12);
for (let i = 0; i < records.length; i++) {
  const r = records[i], offset = 16 + i * 16;
  const direction = [Math.cos(r.dec) * Math.cos(r.ra), Math.cos(r.dec) * Math.sin(r.ra), Math.sin(r.dec)];
  direction.forEach((v,j) => bytes.writeFloatLE(v, offset + j * 4));
  bytes[offset+12] = Math.round((r.magnitude + 2) / 10 * 255);
  r.rgb.forEach((v,j) => { if (!Number.isFinite(v)) throw new Error('Invalid catalog color'); bytes[offset+13+j] = Math.round(v * 255); });
}
const output = path.join(root, 'public/3d-effects/stars.bin'); fs.writeFileSync(output, bytes);
console.log(JSON.stringify({ bytes: bytes.length, records: records.length, omitted, fallbackColors, sha256: digest(bytes),
  sourceSha256: digest(source), brightest: records.slice(0,5).map(r => ({hr:r.hr,ra:r.ra*180/Math.PI,dec:r.dec*180/Math.PI,magnitude:r.magnitude})) }, null, 2));
