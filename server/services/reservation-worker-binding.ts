const ACTIVE_RAY_PREFIX = 'active_ray:';

export function workerRayBinding(rayId: string): string {
  return `${ACTIVE_RAY_PREFIX}${rayId}`;
}
