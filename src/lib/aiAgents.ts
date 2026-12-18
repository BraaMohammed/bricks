import { getBackendUrl } from '@/lib/deepResearch/backendUrl';
import type { AIProvider } from './constants/aiModels';

export interface AgentConfig {
  creatorProvider: AIProvider;
  roleplayProvider: AIProvider;
  messageCreatorModel: string;
  leadRoleplayModel: string;
  messageCreatorThinking: boolean;
  leadRoleplayThinking: boolean;
  messageCreatorInstructions: string;
  leadRoleplayInstructions: string;
  maxIterations: number;
  roleplayEnabled?: boolean;
  roleplayPromptEnabled?: boolean;
}

type RowData = Record<string, string | number | boolean | null | undefined>;

interface WriterAgentResponse {
  message?: string;
  approved?: boolean;
  iterations?: number;
}

export async function runAIAgents(config: AgentConfig, row: RowData): Promise<string> {
  console.log('🤖 AI Writer Agent starting...', {
    creatorProvider: config.creatorProvider,
    roleplayEnabled: config.roleplayEnabled !== false,
  });

  try {
    const response = await fetch(`${getBackendUrl()}/api/ai/writer-agent/run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ config, row }),
    });

    if (!response.ok) {
      const errorText = await response.text();
      let errorMessage = `Writer Agent request failed (${response.status})`;

      try {
        const errorData = JSON.parse(errorText) as {
          error?: string | { message?: string };
          message?: string;
        };
        const nestedError =
          typeof errorData?.error === 'string' ? errorData.error : errorData?.error?.message;
        if (nestedError?.trim()) {
          errorMessage = nestedError.trim();
        } else if (errorData?.message?.trim()) {
          errorMessage = errorData.message.trim();
        }
      } catch {
        if (errorText.trim()) {
          errorMessage = errorText.trim();
        }
      }

      console.error('❌ AI Writer Agent request failed:', response.status, errorMessage);
      return `Error: ${errorMessage}`;
    }

    const data = (await response.json()) as WriterAgentResponse;
    if (!data || typeof data.message !== 'string' || !data.message.trim()) {
      console.error('❌ AI Writer Agent returned no message');
      return 'Error: Writer Agent returned no message';
    }

    console.log('✅ AI Writer Agent completed', {
      approved: data.approved,
      iterations: data.iterations,
    });
    return data.message;
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error';
    console.error('❌ AI Writer Agent error:', message);
    return `Error: ${message}`;
  }
}
