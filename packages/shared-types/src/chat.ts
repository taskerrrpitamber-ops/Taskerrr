/** Phase 7 in-app chat (APP_PERMISSIONS.md §12.6, Q51): text and photos between a booking's customer and driver. */
export const CHAT_PHOTO_CONTENT_TYPES = ['image/jpeg', 'image/png'] as const;
export type ChatPhotoContentType = (typeof CHAT_PHOTO_CONTENT_TYPES)[number];
export const MAX_CHAT_PHOTO_BYTES = 5 * 1024 * 1024;

export interface ChatMessage {
  id: string;
  from: 'CUSTOMER' | 'DRIVER';
  /** True when the caller sent it. */
  mine: boolean;
  /** Null for a photo-only message, or when an admin removed the message. */
  body: string | null;
  /** Short-lived signed link (5 minutes or less, AI rule R-44); fetch the chat again for a fresh one. */
  photoUrl: string | null;
  removed: boolean;
  createdAt: string;
}

export interface ChatThread {
  rideId: string;
  messages: ChatMessage[];
  /** Sending is open while the booking is active. */
  canSend: boolean;
  /** After the booking ends the chat stays readable until this time, then closes. */
  readableUntil: string | null;
}

export interface ChatPhotoUpload {
  photoKey: string;
  uploadUrl: string;
  method: 'PUT';
  headers: Record<string, string>;
  expiresInSeconds: number;
}

/** Admin dispute view: every conversation of a ride, removed messages included. */
export interface AdminChatMessage {
  id: string;
  rideId: string;
  driverId: string;
  senderId: string;
  from: 'CUSTOMER' | 'DRIVER';
  body: string | null;
  photoUrl: string | null;
  removed: boolean;
  removedReason: string | null;
  createdAt: string;
}
