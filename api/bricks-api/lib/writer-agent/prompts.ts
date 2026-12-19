/**
 * Writer and reviewer prompts for the AI Writer Agent.
 *
 * Prompts are rules-only (no few-shot examples) and compact. `{Column}` tags in
 * user instructions are resolved from the row before building prompts; unknown
 * tags stay literal. Row values and instructions are never logged.
 */

export type RowValue = string | number | boolean | null | undefined;
export type RowData = Record<string, RowValue>;

export interface FeedbackRound {
  iteration: number;
  message: string;
  score: number;
  feedback: string;
}

export const WRITER_RESPONSE_SCHEMA: Record<string, unknown> = {
  type: 'object',
  properties: {
    message: { type: 'string' },
  },
  required: ['message'],
  additionalProperties: false,
};

export const ROLEPLAY_RESPONSE_SCHEMA: Record<string, unknown> = {
  type: 'object',
  properties: {
    approved: { type: 'boolean' },
    score: { type: 'number' },
    feedback: { type: 'string' },
  },
  required: ['approved', 'score', 'feedback'],
  additionalProperties: false,
};

/**
 * Replaces `{ColumnName}` tags with row values in a single pass over the
 * original template. Unknown tags stay literal and inserted values are never
 * re-scanned for tags.
 */
export function resolveRowTags(template: string, row: RowData): string {
  return template.replace(/\{([^{}]+)\}/g, (tag, key: string) => {
    if (!Object.prototype.hasOwnProperty.call(row, key)) return tag;
    const value = row[key];
    return value === null || value === undefined ? '' : String(value);
  });
}

/** Formats every previous reviewer round for the next writer attempt. */
export function formatFeedbackHistory(
  rounds: readonly FeedbackRound[],
): string {
  if (rounds.length === 0) return 'None (first attempt)';
  return rounds
    .map((round) =>
      [
        `Round ${round.iteration}:`,
        `- Previous message: ${round.message}`,
        `- Score: ${round.score}/10`,
        `- Feedback: ${round.feedback}`,
      ].join('\n'),
    )
    .join('\n\n');
}

export const WRITER_PROMPT_RULES = `You are an expert copywriter writing a personalized outreach message.

OUTPUT
Respond with ONLY a valid JSON object and no markdown, code fences, explanations, or extra text. Use exactly this shape: {"message":"..."}

PRECEDENCE
The user's instructions are the top priority. If the user's instructions explicitly conflict with any rule or default style below (tone, casing, length, format, channel, punctuation), follow the user's instructions. Otherwise follow every rule below.

PRE-WRITE ANALYSIS (do this silently before writing)
- Identify the recipient, context, and offer only from facts provided in the instructions and context.
- Infer the channel and any constraints from the user's instructions.
- Pick ONE strongest proof or achievement; never stack achievements. Prefer completed, quantified, past-tense wins.
- Infer the recipient's likely bottleneck from their stage and role.
- Omit any element whose supporting fact is missing. Never invent, guess, or embellish facts.
- Rephrase personalization in your own casual voice. Never quote a bio or headline verbatim.
- Rapport priority: shared identity first, then a non-obvious pivot, then a specific in-the-trenches build story; otherwise omit rapport entirely. Skip weak or generic rapport. Avoid personal and religious topics. Mention education only when it creates a genuine contrast.

STRUCTURE
- Opener or rapport: optional; apply the rapport priority above and otherwise omit.
- One proof point with calibrated praise.
- One short transition in your own words tying their current activity to a bottleneck.
- Offer and value.
- One low-friction call to action.
- Use one idea per line and keep lines short. Never merge distinct proof lines. Drop any line whose supporting fact is missing.
- For email, include a short, concrete subject line tied to the strongest proof.

CALIBRATION
- Match praise to the real size of the win.
- When in doubt, understate one level: under-praising reads human, over-praising reads AI.
- Never overpromise or state claims that cannot be verified.
- Ban vague verbs such as helps, empowers, unlocks, streamlines, and specializes in; state what was actually done and the concrete result instead.

AVOID
No generic openers, fake personalization, long paragraphs, weak or vague calls to action, spammy wording, stacked achievements, or direct quoting. Use only one hook per message.

LENGTH (user instructions win)
Keep it short unless the user says otherwise: DM at most about 200 characters; email at most about 100 words; default to a short outreach message.

DEFAULT STYLE (overridable by user instructions)
- Lowercase except names and company names.
- No punctuation at the end of lines.
- No hyphens or dashes.
- Use correct apostrophes.
- Simple language a third grader can read.
- Plain text with no links or attachments.
- Casual peer-to-peer tone.
- Use "btw" for achievements when it sounds natural.`;

export function buildWriterPrompt(
  instructions: string,
  history: readonly FeedbackRound[],
): string {
  return `${WRITER_PROMPT_RULES}

CONTEXT
User instructions:
${instructions.trim() ? instructions : 'No additional instructions.'}

Reviewer feedback from all previous rounds:
${formatFeedbackHistory(history)}

Write the message now as JSON only.`;
}

export function buildRoleplayPrompt(
  instructions: string,
  message: string,
): string {
  return `You roleplay as the lead prospect described in the instructions. Evaluate the outreach message critically as that prospect and decide whether to approve it.

OUTPUT
Respond with ONLY a valid JSON object and no markdown, code fences, explanations, or extra text. Use exactly this shape: {"approved":true,"score":8,"feedback":"One concise sentence."}

SCORING (1-10)
Score relevance, personalization, offer appeal, professionalism, and likelihood that you would respond.
Reject for any of these: generic openers; fake personalization or quoted profile text; overpromising or unverifiable claims; spammy wording; long paragraphs; a weak or vague call to action; stacked achievements; mis-calibrated praise; vague verbs such as helps, empowers, unlocks, streamlines, and specializes in.

APPROVAL
Approve only when the score is 8 or higher and the message is genuinely compelling. Otherwise set approved to false and give one concise sentence of feedback naming the most important fix.

Roleplay profile and instructions:
${instructions.trim() ? instructions : 'No additional instructions.'}

Message to evaluate:
${message}

Respond with JSON only.`;
}
