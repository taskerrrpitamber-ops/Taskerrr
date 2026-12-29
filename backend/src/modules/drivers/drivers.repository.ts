import { and, asc, eq, gt, isNull, sql } from 'drizzle-orm';
import type {
  DocumentStatus,
  DocumentType,
  DriverAvailability,
  DriverDocument,
  DriverVehicle,
  VerificationStatus,
} from '@taskerrr/shared-types';
import { LIMITS } from '../../config/limits.ts';
import type { Db } from '../../db/client.ts';
import { driverDocuments, drivers, users, vehicles, vehicleTypes } from '../../db/schema.ts';

export interface DriverRow {
  id: string;
  userId: string;
  licenceNumber: string;
  verificationStatus: VerificationStatus;
  rejectionReason: string | null;
  availabilityStatus: DriverAvailability;
  createdAt: Date;
  fullName: string | null;
  phone: string | null;
  isBlocked: boolean;
}

const driverColumns = {
  id: drivers.id,
  userId: drivers.userId,
  licenceNumber: drivers.licenceNumber,
  verificationStatus: drivers.verificationStatus,
  rejectionReason: drivers.rejectionReason,
  availabilityStatus: drivers.availabilityStatus,
  createdAt: drivers.createdAt,
  fullName: users.fullName,
  phone: users.phone,
  isBlocked: users.isBlocked,
};

async function selectDriver(
  db: Db,
  where: ReturnType<typeof eq>,
  lock: boolean,
): Promise<DriverRow | undefined> {
  const query = db
    .select(driverColumns)
    .from(drivers)
    .innerJoin(users, eq(users.id, drivers.userId))
    .where(where);
  const [row] = lock ? await query.for('update', { of: drivers }) : await query;
  return row as DriverRow | undefined;
}

export const findDriverByUser = (db: Db, userId: string, lock = false) =>
  selectDriver(db, eq(drivers.userId, userId), lock);
export const findDriverById = (db: Db, driverId: string, lock = false) =>
  selectDriver(db, eq(drivers.id, driverId), lock);

export async function insertDriver(
  db: Db,
  userId: string,
  licenceNumber: string,
): Promise<boolean> {
  const rows = await db
    .insert(drivers)
    .values({ userId, licenceNumber })
    .onConflictDoNothing({ target: drivers.userId })
    .returning({ id: drivers.id });
  return rows.length === 1;
}

export async function setDriverVerification(
  db: Db,
  driverId: string,
  from: VerificationStatus,
  to: VerificationStatus,
  extra: { reason?: string | null; reviewerId?: string | null } = {},
): Promise<boolean> {
  const rows = await db
    .update(drivers)
    .set({
      verificationStatus: to,
      rejectionReason: to === 'REJECTED' ? (extra.reason ?? null) : null,
      verifiedBy: extra.reviewerId ?? null,
      verifiedAt: to === 'PENDING' ? null : (sql`NOW()` as unknown as Date),
      updatedAt: sql`NOW()` as unknown as Date,
    })
    .where(and(eq(drivers.id, driverId), eq(drivers.verificationStatus, from)))
    .returning({ id: drivers.id });
  return rows.length === 1;
}

// ---- vehicle types ----

export async function listActiveVehicleTypes(db: Db) {
  return db
    .select({
      id: vehicleTypes.id,
      code: vehicleTypes.code,
      name: vehicleTypes.name,
      capacity: vehicleTypes.capacity,
      isActive: vehicleTypes.isActive,
    })
    .from(vehicleTypes)
    .where(eq(vehicleTypes.isActive, true))
    .orderBy(asc(vehicleTypes.capacity), asc(vehicleTypes.name));
}

export async function findActiveVehicleTypeByCode(db: Db, code: string) {
  const [row] = await db
    .select({ id: vehicleTypes.id })
    .from(vehicleTypes)
    .where(and(eq(vehicleTypes.code, code), eq(vehicleTypes.isActive, true)));
  return row;
}

// ---- vehicles ----

export async function listVehicles(db: Db, driverId: string): Promise<DriverVehicle[]> {
  const rows = await db
    .select({
      id: vehicles.id,
      registrationNumber: vehicles.registrationNumber,
      brand: vehicles.brand,
      model: vehicles.model,
      color: vehicles.color,
      manufacturingYear: vehicles.manufacturingYear,
      verificationStatus: vehicles.verificationStatus,
      rejectionReason: vehicles.rejectionReason,
      isActive: vehicles.isActive,
      typeId: vehicleTypes.id,
      typeCode: vehicleTypes.code,
      typeName: vehicleTypes.name,
      typeCapacity: vehicleTypes.capacity,
      typeActive: vehicleTypes.isActive,
    })
    .from(vehicles)
    .innerJoin(vehicleTypes, eq(vehicleTypes.id, vehicles.vehicleTypeId))
    .where(eq(vehicles.driverId, driverId))
    .orderBy(asc(vehicles.createdAt));
  return rows.map((r) => ({
    id: r.id,
    vehicleType: {
      id: r.typeId,
      code: r.typeCode,
      name: r.typeName,
      capacity: r.typeCapacity,
      isActive: r.typeActive,
    },
    registrationNumber: r.registrationNumber,
    brand: r.brand,
    model: r.model,
    color: r.color,
    manufacturingYear: r.manufacturingYear,
    verificationStatus: r.verificationStatus as VerificationStatus,
    rejectionReason: r.rejectionReason,
    isActive: r.isActive,
  }));
}

export async function insertVehicle(
  db: Db,
  driverId: string,
  v: {
    vehicleTypeId: string;
    registrationNumber: string;
    brand: string;
    model: string;
    color: string;
    manufacturingYear: number;
  },
): Promise<string> {
  const [row] = await db
    .insert(vehicles)
    .values({ driverId, ...v })
    .returning({ id: vehicles.id });
  return (row as { id: string }).id;
}

/** Lock order B1: drivers before vehicles. Caller has already locked the driver. */
export async function lockOwnVehicle(db: Db, driverId: string, vehicleId: string) {
  const [row] = await db
    .select({ id: vehicles.id, verificationStatus: vehicles.verificationStatus })
    .from(vehicles)
    .where(and(eq(vehicles.id, vehicleId), eq(vehicles.driverId, driverId)))
    .for('update');
  return row as { id: string; verificationStatus: VerificationStatus } | undefined;
}

export async function updateVehicleDetails(
  db: Db,
  vehicleId: string,
  patch: {
    brand?: string | undefined;
    model?: string | undefined;
    color?: string | undefined;
    manufacturingYear?: number | undefined;
  },
): Promise<void> {
  // APP_PERMISSIONS.md §4: any edit sends the vehicle back for review.
  await db
    .update(vehicles)
    .set({
      ...patch,
      verificationStatus: 'PENDING',
      rejectionReason: null,
      updatedAt: sql`NOW()` as unknown as Date,
    })
    .where(eq(vehicles.id, vehicleId));
}

export async function setVehicleVerification(
  db: Db,
  vehicleId: string,
  from: VerificationStatus,
  to: VerificationStatus,
  reason: string | null,
): Promise<boolean> {
  const rows = await db
    .update(vehicles)
    .set({
      verificationStatus: to,
      rejectionReason: to === 'REJECTED' ? reason : null,
      updatedAt: sql`NOW()` as unknown as Date,
    })
    .where(and(eq(vehicles.id, vehicleId), eq(vehicles.verificationStatus, from)))
    .returning({ id: vehicles.id });
  return rows.length === 1;
}

export async function findVehicleForReview(db: Db, vehicleId: string) {
  const [row] = await db
    .select({
      id: vehicles.id,
      driverId: vehicles.driverId,
      verificationStatus: vehicles.verificationStatus,
    })
    .from(vehicles)
    .where(eq(vehicles.id, vehicleId));
  return row as
    { id: string; driverId: string; verificationStatus: VerificationStatus } | undefined;
}

// ---- documents ----

/** Latest finished upload per (type, vehicle): the version that counts. */
export async function latestDocuments(db: Db, driverId: string): Promise<DriverDocument[]> {
  const { rows } = await db.execute<{
    id: string;
    document_type: DocumentType;
    vehicle_id: string | null;
    verification_status: DocumentStatus;
    rejection_reason: string | null;
    expiry_date: string | null;
    uploaded_at: Date;
  }>(sql`
    SELECT DISTINCT ON (document_type, vehicle_id)
           id, document_type, vehicle_id, verification_status, rejection_reason,
           to_char(expiry_date, 'YYYY-MM-DD') AS expiry_date, uploaded_at
    FROM driver_documents
    WHERE driver_id = ${driverId} AND uploaded_at IS NOT NULL
    ORDER BY document_type, vehicle_id, uploaded_at DESC`);
  return rows.map((r) => ({
    id: r.id,
    documentType: r.document_type,
    vehicleId: r.vehicle_id,
    verificationStatus: r.verification_status,
    rejectionReason: r.rejection_reason,
    expiryDate: r.expiry_date,
    uploadedAt: new Date(r.uploaded_at).toISOString(),
  }));
}

export async function countRecentUnfinishedUploads(db: Db, driverId: string): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`count(*)`.mapWith(Number) })
    .from(driverDocuments)
    .where(
      and(
        eq(driverDocuments.driverId, driverId),
        isNull(driverDocuments.uploadedAt),
        gt(driverDocuments.createdAt, sql`NOW() - INTERVAL '1 day'`),
      ),
    );
  return row?.n ?? 0;
}

export async function insertDocumentSlot(
  db: Db,
  d: {
    id: string;
    driverId: string;
    vehicleId: string | null;
    documentType: DocumentType;
    storageKey: string;
    contentType: string;
    sizeBytes: number;
  },
): Promise<void> {
  await db.insert(driverDocuments).values(d);
}

export interface DocumentRow {
  id: string;
  driverId: string;
  vehicleId: string | null;
  documentType: DocumentType;
  storageKey: string;
  contentType: string;
  uploadedAt: Date | null;
  verificationStatus: DocumentStatus;
}

const documentColumns = {
  id: driverDocuments.id,
  driverId: driverDocuments.driverId,
  vehicleId: driverDocuments.vehicleId,
  documentType: driverDocuments.documentType,
  storageKey: driverDocuments.storageKey,
  contentType: driverDocuments.contentType,
  uploadedAt: driverDocuments.uploadedAt,
  verificationStatus: driverDocuments.verificationStatus,
};

export async function findDocument(
  db: Db,
  documentId: string,
  lock = false,
): Promise<DocumentRow | undefined> {
  const query = db
    .select(documentColumns)
    .from(driverDocuments)
    .where(eq(driverDocuments.id, documentId));
  const [row] = lock ? await query.for('update') : await query;
  return row as DocumentRow | undefined;
}

export async function markUploaded(
  db: Db,
  documentId: string,
  sizeBytes: number,
  expiryDate: string | null,
): Promise<boolean> {
  const rows = await db
    .update(driverDocuments)
    .set({ uploadedAt: sql`NOW()` as unknown as Date, sizeBytes, expiryDate })
    .where(and(eq(driverDocuments.id, documentId), isNull(driverDocuments.uploadedAt)))
    .returning({ id: driverDocuments.id });
  return rows.length === 1;
}

export async function setDocumentVerification(
  db: Db,
  documentId: string,
  to: 'APPROVED' | 'REJECTED',
  reason: string | null,
  reviewerId: string,
): Promise<boolean> {
  const rows = await db
    .update(driverDocuments)
    .set({
      verificationStatus: to,
      rejectionReason: to === 'REJECTED' ? reason : null,
      verifiedBy: reviewerId,
      verifiedAt: sql`NOW()` as unknown as Date,
    })
    .where(
      and(
        eq(driverDocuments.id, documentId),
        eq(driverDocuments.verificationStatus, 'PENDING'),
        sql`${driverDocuments.uploadedAt} IS NOT NULL`,
      ),
    )
    .returning({ id: driverDocuments.id });
  return rows.length === 1;
}

// ---- Phase 4: availability (rides and dispatch call these; they never touch the drivers table themselves) ----

export async function setAvailability(
  db: Db,
  driverId: string,
  to: DriverAvailability,
  onlyIf?: DriverAvailability,
): Promise<boolean> {
  const rows = await db
    .update(drivers)
    .set({ availabilityStatus: to, updatedAt: sql`NOW()` as unknown as Date })
    .where(
      onlyIf
        ? and(eq(drivers.id, driverId), eq(drivers.availabilityStatus, onlyIf))
        : eq(drivers.id, driverId),
    )
    .returning({ id: drivers.id });
  return rows.length === 1;
}

/** What accept needs to know about the driver. */
export async function findDriverForDispatch(db: Db, userId: string) {
  const [row] = await db
    .select({
      id: drivers.id,
      verificationStatus: drivers.verificationStatus,
      activeVehicleId: drivers.activeVehicleId,
      availabilityStatus: drivers.availabilityStatus,
      isBlocked: users.isBlocked,
    })
    .from(drivers)
    .innerJoin(users, eq(users.id, drivers.userId))
    .where(eq(drivers.userId, userId));
  return row as
    | {
        id: string;
        verificationStatus: VerificationStatus;
        activeVehicleId: string | null;
        availabilityStatus: DriverAvailability;
        isBlocked: boolean;
      }
    | undefined;
}

/** Row-locks the driver (lock order B1) and returns what presence needs. */
export async function findDriverForDispatchLocked(db: Db, driverId: string, lock = true) {
  const query = db
    .select({
      availabilityStatus: drivers.availabilityStatus,
      activeVehicleId: drivers.activeVehicleId,
    })
    .from(drivers)
    .where(eq(drivers.id, driverId));
  const [row] = lock ? await query.for('update') : await query;
  if (!row) throw new Error(`driver ${driverId} not found`);
  return row as { availabilityStatus: DriverAvailability; activeVehicleId: string | null };
}

/** A finished ride frees the driver and counts towards their total (rides → drivers, lock order B1). */
export async function finishRideForDriver(db: Db, driverId: string): Promise<void> {
  await db
    .update(drivers)
    .set({
      availabilityStatus:
        sql`CASE WHEN ${drivers.availabilityStatus} = 'BUSY' THEN 'AVAILABLE' ELSE ${drivers.availabilityStatus} END` as unknown as string,
      totalRides: sql`${drivers.totalRides} + 1` as unknown as number,
      updatedAt: sql`NOW()` as unknown as Date,
    })
    .where(eq(drivers.id, driverId));
}

/** Stores the driver's rating summary, computed by the ratings module (which owns the ratings table, AI rule R-11). */
export async function setDriverRating(
  db: Db,
  driverId: string,
  summary: { average: number | null; count: number },
): Promise<void> {
  await db
    .update(drivers)
    .set({
      averageRating: summary.average === null ? null : summary.average.toFixed(2),
      ratingCount: summary.count,
      updatedAt: sql`NOW()` as unknown as Date,
    })
    .where(eq(drivers.id, driverId));
}

/** The account behind a driver profile (offers address drivers by driver id; notifications go to users). */
export async function userIdOfDriver(db: Db, driverId: string): Promise<string | null> {
  const [row] = await db
    .select({ userId: drivers.userId })
    .from(drivers)
    .where(eq(drivers.id, driverId));
  return row?.userId ?? null;
}

/** Q84 default: Royal is driven only by drivers with 4.8+ stars over at least 50 rated rides. */
export async function meetsRoyalStandard(db: Db, driverId: string): Promise<boolean> {
  const [row] = await db
    .select({ average: drivers.averageRating, count: drivers.ratingCount })
    .from(drivers)
    .where(eq(drivers.id, driverId));
  return (
    row !== undefined &&
    row.count >= LIMITS.royal.minRatedRides &&
    Number(row.average ?? 0) >= LIMITS.royal.minDriverRating
  );
}
