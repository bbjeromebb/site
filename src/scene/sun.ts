/** Zonnestand volgens de benadering van de NOAA; nauwkeurig tot ongeveer 0,1 graad. */
export function sunPosition(date: Date, lon: number, lat: number): { azimuth: number; altitude: number } {
  const rad = Math.PI / 180;
  const d = date.getTime() / 86400000 - 10957.5;
  const M = (357.5291 + 0.98560028 * d) * rad;
  const L = M + (1.9148 * Math.sin(M) + 0.02 * Math.sin(2 * M) + 0.0003 * Math.sin(3 * M)) * rad + 102.9372 * rad + Math.PI;
  const e = 23.4397 * rad;
  const dec = Math.asin(Math.sin(e) * Math.sin(L));
  const ra = Math.atan2(Math.sin(L) * Math.cos(e), Math.cos(L));
  const H = (280.16 + 360.9856235 * d) * rad + lon * rad - ra;
  const phi = lat * rad;
  const altitude = Math.asin(Math.sin(phi) * Math.sin(dec) + Math.cos(phi) * Math.cos(dec) * Math.cos(H));
  // Azimut vanaf het noorden, met de klok mee.
  const azimuth = Math.atan2(Math.sin(H), Math.cos(H) * Math.sin(phi) - Math.tan(dec) * Math.cos(phi)) + Math.PI;
  return { azimuth, altitude };
}
