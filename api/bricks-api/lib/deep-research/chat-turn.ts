/** Returns the latest user message content (trimmed), or undefined when none. */
export function latestUserMessageContent(
  messages: ReadonlyArray<{ role: string; content: string }>,
): string | undefined {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message.role === 'user') return message.content.trim();
  }
  return undefined;
}

/** Returns the first user message content, falling back to the first message. */
export function firstUserMessageContent(
  messages: ReadonlyArray<{ role: string; content: string }>,
): string {
  return (
    messages.find((message) => message.role === 'user')?.content ??
    messages[0]?.content ??
    ''
  );
}
