const { createServer } = require('vite');

async function main() {
  const server = await createServer({
    server: { middlewareMode: true },
    logLevel: 'error',
  });
  try {
    const mod = await server.ssrLoadModule('/src/lib/generators/formulaGenerators.ts');
    const formula = mod.generateAIFormulaCode({
      prompt: 'Summarize row',
      message: '',
      model: 'opencode-go/deepseek-v4.1-flash',
      provider: 'opencode-go',
      temperature: 0.7,
      maxTokens: 1024,
      topK: 40,
      thinkingMode: false,
      ollamaBaseUrl: 'http://localhost:11434',
    });

    new Function('row', formula);
    console.log('generated formula is syntactically valid');

    const sessionLine = formula
      .split('\n')
      .find((line) => line.includes('x-bricks-session'));
    console.log('session line:', sessionLine.trim());

    const persists = /localStorage\.setItem\(['"]opencode_go_session_id['"]/.test(
      sessionLine
    );
    if (!persists) {
      console.error('FAIL: generated formula does not persist the generated session id');
      process.exitCode = 1;
    } else {
      console.log('PASS: generated formula persists the session id');
    }
  } finally {
    await server.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
