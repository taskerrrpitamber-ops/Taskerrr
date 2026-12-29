import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import type { Pool } from 'pg';
import {
  DOCUMENTS_WITH_EXPIRY,
  MAX_UPLOAD_BYTES,
  REQUIRED_DRIVER_DOCUMENTS,
  REQUIRED_VEHICLE_DOCUMENTS,
  VEHICLE_DOCUMENT_TYPES,
  type DocumentType,
  type DriverProfile,
  type ReviewDecision,
  type UploadContentType,
  type UploadUrlResponse,
  type VerificationQueueItem,
  type ViewUrlResponse,
} from '@taskerrr/shared-types';
import { LIMITS } from '../../config/limits.ts';
import { dbOf, type Db } from '../../db/client.ts';
import { AppError } from '../../shared/errors.ts';
import { isUniqueViolation } from '../../shared/pg-errors.ts';
import { withTransaction } from '../../shared/transaction.ts';
import { recordAudit } from '../audit/audit.repository.ts';
import { grantRole } from '../auth/roles.repository.ts';
import { lockActiveUser } from '../users/users.repository.ts';
import type { StorageProvider } from '../storage/storage.ts';
import * as repo from './drivers.repository.ts';
import { missingForApproval, onlineBlockers } from './policies.ts';

const EXTENSIONS: Record<UploadContentType, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'application/pdf': 'pdf',
};
const todayInIndia = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });

export interface ReviewContext {
  adminId: string;
  requestId?: string | undefined;
}

/** Royal cars are 2021 or newer (Q84 default); an admin still approves each car like any other. */
function requireRoyalYear(vehicleTypeCode: string, manufacturingYear: number) {
  if (
    vehicleTypeCode === LIMITS.royal.vehicleTypeCode &&
    manufacturingYear < LIMITS.royal.minModelYear
  )
    throw new AppError(
      'VALIDATION_FAILED',
      `Royal cars must be from ${LIMITS.royal.minModelYear} or newer`,
    );
}

export function createDriversService({ pool, storage }: { pool: Pool; storage: StorageProvider }) {
  const db = dbOf(pool);

  async function buildProfile(tx: Db, driver: repo.DriverRow): Promise<DriverProfile> {
    const [vehicleList, documents] = await Promise.all([
      repo.listVehicles(tx, driver.id),
      repo.latestDocuments(tx, driver.id),
    ]);
    return {
      id: driver.id,
      userId: driver.userId,
      fullName: driver.fullName,
      licenceNumber: driver.licenceNumber,
      verificationStatus: driver.verificationStatus,
      rejectionReason: driver.rejectionReason,
      availabilityStatus: driver.availabilityStatus,
      vehicles: vehicleList,
      documents,
      onlineBlockers: onlineBlockers({
        isBlocked: driver.isBlocked,
        verificationStatus: driver.verificationStatus,
        vehicles: vehicleList,
        documents,
      }),
      createdAt: driver.createdAt.toISOString(),
    };
  }

  async function ownDriver(tx: Db, userId: string, lock = false): Promise<repo.DriverRow> {
    const driver = await repo.findDriverByUser(tx, userId, lock);
    if (!driver) throw new AppError('NOT_FOUND', 'You have not applied to drive yet');
    if (driver.isBlocked)
      throw new AppError('FORBIDDEN', 'Your account is blocked. Please contact support.');
    return driver;
  }

  async function auditedReview<T>(
    ctx: ReviewContext,
    work: (tx: Db) => Promise<{
      result: T;
      entityType: string;
      entityId: string;
      action: string;
      before: object;
      after: object;
      reason?: string | undefined;
    }>,
  ): Promise<T> {
    return withTransaction(pool, async (client) => {
      const tx = dbOf(client);
      const outcome = await work(tx);
      await recordAudit(tx, {
        actorId: ctx.adminId,
        action: outcome.action,
        entityType: outcome.entityType,
        entityId: outcome.entityId,
        before: outcome.before as Record<string, unknown>,
        after: outcome.after as Record<string, unknown>,
        reason: outcome.reason ?? null,
        requestId: ctx.requestId ?? null,
      });
      return outcome.result;
    });
  }

  return {
    listVehicleTypes: () => repo.listActiveVehicleTypes(db),

    /** APP_PERMISSIONS.md §4: any logged-in, non-blocked user can apply; they get DRIVER, status PENDING. */
    async apply(userId: string, licenceNumber: string): Promise<DriverProfile> {
      try {
        await withTransaction(pool, async (client) => {
          const tx = dbOf(client);
          if (!(await lockActiveUser(tx, userId)))
            throw new AppError('NOT_FOUND', 'Account not found');
          const existing = await repo.findDriverByUser(tx, userId);
          if (existing?.isBlocked)
            throw new AppError('FORBIDDEN', 'Your account is blocked. Please contact support.');
          if (!existing) await repo.insertDriver(tx, userId, licenceNumber);
          await grantRole(tx, userId, 'DRIVER');
        });
      } catch (error) {
        if (isUniqueViolation(error))
          throw new AppError('CONFLICT', 'This licence number is already registered');
        throw error;
      }
      return buildProfile(db, await ownDriver(db, userId));
    },

    async profileForUser(userId: string): Promise<DriverProfile> {
      const driver = await repo.findDriverByUser(db, userId);
      if (!driver) throw new AppError('NOT_FOUND', 'You have not applied to drive yet');
      return buildProfile(db, driver);
    },

    async addVehicle(
      userId: string,
      input: {
        vehicleTypeCode: string;
        registrationNumber: string;
        brand: string;
        model: string;
        color: string;
        manufacturingYear: number;
      },
    ): Promise<DriverProfile> {
      try {
        await withTransaction(pool, async (client) => {
          const tx = dbOf(client);
          const driver = await ownDriver(tx, userId, true);
          const type = await repo.findActiveVehicleTypeByCode(tx, input.vehicleTypeCode);
          if (!type) throw new AppError('VALIDATION_FAILED', 'This vehicle type is not available');
          requireRoyalYear(input.vehicleTypeCode, input.manufacturingYear);
          const { vehicleTypeCode: _code, ...details } = input;
          await repo.insertVehicle(tx, driver.id, { ...details, vehicleTypeId: type.id });
        });
      } catch (error) {
        if (isUniqueViolation(error))
          throw new AppError('CONFLICT', 'This vehicle is already registered');
        throw error;
      }
      return this.profileForUser(userId);
    },

    async updateVehicle(
      userId: string,
      vehicleId: string,
      patch: {
        brand?: string | undefined;
        model?: string | undefined;
        color?: string | undefined;
        manufacturingYear?: number | undefined;
      },
    ): Promise<DriverProfile> {
      await withTransaction(pool, async (client) => {
        const tx = dbOf(client);
        const driver = await ownDriver(tx, userId, true);
        if (!(await repo.lockOwnVehicle(tx, driver.id, vehicleId)))
          throw new AppError('NOT_FOUND', 'Not found');
        if (patch.manufacturingYear !== undefined) {
          const vehicle = (await repo.listVehicles(tx, driver.id)).find((v) => v.id === vehicleId);
          if (vehicle) requireRoyalYear(vehicle.vehicleType.code, patch.manufacturingYear);
        }
        await repo.updateVehicleDetails(tx, vehicleId, patch);
      });
      return this.profileForUser(userId);
    },

    async createUploadUrl(
      userId: string,
      input: {
        documentType: DocumentType;
        vehicleId?: string | undefined;
        contentType: UploadContentType;
        sizeBytes: number;
      },
    ): Promise<UploadUrlResponse> {
      const isVehicleDoc = VEHICLE_DOCUMENT_TYPES.includes(input.documentType);
      if (isVehicleDoc !== (input.vehicleId !== undefined)) {
        throw new AppError(
          'VALIDATION_FAILED',
          isVehicleDoc
            ? 'Choose which vehicle this document is for'
            : 'This document is not linked to a vehicle',
        );
      }
      const documentId = randomUUID();
      const storageKey = await withTransaction(pool, async (client) => {
        const tx = dbOf(client);
        const driver = await ownDriver(tx, userId, true);
        if (input.vehicleId && !(await repo.lockOwnVehicle(tx, driver.id, input.vehicleId))) {
          throw new AppError('NOT_FOUND', 'Not found');
        }
        if (
          (await repo.countRecentUnfinishedUploads(tx, driver.id)) >=
          LIMITS.storage.maxUnfinishedUploadsPerDay
        ) {
          throw new AppError(
            'LIMIT_REACHED',
            'Too many unfinished uploads. Finish one or try again tomorrow.',
          );
        }
        const key = `driver-documents/${driver.id}/${documentId}.${EXTENSIONS[input.contentType]}`;
        await repo.insertDocumentSlot(tx, {
          id: documentId,
          driverId: driver.id,
          vehicleId: input.vehicleId ?? null,
          documentType: input.documentType,
          storageKey: key,
          contentType: input.contentType,
          sizeBytes: input.sizeBytes,
        });
        return key;
      });
      const target = await storage.createUploadUrl({
        key: storageKey,
        contentType: input.contentType,
        maxBytes: MAX_UPLOAD_BYTES,
      });
      return {
        documentId,
        uploadUrl: target.url,
        method: target.method,
        headers: target.headers,
        expiresInSeconds: target.expiresInSeconds,
      };
    },

    async completeUpload(
      userId: string,
      documentId: string,
      expiryDate: string | undefined,
    ): Promise<DriverProfile> {
      const driver = await ownDriver(db, userId);
      const doc = await repo.findDocument(db, documentId);
      if (!doc || doc.driverId !== driver.id) throw new AppError('NOT_FOUND', 'Not found');
      if (doc.uploadedAt) throw new AppError('INVALID_STATE', 'This upload is already complete');
      if (DOCUMENTS_WITH_EXPIRY.includes(doc.documentType) && !expiryDate) {
        throw new AppError('VALIDATION_FAILED', 'Enter the expiry date printed on the document');
      }
      if (expiryDate && expiryDate <= todayInIndia()) {
        throw new AppError('VALIDATION_FAILED', 'This document has already expired');
      }
      // Network call before the transaction (AI rule R-31).
      const stored = await storage.stat(doc.storageKey);
      if (!stored) throw new AppError('INVALID_STATE', 'Upload the file first, then confirm');
      if (stored.contentType !== doc.contentType || stored.sizeBytes > MAX_UPLOAD_BYTES) {
        throw new AppError('INVALID_STATE', 'The uploaded file does not match what was requested');
      }

      await withTransaction(pool, async (client) => {
        const tx = dbOf(client);
        const locked = await ownDriver(tx, userId, true); // lock order: drivers → vehicles → documents
        if (doc.vehicleId) await repo.lockOwnVehicle(tx, locked.id, doc.vehicleId);
        if (!(await repo.markUploaded(tx, documentId, stored.sizeBytes, expiryDate ?? null))) {
          throw new AppError('INVALID_STATE', 'This upload is already complete');
        }
        // A fresh document after a rejection sends the profile or vehicle back for review.
        if (locked.verificationStatus === 'REJECTED' && !doc.vehicleId) {
          await repo.setDriverVerification(tx, locked.id, 'REJECTED', 'PENDING');
        }
        if (doc.vehicleId)
          await repo.setVehicleVerification(tx, doc.vehicleId, 'REJECTED', 'PENDING', null);
      });
      return this.profileForUser(userId);
    },

    async ownViewUrl(userId: string, documentId: string): Promise<ViewUrlResponse> {
      const driver = await ownDriver(db, userId);
      const doc = await repo.findDocument(db, documentId);
      if (!doc || doc.driverId !== driver.id || !doc.uploadedAt)
        throw new AppError('NOT_FOUND', 'Not found');
      return storage.createViewUrl(doc.storageKey);
    },

    // ---------------- admin ----------------

    async verificationQueue(status: string, limit: number, cursor: string | undefined) {
      let after: { createdAt: string; id: string } | null = null;
      if (cursor) {
        try {
          after = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as {
            createdAt: string;
            id: string;
          };
        } catch {
          throw new AppError('VALIDATION_FAILED', 'Invalid cursor');
        }
      }
      const { rows } = await db.execute<{
        driver_id: string;
        full_name: string | null;
        phone: string | null;
        verification_status: VerificationQueueItem['verificationStatus'];
        pending_documents: string;
        pending_vehicles: string;
        created_at: Date;
      }>(sql`
        SELECT d.id AS driver_id, u.full_name, u.phone, d.verification_status, d.created_at,
          (SELECT count(*) FROM driver_documents dd
             WHERE dd.driver_id = d.id AND dd.uploaded_at IS NOT NULL AND dd.verification_status = 'PENDING') AS pending_documents,
          (SELECT count(*) FROM vehicles v
             WHERE v.driver_id = d.id AND v.verification_status = 'PENDING') AS pending_vehicles
        FROM drivers d JOIN users u ON u.id = d.user_id
        WHERE d.verification_status = ${status}
          ${after ? sql`AND (d.created_at, d.id) > (${after.createdAt}::timestamptz, ${after.id}::uuid)` : sql``}
        ORDER BY d.created_at, d.id
        LIMIT ${limit + 1}`);
      const page = rows.slice(0, limit);
      const last = page.at(-1);
      return {
        items: page.map((r): VerificationQueueItem => ({
          driverId: r.driver_id,
          fullName: r.full_name,
          phoneLast4: r.phone ? r.phone.slice(-4) : null,
          verificationStatus: r.verification_status,
          pendingDocuments: Number(r.pending_documents),
          pendingVehicles: Number(r.pending_vehicles),
          createdAt: new Date(r.created_at).toISOString(),
        })),
        nextCursor:
          rows.length > limit && last
            ? Buffer.from(
                JSON.stringify({
                  createdAt: new Date(last.created_at).toISOString(),
                  id: last.driver_id,
                }),
              ).toString('base64url')
            : null,
      };
    },

    async driverDetail(driverId: string): Promise<DriverProfile & { isBlocked: boolean }> {
      const driver = await repo.findDriverById(db, driverId);
      if (!driver) throw new AppError('NOT_FOUND', 'Not found');
      return { ...(await buildProfile(db, driver)), isBlocked: driver.isBlocked };
    },

    /** Admins see documents through 5-minute links, and every look is audited (APP_PERMISSIONS.md §4). */
    async adminViewUrl(ctx: ReviewContext, documentId: string): Promise<ViewUrlResponse> {
      const doc = await repo.findDocument(db, documentId);
      if (!doc || !doc.uploadedAt) throw new AppError('NOT_FOUND', 'Not found');
      await withTransaction(pool, (client) =>
        recordAudit(dbOf(client), {
          actorId: ctx.adminId,
          action: 'DOCUMENT_VIEWED',
          entityType: 'driver_document',
          entityId: documentId,
          requestId: ctx.requestId ?? null,
        }),
      );
      return storage.createViewUrl(doc.storageKey);
    },

    async reviewDocument(
      ctx: ReviewContext,
      documentId: string,
      decision: ReviewDecision,
      reason?: string,
    ) {
      const peek = await repo.findDocument(db, documentId);
      if (!peek) throw new AppError('NOT_FOUND', 'Not found');
      await auditedReview(ctx, async (tx) => {
        await repo.findDriverById(tx, peek.driverId, true); // lock order: drivers → documents
        const doc = await repo.findDocument(tx, documentId, true);
        const to = decision === 'APPROVE' ? 'APPROVED' : 'REJECTED';
        if (
          !doc ||
          !(await repo.setDocumentVerification(tx, documentId, to, reason ?? null, ctx.adminId))
        ) {
          throw new AppError(
            'INVALID_STATE',
            'Only uploaded documents waiting for review can be reviewed',
          );
        }
        return {
          result: undefined,
          action: `DOCUMENT_${to}`,
          entityType: 'driver_document',
          entityId: documentId,
          before: { verificationStatus: doc.verificationStatus },
          after: { verificationStatus: to },
          reason,
        };
      });
      return this.driverDetail(peek.driverId);
    },

    async reviewVehicle(
      ctx: ReviewContext,
      vehicleId: string,
      decision: ReviewDecision,
      reason?: string,
    ) {
      const peek = await repo.findVehicleForReview(db, vehicleId);
      if (!peek) throw new AppError('NOT_FOUND', 'Not found');
      await auditedReview(ctx, async (tx) => {
        await repo.findDriverById(tx, peek.driverId, true); // lock order: drivers → vehicles
        const vehicle = await repo.lockOwnVehicle(tx, peek.driverId, vehicleId);
        if (!vehicle || vehicle.verificationStatus !== 'PENDING') {
          throw new AppError('INVALID_STATE', 'Only vehicles waiting for review can be reviewed');
        }
        if (decision === 'APPROVE') {
          const missing = missingForApproval(
            await repo.latestDocuments(tx, peek.driverId),
            REQUIRED_VEHICLE_DOCUMENTS,
            vehicleId,
          );
          if (missing.length > 0) {
            throw new AppError('INVALID_STATE', 'Approve the vehicle papers first', {
              missingDocuments: missing,
            });
          }
        }
        const to = decision === 'APPROVE' ? 'APPROVED' : 'REJECTED';
        await repo.setVehicleVerification(tx, vehicleId, 'PENDING', to, reason ?? null);
        return {
          result: undefined,
          action: `VEHICLE_${to}`,
          entityType: 'vehicle',
          entityId: vehicleId,
          before: { verificationStatus: 'PENDING' },
          after: { verificationStatus: to },
          reason,
        };
      });
      return this.driverDetail(peek.driverId);
    },

    async reviewDriver(
      ctx: ReviewContext,
      driverId: string,
      decision: ReviewDecision,
      reason?: string,
    ) {
      await auditedReview(ctx, async (tx) => {
        const driver = await repo.findDriverById(tx, driverId, true);
        if (!driver) throw new AppError('NOT_FOUND', 'Not found');
        if (driver.verificationStatus !== 'PENDING') {
          throw new AppError('INVALID_STATE', 'Only drivers waiting for review can be reviewed');
        }
        if (decision === 'APPROVE') {
          const missing = missingForApproval(
            await repo.latestDocuments(tx, driverId),
            REQUIRED_DRIVER_DOCUMENTS,
            null,
          );
          if (missing.length > 0) {
            throw new AppError('INVALID_STATE', 'Approve the driver documents first', {
              missingDocuments: missing,
            });
          }
        }
        const to = decision === 'APPROVE' ? 'APPROVED' : 'REJECTED';
        await repo.setDriverVerification(tx, driverId, 'PENDING', to, {
          reason: reason ?? null,
          reviewerId: ctx.adminId,
        });
        return {
          result: undefined,
          action: `DRIVER_${to}`,
          entityType: 'driver',
          entityId: driverId,
          before: { verificationStatus: 'PENDING' },
          after: { verificationStatus: to },
          reason,
        };
      });
      return this.driverDetail(driverId);
    },
  };
}

export type DriversService = ReturnType<typeof createDriversService>;
