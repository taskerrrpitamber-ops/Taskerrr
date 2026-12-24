/** Paise → "₹110". Fares are always whole rupees (plan §5.5). */
export const rupees = (paise: number) => `₹${Math.round(paise / 100)}`;

export const km = (meters: number) => `${(meters / 1000).toFixed(1)} km`;

/** Rough straight-line distance in metres, only for "driver is about X away" text. */
export function metersBetween(
  a: { lng: number; lat: number },
  b: { lng: number; lat: number },
): number {
  const rad = (d: number) => (d * Math.PI) / 180;
  const h =
    Math.sin(rad(b.lat - a.lat) / 2) ** 2 +
    Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lng - a.lng) / 2) ** 2;
  return 2 * 6_371_000 * Math.asin(Math.sqrt(h));
}

/** One key per booking attempt: a retried or double-tapped "Book" never creates two rides (loop rules B5). */
export function newIdempotencyKey(): string {
  let key = 'book-';
  for (let i = 0; i < 32; i++) key += Math.floor(Math.random() * 16).toString(16);
  return key;
}
