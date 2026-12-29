// Socket event names, `domain:event` (AI rule R-52). Payload types are added with each phase.
export const SOCKET_EVENTS = {
  rideOffer: 'ride:offer',
  rideOfferWithdrawn: 'ride:offer_withdrawn',
  rideStatus: 'ride:status',
  driverLocation: 'driver:location',
  sosRaised: 'sos:raised',
  paymentUpdated: 'payment:updated',
  chatMessage: 'chat:message',
} as const;
export type SocketEventName = (typeof SOCKET_EVENTS)[keyof typeof SOCKET_EVENTS];
