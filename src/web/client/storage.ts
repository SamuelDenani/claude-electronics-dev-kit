const PREFIX = 'electrowright:';
/** The prefix from before the rename: read when there is nothing under the new one, never written or removed. */
const OLD_PREFIX = 'claude-electronics-dev-kit:';

export const stored = (key: 'workspace' | 'controls'): string | null =>
  localStorage.getItem(PREFIX + key) ?? localStorage.getItem(OLD_PREFIX + key);

export const store = (key: 'workspace' | 'controls', value: string): void => localStorage.setItem(PREFIX + key, value);
