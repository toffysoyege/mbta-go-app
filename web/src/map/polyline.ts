// Decodes Google encoded polylines (precision 5), the format OTP uses for leg
// geometry: https://developers.google.com/maps/documentation/utilities/polylinealgorithm

/** Returns [lon, lat] pairs, the order GeoJSON and MapLibre use. */
export function decodePolyline(encoded: string): [number, number][] {
  const out: [number, number][] = [];
  let i = 0;
  let lat = 0;
  let lon = 0;
  const next = (): number => {
    let result = 0;
    let shift = 0;
    let byte: number;
    do {
      if (i >= encoded.length) throw new Error('truncated polyline');
      byte = encoded.charCodeAt(i++) - 63;
      result |= (byte & 0x1f) << shift;
      shift += 5;
    } while (byte >= 0x20);
    return result & 1 ? ~(result >> 1) : result >> 1;
  };
  while (i < encoded.length) {
    lat += next();
    lon += next();
    out.push([lon / 1e5, lat / 1e5]);
  }
  return out;
}
