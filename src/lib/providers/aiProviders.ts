/**
 * AI Provider Utilities
 * 
 * This module contains utility functions for working with different AI providers
 * (OpenAI, Ollama, Gemini, Groq) in a unified way.
 */

import { getOpenCodeGoBaseUrl, getOpenCodeGoHeaders } from './opencodeGo';

/**
 * Detects if a model name belongs to Ollama
 * @param modelName - The name of the model to check
 * @returns true if the model is an Ollama model
 */
export const isOllamaModel = (modelName: string): boolean => {
  const lowerModel = modelName.toLowerCase();

  // Namespaced cloud IDs (e.g. qwen/qwen3.8-27b, openai/gpt-oss-120b) are not local Ollama models
  if (lowerModel.includes('/')) return false;

  // Ollama tags include a colon (e.g. qwen3:8b, gemma:latest)
  if (lowerModel.includes(':')) return !lowerModel.startsWith('gpt');

  // Gemini API IDs (e.g. gemma-4-31b-it) are not Ollama models unless tagged with a colon
  if (/^(gemini-|gemma-)/.test(lowerModel)) return false;

  const ollamaPatterns = [
    'llama', 'mistral', 'codellama', 'vicuna', 'alpaca', 'orca', 
    'phi', 'neural-chat', 'starling', 'openhermes', 'dolphin',
    'wizardlm', 'evo', 'gemma', 'qwen', 'mixtral'
  ];

  return ollamaPatterns.some(pattern => lowerModel.includes(pattern));
};

/**
 * Detects if a model supports thinking/reasoning mode
 * @param modelName - The name of the model to check
 * @returns true if the model supports thinking mode
 */
export const detectThinkingSupport = (modelName: string): boolean => {
  const thinkingPatterns = [
    'deepseek', 'r1', 'thinking', 'reasoning', 'o1', 'o3', 'qwq', 'qwen'
  ];
  const lowerModel = modelName.toLowerCase();
  return thinkingPatterns.some(pattern => lowerModel.includes(pattern));
};

/**
 * Models whose OpenAI-compatible API expects `max_completion_tokens` instead
 * of `max_tokens`. Mirrors the backend's provider-layer helper.
 */
export const usesMaxCompletionTokensField = (model: string): boolean => {
  const normalized = model.trim().toLowerCase();
  const slash = normalized.lastIndexOf('/');
  const id = slash === -1 ? normalized : normalized.slice(slash + 1);
  return (
    id.startsWith('gpt-5') ||
    id.startsWith('gpt-6') ||
    /^o[1-9]\d*(-|$)/.test(id)
  );
};

/**
 * Gets the API endpoint for a given provider and model
 * @param provider - The AI provider ('openai', 'ollama', 'gemini', or 'groq')
 * @param model - The model name
 * @param baseUrl - The base URL for Ollama (optional, defaults to localhost)
 * @returns The API endpoint URL
 */
export const getAPIEndpoint = (
  provider: string,
  model: string,
  baseUrl?: string
): string => {
  switch (provider) {
    case 'opencode-go':
      return `${getOpenCodeGoBaseUrl()}/chat/completions`;
    case 'waterfall': {
      const backendBase = baseUrl || (typeof localStorage !== 'undefined' ? localStorage.getItem('backend_api_url') : null) || 'http://localhost:3000';
      return `${backendBase.replace(/\/+$/, '')}/api/ai/v1/chat/completions`;
    }
    case 'groq':
      return 'https://api.groq.com/openai/v1/chat/completions';
    case 'ollama':
      return `${baseUrl || 'http://localhost:11434'}/v1/chat/completions`;
    case 'gemini':
      return `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
    case 'openai':
      return 'https://api.openai.com/v1/chat/completions';
    default:
      // Custom providers fall through here since they pass their baseUrl explicitly or it's resolved before
      if (provider.startsWith('custom:') && baseUrl) {
        return `${baseUrl}/chat/completions`;
      }
      return 'https://api.openai.com/v1/chat/completions';
  }
};

/**
 * Builds the request body for different AI providers
 * @param provider - The AI provider
 * @param model - The model name
 * @param prompt - The prompt text
 * @param settings - Additional settings (temperature, maxTokens, topK, thinkingMode)
 * @returns The request body object
 */
export const buildRequestBody = (
  provider: string,
  model: string,
  prompt: string,
  settings: {
    temperature?: number;
    maxTokens?: number;
    topK?: number;
    thinkingMode?: boolean;
    hasCustomTemperature?: boolean;
    hasCustomMaxTokens?: boolean;
    hasCustomTopK?: boolean;
  }
): object => {
  const {
    temperature,
    maxTokens,
    topK,
    thinkingMode,
    hasCustomTemperature,
    hasCustomMaxTokens,
    hasCustomTopK
  } = settings;

  switch (provider) {
    case 'gemini': {
      const generationConfig: any = {};
      
      if (hasCustomTemperature && temperature !== undefined) {
        generationConfig.temperature = temperature;
      }
      
      if (hasCustomMaxTokens && maxTokens !== undefined) {
        generationConfig.maxOutputTokens = maxTokens;
      }
      
      return {
        contents: [{
          parts: [{ text: prompt }]
        }],
        generationConfig
      };
    }
    
    case 'groq': {
      // Groq uses OpenAI-compatible format
      const requestBody: any = {
        model,
        messages: [{
          role: 'user',
          content: prompt
        }]
      };
      
      if (hasCustomTemperature && temperature !== undefined) {
        requestBody.temperature = temperature;
      }
      
      if (hasCustomMaxTokens && maxTokens !== undefined) {
        requestBody.max_tokens = maxTokens;
      }
      
      return requestBody;
    }
    
    case 'ollama': {
      const ollamaOptions: any = {};
      
      if (hasCustomTemperature && temperature !== undefined) {
        ollamaOptions.temperature = temperature;
      }
      
      if (hasCustomMaxTokens && maxTokens !== undefined) {
        ollamaOptions.num_predict = maxTokens;
      }
      
      if (hasCustomTopK && topK !== undefined) {
        ollamaOptions.top_k = topK;
      }
      
      return {
        model,
        messages: [{
          role: 'user',
          content: prompt
        }],
        stream: false,
        think: thinkingMode || false,
        options: ollamaOptions
      };
    }
    
    case 'openai':
    default: {
      const requestBody: any = {
        model,
        messages: [{
          role: 'user',
          content: prompt
        }]
      };
      
      if (hasCustomTemperature && temperature !== undefined) {
        requestBody.temperature = temperature;
      }
      
      if (hasCustomMaxTokens && maxTokens !== undefined) {
        // Newer models (GPT-5/6, o[1-9] series) use 'max_completion_tokens'
        const tokenField = usesMaxCompletionTokensField(model)
          ? 'max_completion_tokens'
          : 'max_tokens';
        requestBody[tokenField] = maxTokens;
      }
      
      return requestBody;
    }
  }
};

/**
 * Gets the authorization headers for different AI providers
 * @param provider - The AI provider
 * @param apiKey - The API key (not needed for Ollama)
 * @returns The headers object
 */
export const getAuthHeader = (
  provider: string,
  apiKey?: string
): Record<string, string> => {
  const baseHeaders: Record<string, string> = {
    'Content-Type': 'application/json'
  };

  switch (provider) {
    case 'opencode-go':
      return getOpenCodeGoHeaders();

    case 'waterfall':
    case 'ollama':
      // Waterfall and Ollama do not require client API keys
      return baseHeaders;
    
    case 'gemini':
      if (apiKey) {
        return {
          ...baseHeaders,
          'x-goog-api-key': apiKey
        };
      }
      return baseHeaders;
    
    case 'groq':
      if (apiKey) {
        return {
          ...baseHeaders,
          'Authorization': `Bearer ${apiKey}`
        };
      }
      return baseHeaders;
    
    case 'openai':
    default:
      // OpenAI and Custom Providers use the same Bearer token auth
      if (apiKey) {
        return {
          ...baseHeaders,
          'Authorization': `Bearer ${apiKey}`
        };
      }
      return baseHeaders;
  }
};
