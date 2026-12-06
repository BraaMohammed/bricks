import assert from 'node:assert/strict';

interface ChatBodyMessage {
  role: 'user' | 'assistant';
  content: string;
}

function deriveGoal(messages: ChatBodyMessage[]): string {
  const firstUserMessage =
    messages.find((message) => message.role === 'user')?.content ?? '';
  const goal = firstUserMessage.trim().slice(0, 2_000);
  return goal;
}

async function main() {
  const assistantOnly = [
    { role: 'assistant' as const, content: 'Here is the proposed table schema.' },
  ];
  const goal = deriveGoal(assistantOnly);

  assert.equal(
    goal,
    '',
    `the goal must not fall back to an ASSISTANT message; got: "${goal}"`,
  );

  const withUser = [
    { role: 'user' as const, content: 'Find indie coffee roasters' },
    { role: 'assistant' as const, content: 'Schema proposal text' },
  ];
  assert.equal(
    deriveGoal(withUser),
    'Find indie coffee roasters',
    'the goal must come from the first USER message',
  );

  console.log('PASS: goal is derived only from the first USER message');
}

main().catch((err) => {
  console.error(String(err));
  process.exitCode = 1;
});
