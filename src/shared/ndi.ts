/**
 * What a camera's NDI "address" says: the source to receive ('' = Auto, pick by the camera's IP), and whether to take
 * the full-quality stream instead of the small preview ("NAME?bandwidth=high", or just "?bandwidth=high" with Auto).
 */
export function parseNdiAddress(videoUrl: string): { name: string; high: boolean } {
  const name = videoUrl.replace(/[?&]bandwidth=high\b/, '');
  return { name: name.trim(), high: name !== videoUrl };
}
