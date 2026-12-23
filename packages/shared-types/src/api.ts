export const API_PREFIX = '/api/v1';

export interface HealthResponse {
  status: 'ok';
  service: 'taskerrr-backend';
  time: string;
}

export type DependencyCheck = 'up' | 'down';

export interface ReadyResponse {
  status: 'ready' | 'not_ready';
  checks: { postgres: DependencyCheck; redis: DependencyCheck };
}
