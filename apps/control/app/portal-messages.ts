import { ApiError } from './api';

export function portalFailureMessage(failure: unknown, fallback = 'The request could not be completed. Try again.') {
  if (failure instanceof ApiError) {
    if (failure.status === 429) return 'Too many requests. Wait a minute, then try again.';
    if (failure.status === 403) return 'Hosted access is unavailable for this account. Pay any outstanding invoice or contact support.';
    if (failure.status === 409) return 'This request conflicts with an earlier attempt. Review it and try again.';
    if (failure.status === 404) return 'This resource could not be found.';
  }
  return fallback;
}
