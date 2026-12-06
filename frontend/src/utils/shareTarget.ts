/** Remove shared content from the browser URL while retaining other parameters. */
export function cleanShareTargetSearch(search: string): string {
  const params = new URLSearchParams(search);
  params.delete('text');
  params.delete('url');
  params.delete('title');
  const cleaned = params.toString();
  return cleaned ? `?${cleaned}` : '';
}
