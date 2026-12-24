import { sql, type SQL } from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';

/** Longitude first, then latitude (AI rule R-23). */
export function pointSql(lng: number, lat: number): SQL {
  return sql`ST_SetSRID(ST_MakePoint(${lng}, ${lat}), 4326)::geography`;
}

export const lngOf = (column: AnyPgColumn) =>
  sql<number>`ST_X(${column}::geometry)`.mapWith(Number);
export const latOf = (column: AnyPgColumn) =>
  sql<number>`ST_Y(${column}::geometry)`.mapWith(Number);
