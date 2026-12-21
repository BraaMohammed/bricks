/**
 * Extracts and joins the `data:` lines of one SSE event per the SSE spec:
 * remove `data:`, strip at most one leading space, and join lines with `\n`.
 */
export function extractSseData(event: string): string {
  const dataLines: string[] = [];
  for (const line of event.split('\n')) {
    if (!line.startsWith('data:')) continue;
    const value = line.slice(5);
    dataLines.push(value.startsWith(' ') ? value.slice(1) : value);
  }
  return dataLines.join('\n');
}
