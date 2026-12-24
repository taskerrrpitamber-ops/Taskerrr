import {
  REQUIRED_DRIVER_DOCUMENTS,
  REQUIRED_VEHICLE_DOCUMENTS,
  type DocumentType,
  type DriverDocument,
  type DriverVehicle,
  type OnlineBlocker,
  type VerificationStatus,
} from '@taskerrr/shared-types';

export interface ReadinessInput {
  isBlocked: boolean;
  verificationStatus: VerificationStatus;
  vehicles: DriverVehicle[];
  documents: DriverDocument[];
}

const findDoc = (docs: DriverDocument[], type: DocumentType, vehicleId: string | null) =>
  docs.find((d) => d.documentType === type && d.vehicleId === vehicleId);

function documentBlockers(
  docs: DriverDocument[],
  types: readonly DocumentType[],
  vehicleId: string | null,
) {
  const blockers: OnlineBlocker[] = [];
  for (const documentType of types) {
    const doc = findDoc(docs, documentType, vehicleId);
    const scope = vehicleId ? { vehicleId } : {};
    if (!doc) blockers.push({ code: 'DOCUMENT_MISSING', documentType, ...scope });
    else if (doc.verificationStatus !== 'APPROVED') {
      blockers.push({
        code: 'DOCUMENT_NOT_APPROVED',
        documentType,
        status: doc.verificationStatus,
        ...scope,
      });
    }
  }
  return blockers;
}

/** A vehicle the driver could go online with: approved, active, of an active type, papers approved. */
export function isUsableVehicle(vehicle: DriverVehicle, docs: DriverDocument[]): boolean {
  return (
    vehicle.verificationStatus === 'APPROVED' &&
    vehicle.isActive &&
    vehicle.vehicleType.isActive &&
    documentBlockers(docs, REQUIRED_VEHICLE_DOCUMENTS, vehicle.id).length === 0
  );
}

/**
 * Static part of APP_PERMISSIONS.md §4 "may go online". Phase 4 adds the live checks
 * (inside a service area, not on an active ride as a customer).
 */
export function onlineBlockers(input: ReadinessInput): OnlineBlocker[] {
  const blockers: OnlineBlocker[] = [];
  if (input.isBlocked) blockers.push({ code: 'ACCOUNT_BLOCKED' });
  if (input.verificationStatus !== 'APPROVED') {
    blockers.push({ code: 'DRIVER_NOT_APPROVED', status: input.verificationStatus });
  }
  blockers.push(...documentBlockers(input.documents, REQUIRED_DRIVER_DOCUMENTS, null));

  if (!input.vehicles.some((v) => isUsableVehicle(v, input.documents))) {
    blockers.push({ code: 'NO_APPROVED_VEHICLE' });
    // Show what each candidate vehicle still needs, so the app can render a checklist.
    for (const vehicle of input.vehicles.filter(
      (v) => v.isActive && v.verificationStatus !== 'REJECTED',
    )) {
      blockers.push(...documentBlockers(input.documents, REQUIRED_VEHICLE_DOCUMENTS, vehicle.id));
    }
  }
  return blockers;
}

export function missingForApproval(
  docs: DriverDocument[],
  types: readonly DocumentType[],
  vehicleId: string | null,
) {
  return types.filter((t) => findDoc(docs, t, vehicleId)?.verificationStatus !== 'APPROVED');
}
