const plain = (name: string) => name.trim().replace(/\s+/g, ' ');

/** What to save for a university typed by hand; null when there is nothing worth saving. */
export function manualName(typed: string | null): string | null {
  const name = plain(typed ?? '');
  return name.length >= 2 ? name : null;
}

/**
 * The university in the list that has this name (capitals and extra spaces aside), preferring the one in
 * the city searched in. A name that is only similar is not the same university.
 */
export function sameCollege<T extends { name: string; location: { id: string } | null }>(
  items: T[],
  name: string,
  placeId?: string,
): T | undefined {
  const wanted = plain(name).toLowerCase();
  const same = items.filter((c) => plain(c.name).toLowerCase() === wanted);
  return same.find((c) => c.location?.id === placeId) ?? same[0];
}
