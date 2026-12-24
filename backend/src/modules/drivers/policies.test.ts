import { describe, expect, it } from 'vitest';
import type { DriverDocument, DriverVehicle } from '@taskerrr/shared-types';
import { onlineBlockers } from './policies.ts';

const vehicle = (over: Partial<DriverVehicle> = {}): DriverVehicle => ({
  id: 'v1',
  vehicleType: { id: 't1', code: 'BIKE', name: 'Bike', capacity: 1, isActive: true },
  registrationNumber: 'MH01AB1234',
  brand: 'Brand',
  model: 'Model',
  color: 'Black',
  manufacturingYear: 2022,
  verificationStatus: 'APPROVED',
  rejectionReason: null,
  isActive: true,
  ...over,
});
const doc = (
  documentType: DriverDocument['documentType'],
  vehicleId: string | null,
  status: DriverDocument['verificationStatus'] = 'APPROVED',
): DriverDocument => ({
  id: `${documentType}-${vehicleId}`,
  documentType,
  vehicleId,
  verificationStatus: status,
  rejectionReason: null,
  expiryDate: null,
  uploadedAt: new Date().toISOString(),
});
const allDocs = [
  doc('DRIVING_LICENCE', null),
  doc('PROFILE_PHOTO', null),
  doc('VEHICLE_RC', 'v1'),
  doc('VEHICLE_INSURANCE', 'v1'),
];

describe('online readiness (APP_PERMISSIONS.md §4)', () => {
  it('has no blockers for an approved driver with an approved vehicle and papers', () => {
    expect(
      onlineBlockers({
        isBlocked: false,
        verificationStatus: 'APPROVED',
        vehicles: [vehicle()],
        documents: allDocs,
      }),
    ).toEqual([]);
  });

  it('lists everything a brand-new driver still needs', () => {
    const blockers = onlineBlockers({
      isBlocked: false,
      verificationStatus: 'PENDING',
      vehicles: [],
      documents: [],
    });
    expect(blockers.map((b) => b.code)).toEqual([
      'DRIVER_NOT_APPROVED',
      'DOCUMENT_MISSING',
      'DOCUMENT_MISSING',
      'NO_APPROVED_VEHICLE',
    ]);
  });

  it('blocks when the only vehicle type is switched off, or insurance has expired', () => {
    const offType = vehicle({
      vehicleType: { id: 't', code: 'SUV', name: 'SUV', capacity: 6, isActive: false },
    });
    expect(
      onlineBlockers({
        isBlocked: false,
        verificationStatus: 'APPROVED',
        vehicles: [offType],
        documents: allDocs,
      }).map((b) => b.code),
    ).toContain('NO_APPROVED_VEHICLE');

    const expired = allDocs.map((d) =>
      d.documentType === 'VEHICLE_INSURANCE' ? { ...d, verificationStatus: 'EXPIRED' as const } : d,
    );
    const blockers = onlineBlockers({
      isBlocked: false,
      verificationStatus: 'APPROVED',
      vehicles: [vehicle()],
      documents: expired,
    });
    expect(blockers).toContainEqual({ code: 'NO_APPROVED_VEHICLE' });
    expect(blockers).toContainEqual({
      code: 'DOCUMENT_NOT_APPROVED',
      documentType: 'VEHICLE_INSURANCE',
      vehicleId: 'v1',
      status: 'EXPIRED',
    });
  });

  it('blocks a blocked account even when everything else is fine', () => {
    expect(
      onlineBlockers({
        isBlocked: true,
        verificationStatus: 'APPROVED',
        vehicles: [vehicle()],
        documents: allDocs,
      }),
    ).toEqual([{ code: 'ACCOUNT_BLOCKED' }]);
  });
});
