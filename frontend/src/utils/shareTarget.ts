/** Remove shared content from the browser URL while retaining other parameters. */
export function cleanShareTargetSearch(search: string): string {
  const params = new URLSearchParams(search);
  for (const key of ['text', 'url', 'title']) params.delete(key);
  const cleaned = params.toString();
  return cleaned ? `?${cleaned}` : '';
}
