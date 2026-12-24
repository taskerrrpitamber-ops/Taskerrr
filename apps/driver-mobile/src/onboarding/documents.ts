import type { ApiClient } from '@taskerrr/api-client';
import {
  DOCUMENTS_WITH_EXPIRY,
  MAX_UPLOAD_BYTES,
  type DocumentStatus,
  type DocumentType,
  type DriverProfile,
  type UploadContentType,
} from '@taskerrr/shared-types';
import type { ImagePickerAsset } from 'expo-image-picker';

export const DOCUMENT_LABELS: Record<DocumentType, string> = {
  DRIVING_LICENCE: 'Driving licence',
  PROFILE_PHOTO: 'Profile photo',
  VEHICLE_RC: 'Vehicle RC',
  VEHICLE_INSURANCE: 'Insurance',
  POLICE_VERIFICATION: 'Police verification',
};

export const STATUS_LABELS: Record<DocumentStatus | 'MISSING', string> = {
  MISSING: 'Not uploaded',
  PENDING: 'Under review',
  APPROVED: 'Approved',
  REJECTED: 'Rejected',
  EXPIRED: 'Expired',
};

export const needsExpiry = (type: DocumentType) => DOCUMENTS_WITH_EXPIRY.includes(type);

/** Loop rules B8: app requests time out after 15 s. */
const UPLOAD_TIMEOUT_MS = 15_000;

/**
 * Signed-link upload (AI rule R-10): ask the API for a slot, PUT the file straight to storage, then confirm.
 * Not retried automatically: the driver taps "Upload" again, which asks for a fresh slot.
 */
export async function uploadDocument(
  authed: <T>(call: (api: ApiClient) => Promise<T>) => Promise<T>,
  input: {
    documentType: DocumentType;
    vehicleId?: string;
    asset: ImagePickerAsset;
    expiryDate?: string;
  },
): Promise<DriverProfile> {
  const contentType: UploadContentType | null =
    input.asset.mimeType === 'image/png'
      ? 'image/png'
      : input.asset.mimeType && input.asset.mimeType !== 'image/jpeg'
        ? null
        : 'image/jpeg';
  if (!contentType) throw new Error('Please choose a JPEG or PNG photo.');

  const file = await (await fetch(input.asset.uri)).blob();
  if (file.size > MAX_UPLOAD_BYTES) throw new Error('This photo is larger than 10 MB.');

  const slot = await authed((api) =>
    api.documentUploadUrl({
      documentType: input.documentType,
      ...(input.vehicleId ? { vehicleId: input.vehicleId } : {}),
      contentType,
      sizeBytes: file.size,
    }),
  );

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), UPLOAD_TIMEOUT_MS);
  try {
    const put = await fetch(slot.uploadUrl, {
      method: slot.method,
      headers: slot.headers,
      body: file,
      signal: controller.signal,
    });
    if (!put.ok) throw new Error('The upload did not go through. Please try again.');
  } finally {
    clearTimeout(timer);
  }
  return authed((api) => api.completeDocument(slot.documentId, input.expiryDate));
}
