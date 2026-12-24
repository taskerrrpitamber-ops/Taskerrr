import type { DocumentStatus, DriverAvailability, VerificationStatus } from './statuses.ts';

// Phase 2 driver onboarding contracts (IMPLEMENTATION_PLAN.md Phase 2, APP_PERMISSIONS.md §4).

export const DOCUMENT_TYPES = [
  'DRIVING_LICENCE',
  'PROFILE_PHOTO',
  'VEHICLE_RC',
  'VEHICLE_INSURANCE',
  'POLICE_VERIFICATION',
] as const;
export type DocumentType = (typeof DOCUMENT_TYPES)[number];

/** Q22 default: licence + profile photo per driver; RC + insurance per vehicle. Police verification is for helpers (Phase 10). */
export const REQUIRED_DRIVER_DOCUMENTS = [
  'DRIVING_LICENCE',
  'PROFILE_PHOTO',
] as const satisfies readonly DocumentType[];
export const REQUIRED_VEHICLE_DOCUMENTS = [
  'VEHICLE_RC',
  'VEHICLE_INSURANCE',
] as const satisfies readonly DocumentType[];
export const VEHICLE_DOCUMENT_TYPES: readonly DocumentType[] = REQUIRED_VEHICLE_DOCUMENTS;
/** Documents that must carry an expiry date when uploaded. */
export const DOCUMENTS_WITH_EXPIRY: readonly DocumentType[] = [
  'DRIVING_LICENCE',
  'VEHICLE_INSURANCE',
];

export const UPLOAD_CONTENT_TYPES = ['image/jpeg', 'image/png', 'application/pdf'] as const;
export type UploadContentType = (typeof UPLOAD_CONTENT_TYPES)[number];
export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;

export const REVIEW_DECISIONS = ['APPROVE', 'REJECT'] as const;
export type ReviewDecision = (typeof REVIEW_DECISIONS)[number];

export interface VehicleType {
  id: string;
  code: string;
  name: string;
  capacity: number;
  isActive: boolean;
}

export interface DriverVehicle {
  id: string;
  vehicleType: VehicleType;
  registrationNumber: string;
  brand: string;
  model: string;
  color: string;
  manufacturingYear: number;
  verificationStatus: VerificationStatus;
  rejectionReason: string | null;
  isActive: boolean;
}

export interface DriverDocument {
  id: string;
  documentType: DocumentType;
  vehicleId: string | null;
  verificationStatus: DocumentStatus;
  rejectionReason: string | null;
  expiryDate: string | null;
  uploadedAt: string;
}

/** Why a driver can't go online yet. Phase 4 adds location and active-ride checks. */
export type OnlineBlocker =
  | { code: 'ACCOUNT_BLOCKED' }
  | { code: 'DRIVER_NOT_APPROVED'; status: VerificationStatus }
  | { code: 'NO_APPROVED_VEHICLE' }
  | { code: 'DOCUMENT_MISSING'; documentType: DocumentType; vehicleId?: string }
  | {
      code: 'DOCUMENT_NOT_APPROVED';
      documentType: DocumentType;
      vehicleId?: string;
      status: DocumentStatus;
    };

export interface DriverProfile {
  id: string;
  userId: string;
  fullName: string | null;
  licenceNumber: string;
  verificationStatus: VerificationStatus;
  rejectionReason: string | null;
  availabilityStatus: DriverAvailability;
  vehicles: DriverVehicle[];
  /** The latest uploaded document of each type (per vehicle for vehicle documents). */
  documents: DriverDocument[];
  onlineBlockers: OnlineBlocker[];
  createdAt: string;
}

export interface UploadUrlResponse {
  documentId: string;
  uploadUrl: string;
  method: 'PUT';
  headers: Record<string, string>;
  expiresInSeconds: number;
}

export interface ViewUrlResponse {
  url: string;
  expiresInSeconds: number;
}

export interface VerificationQueueItem {
  driverId: string;
  fullName: string | null;
  phoneLast4: string | null;
  verificationStatus: VerificationStatus;
  pendingDocuments: number;
  pendingVehicles: number;
  createdAt: string;
}
