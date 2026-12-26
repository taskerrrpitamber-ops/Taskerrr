// Redis keys for live dispatch (plan §5.4). Everything here is safe to lose and rebuild (AI rule R-14).
export const geoKey = (areaId: string, vehicleTypeCode: string) =>
  `drivers:geo:${areaId}:${vehicleTypeCode}`;
export const lastSeenKey = (areaId: string) => `drivers:lastseen:${areaId}`;
/** Per-user marker set when going online: which driver, zone and vehicle type. */
export const presenceKey = (userId: string) => `presence:user:${userId}`;
export const statusKey = (driverId: string) => `driver:${driverId}:status`;
export const locationKey = (driverId: string) => `driver:${driverId}:location`;
export const offerKey = (driverId: string) => `driver:${driverId}:offer`;
/** The ride a busy driver is on, so location updates can be streamed to that ride's customer. */
export const activeRideKey = (driverId: string) => `driver:${driverId}:ride`;

export interface PresenceMarker {
  driverId: string;
  areaId: string;
  vehicleTypeCode: string;
}
/** GPS points of a trip in progress ("lng,lat,ts"), summed into the actual distance at completion. */
export const ridePathKey = (rideId: string) => `ride:${rideId}:path`;
