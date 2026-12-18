import { create } from 'zustand';

import { DEFAULT_OPENAI_MODEL, type AIProvider } from '@/lib/constants/aiModels';

interface AIAgentsState {
  creatorProvider: AIProvider;
  roleplayProvider: AIProvider;
  messageCreatorModel: string;
  leadRoleplayModel: string;
  messageCreatorThinking: boolean;
  leadRoleplayThinking: boolean;
  messageCreatorInstructions: string;
  leadRoleplayInstructions: string;
  maxIterations: number;
  roleplayEnabled: boolean;
  roleplayPromptEnabled: boolean;

  setCreatorProvider: (provider: AIProvider) => void;
  setRoleplayProvider: (provider: AIProvider) => void;
  setMessageCreatorModel: (model: string) => void;
  setLeadRoleplayModel: (model: string) => void;
  setMessageCreatorThinking: (thinking: boolean) => void;
  setLeadRoleplayThinking: (thinking: boolean) => void;
  setMessageCreatorInstructions: (instructions: string) => void;
  setLeadRoleplayInstructions: (instructions: string) => void;
  setMaxIterations: (iterations: number) => void;
  setRoleplayEnabled: (enabled: boolean) => void;
  setRoleplayPromptEnabled: (enabled: boolean) => void;
}

export const useAIAgentsStore = create<AIAgentsState>((set) => ({
  creatorProvider: 'openai',
  roleplayProvider: 'openai',
  messageCreatorModel: DEFAULT_OPENAI_MODEL,
  leadRoleplayModel: DEFAULT_OPENAI_MODEL,
  messageCreatorThinking: false,
  leadRoleplayThinking: false,
  messageCreatorInstructions: '',
  leadRoleplayInstructions: '',
  maxIterations: 5,
  roleplayEnabled: true,
  roleplayPromptEnabled: false,

  setCreatorProvider: (provider) => set({ creatorProvider: provider }),
  setRoleplayProvider: (provider) => set({ roleplayProvider: provider }),
  setMessageCreatorModel: (model) => set({ messageCreatorModel: model }),
  setLeadRoleplayModel: (model) => set({ leadRoleplayModel: model }),
  setMessageCreatorThinking: (thinking) => set({ messageCreatorThinking: thinking }),
  setLeadRoleplayThinking: (thinking) => set({ leadRoleplayThinking: thinking }),
  setMessageCreatorInstructions: (instructions) => set({ messageCreatorInstructions: instructions }),
  setLeadRoleplayInstructions: (instructions) => set({ leadRoleplayInstructions: instructions }),
  setMaxIterations: (iterations) => set({ maxIterations: iterations }),
  setRoleplayEnabled: (enabled) => set({ roleplayEnabled: enabled }),
  setRoleplayPromptEnabled: (enabled) => set({ roleplayPromptEnabled: enabled }),
}));
