import * as Location from 'expo-location';

export class LocationUnavailableError extends Error {}

/** Current position, longitude first (AI rule R-23). Asks for "while using the app" permission. */
export async function currentLngLat(): Promise<{ lng: number; lat: number }> {
  const permission = await Location.requestForegroundPermissionsAsync();
  if (!permission.granted)
    throw new LocationUnavailableError('Allow location access in Settings to continue.');
  const position = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced });
  return { lng: position.coords.longitude, lat: position.coords.latitude };
}
