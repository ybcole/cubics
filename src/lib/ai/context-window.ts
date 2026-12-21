/** Provider context is bounded. Keep the whole thread in the UI, but send only
 * the newest messages that fit a safe character budget (about 25k tokens). */
export const AI_CONTEXT_CHARS = 100_000;
export const AI_CONTEXT_MESSAGES = 200;

export interface AiContextMessage {
  role: "user" | "assistant" | "system";
  content: string;
}

export function buildAiContext(messages: AiContextMessage[]): AiContextMessage[] {
  const selected: AiContextMessage[] = [];
  let chars = 0;
  for (let index = messages.length - 1;
       index >= 0 && selected.length < AI_CONTEXT_MESSAGES;
       index -= 1) {
    const message = messages[index];
    if (!message || typeof message.content !== "string") continue;
    if (chars + message.content.length > AI_CONTEXT_CHARS) break;
    selected.unshift({ role: message.role, content: message.content });
    chars += message.content.length;
  }
  // A thread should start with a human turn, never a dangling assistant reply.
  while (selected.length > 0 && selected[0].role !== "user") selected.shift();
  return selected;
}
