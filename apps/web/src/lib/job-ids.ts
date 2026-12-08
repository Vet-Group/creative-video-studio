/** Optional narrowing for a caller with a pre-authorized set of Video job IDs. */
export function jobIds(query: URLSearchParams): string[] | null {
  const raw = query.get('ids');
  if (raw === null) return null;
  if (query.getAll('ids').length !== 1) throw new RangeError('ids must be a single list of job IDs');
  const ids = raw === '' ? [] : raw.split(',');
  if (ids.length > 100 || ids.some((id) => !/^[A-Za-z0-9_-]{1,80}$/.test(id))) {
    throw new RangeError('ids must contain at most 100 valid job IDs');
  }
  return [...new Set(ids)];
}
