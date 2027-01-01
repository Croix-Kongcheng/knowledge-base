export function noteLocation(id: string, heading = ''): string {
  return `#note/${encodeURIComponent(id)}${heading ? `#${encodeURIComponent(heading)}` : ''}`;
}

export function parseNoteLocation(hash: string): { id: string | null; heading: string } {
  if (!hash.startsWith('#note/')) return { id: null, heading: '' };
  const separator = hash.indexOf('#', 6);
  try {
    return {
      id: decodeURIComponent(hash.slice(6, separator < 0 ? undefined : separator)) || null,
      heading: separator < 0 ? '' : decodeURIComponent(hash.slice(separator + 1)),
    };
  } catch {
    return { id: null, heading: '' };
  }
}

/** Keep the primary note's existing URL shape when no related pane is open. */
export function readingLocation(id: string, heading = '', related?: { id: string; heading?: string } | null): string {
  if (!related?.id) return noteLocation(id, heading);
  const query = new URLSearchParams({ related: related.id });
  if (related.heading) query.set('relatedHeading', related.heading);
  return `${noteLocation(id)}?${query}${heading ? `#${encodeURIComponent(heading)}` : ''}`;
}

export function parseReadingLocation(hash: string): { id: string | null; heading: string; relatedId: string | null; relatedHeading: string } {
  const separator = hash.indexOf('#', 6);
  const queryStart = hash.indexOf('?', 6);
  if (queryStart < 0 || (separator >= 0 && queryStart > separator)) {
    return { ...parseNoteLocation(hash), relatedId: null, relatedHeading: '' };
  }
  const primary = parseNoteLocation(`${hash.slice(0, queryStart)}${separator < 0 ? '' : hash.slice(separator)}`);
  const single = { ...primary, relatedId: null, relatedHeading: '' };
  if (!primary.id) return single;
  try {
    const rawQuery = hash.slice(queryStart + 1, separator < 0 ? undefined : separator);
    // URLSearchParams tolerates malformed escapes; an invalid related URL
    // should retain the readable primary note instead of opening a broken ID.
    decodeURIComponent(rawQuery.replace(/\+/g, ' '));
    const query = new URLSearchParams(rawQuery);
    const relatedId = query.get('related');
    return relatedId ? { ...primary, relatedId, relatedHeading: query.get('relatedHeading') || '' } : single;
  } catch {
    return single;
  }
}
