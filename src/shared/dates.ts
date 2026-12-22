const two = (n: number) => String(n).padStart(2, '0');

/** 2026-12-21, by the computer's own clock: toISOString() is already on tomorrow in an American evening. */
export const localDate = (d = new Date()): string => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;

/** 2026-12-21 18-24-45, fit for a file name. */
export const localStamp = (d = new Date()): string => `${localDate(d)} ${two(d.getHours())}-${two(d.getMinutes())}-${two(d.getSeconds())}`;
