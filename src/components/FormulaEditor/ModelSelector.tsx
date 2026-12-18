import { useState } from 'react';
import { MagicWand, Brain, Refresh } from 'iconoir-react';
import { Label } from '@/components/ui/label';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { toast } from '@/hooks/use-toast';
import { useOpenCodeGoModels } from '@/hooks/useOpenCodeGoModels';
import { useStaleModelFallback } from '@/hooks/useStaleModelFallback';
import { RetryNotice } from '@/components/deepResearch/RetryNotice';
import { isModelListLoading } from '@/lib/providers/modelFallback';
import { useProviderModels, isLiveProvider } from '@/hooks/useProviderModels';
import {
  DEFAULT_OPENAI_MODEL,
  DEFAULT_OPENCODE_GO_MODEL,
  type ModelDefinition,
  type AIProvider,
  type CustomProvider,
} from '@/lib/constants/aiModels';

interface ModelSelectorProps {
  provider: AIProvider;
  customProvider?: CustomProvider;
  availableModels: ModelDefinition[];
  selectedModel: string;
  onModelChange: (model: string) => void;
  ollamaConnected?: boolean;
  ollamaModelsCount?: number;
  modelsLoading?: boolean;
  compact?: boolean;
}

const OPENCODE_GO_LABELS: Record<string, string> = {
  contributor: 'Trains on data',
  free: 'Free',
  'region-limited': 'Region-limited',
  preview: 'Preview',
};

const GoModelLabels = ({ labels }: { labels?: string[] }) => {
  if (!labels || labels.length === 0) return null;
  return (
    <>
      {labels.map((label) => (
        <span
          key={label}
          className="rounded-full border border-border px-1.5 py-0.5 font-mono text-[9px] uppercase tracking-[0.08em] text-muted-foreground"
        >
          {OPENCODE_GO_LABELS[label] ?? label}
        </span>
      ))}
    </>
  );
};

export const ModelSelector = ({
  provider,
  customProvider,
  availableModels,
  selectedModel,
  onModelChange,
  ollamaConnected,
  ollamaModelsCount,
  modelsLoading = false,
  compact = false
}: ModelSelectorProps) => {
  const openCodeGo = useOpenCodeGoModels(provider === 'opencode-go');
  const liveProvider = useProviderModels(provider);
  const models = isLiveProvider(provider)
    ? liveProvider.models
    : provider === 'opencode-go'
      ? openCodeGo.models
      : availableModels;
  const selectedModelInfo = models.find(m => m.id === selectedModel);
  const isCustomProvider = provider.startsWith('custom:') && !!customProvider;
  useStaleModelFallback({
    provider,
    selectedModel,
    models,
    loading: isModelListLoading(provider, {
      backendChecking: provider === 'waterfall' ? modelsLoading : undefined,
      ollamaChecking: provider === 'ollama' ? modelsLoading : undefined,
      goLoading: openCodeGo.loading,
      goError: Boolean(openCodeGo.error),
    }),
    preferredDefault:
      provider === 'opencode-go'
        ? DEFAULT_OPENCODE_GO_MODEL
        : provider === 'openai'
          ? DEFAULT_OPENAI_MODEL
          : undefined,
    onModelChange,
  });
  
  const [fetchingModels, setFetchingModels] = useState(false);
  const [customModels, setCustomModels] = useState<string[]>([]);

  const handleFetchCustomModels = async () => {
    if (!customProvider) return;
    
    setFetchingModels(true);
    try {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
      };
      
      if (customProvider.apiKey) {
        headers['Authorization'] = `Bearer ${customProvider.apiKey}`;
      }
      
      const response = await fetch(`${customProvider.baseUrl}/models`, {
        method: 'GET',
        headers,
      });
      
      if (!response.ok) {
        throw new Error(`API error: ${response.status}`);
      }
      
      const data = await response.json();
      if (data && Array.isArray(data.data)) {
        const models = (data.data as Array<{ id?: unknown }>)
          .map((m) => m.id)
          .filter((id): id is string => typeof id === 'string' && id.length > 0);
        setCustomModels(models);
        toast({
          title: "Models Fetched",
          description: `Successfully fetched ${models.length} models.`,
        });
      } else {
        throw new Error('Unexpected API response format');
      }
    } catch (error) {
      console.error('Error fetching custom models:', error);
      toast({
        title: "Failed to fetch models",
        description: error instanceof Error ? error.message : "Could not fetch models from the provider.",
        variant: "destructive",
      });
    } finally {
      setFetchingModels(false);
    }
  };

  return (
    <div>
      {!compact && (
        <Label htmlFor="ai-model" className="text-base font-semibold flex items-center gap-2 mb-3">
          <MagicWand className="h-4 w-4" />
          AI Model
        </Label>
      )}
      {compact && (
        <Label htmlFor="ai-model" className="text-sm font-medium mb-2 block">
          AI Model
        </Label>
      )}
      
      {isCustomProvider ? (
        <div className="space-y-3">
          <div className="flex gap-2">
            <Input
              id="model-input"
              placeholder="Enter model ID..."
              value={selectedModel || ''}
              onChange={(e) => onModelChange(e.target.value)}
              className="flex-1"
            />
            <Button 
              variant="outline" 
              onClick={handleFetchCustomModels}
              disabled={fetchingModels}
              className="flex-shrink-0"
            >
              <Refresh className={`h-4 w-4 mr-2 ${fetchingModels ? 'animate-spin' : ''}`} />
              Fetch
            </Button>
          </div>
          
          {customModels.length > 0 && (
            <Select value={selectedModel || ''} onValueChange={onModelChange}>
              <SelectTrigger id="custom-model-select">
                <SelectValue placeholder="Or select from fetched models..." />
              </SelectTrigger>
              <SelectContent>
                {customModels.map((modelOption) => (
                  <SelectItem key={modelOption} value={modelOption}>
                    {modelOption}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
        </div>
      ) : (
        <Select 
          value={models.length > 0 ? selectedModel : undefined}
          onValueChange={onModelChange}
          disabled={models.length === 0}
        >
          <SelectTrigger>
            <SelectValue placeholder="Select AI model" />
          </SelectTrigger>
          <SelectContent>
            {models.map((model) =>
              provider === 'opencode-go' || model.id.startsWith('opencode-go/') ? (
                <SelectItem key={model.id} value={model.id}>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {model.name}
                    {model.supportsThinking && <Brain className="h-3 w-3" />}
                    <GoModelLabels labels={model.labels} />
                  </div>
                </SelectItem>
              ) : (
                <SelectItem key={model.id} value={model.id}>
                  <div className="flex items-center gap-2">
                    {model.name}
                    {model.supportsThinking && <Brain className="h-3 w-3" />}
                  </div>
                </SelectItem>
              )
            )}
          </SelectContent>
        </Select>
      )}

      {provider === 'opencode-go' && openCodeGo.error && !openCodeGo.loading && (
        <p className="text-sm text-destructive mt-2 p-2 bg-destructive/5 rounded border border-destructive/30 flex items-center justify-between gap-2">
          <span className="break-words">{openCodeGo.error}</span>
          <RetryNotice
            onClick={() => void openCodeGo.refresh()}
            className="h-7 shrink-0 rounded-md border border-input bg-background px-3 font-mono text-[10px] shadow-sm transition-colors hover:bg-accent hover:text-accent-foreground"
          >
            Retry
          </RetryNotice>
        </p>
      )}

      {!isCustomProvider && models.length === 0 && (
        <p className="text-sm text-orange-600 mt-2 p-2 bg-orange-50 rounded border border-orange-200">
          {provider === 'ollama' 
            ? (ollamaConnected ? 'No models installed. Run: ollama pull llama2' : 'Connect to Ollama first')
            : 'No models available'
          }
        </p>
      )}
      <p className="text-xs text-muted-foreground mt-2">
        {models.length > 0 && provider === 'openai' ? (
          <>
            💡 Cost: {selectedModelInfo?.cost || 'Select a model to see pricing'}
            <br />
            Choose based on your needs: GPT-6 Luna for cost efficiency, GPT-6.3 Astra for flagship quality, GPT-6.1 Terra for balanced everyday use.
          </>
        ) : models.length > 0 && provider === 'ollama' ? (
          <>
            💡 {ollamaConnected 
              ? `${ollamaModelsCount || 0} local models available. No API costs.`
              : 'Install models with: ollama pull llama2'
            }
          </>
        ) : models.length > 0 && provider === 'waterfall' ? (
          <>
            💡 Cost: {selectedModelInfo?.cost || 'Free Gateway Tier'}
            <br />
            Routed via Bricks Waterfall Gateway across free tiers with auto-failover (zero client API keys).
          </>
        ) : models.length > 0 && provider === 'gemini' ? (
          <>
            💡 Cost: {selectedModelInfo?.cost || 'Select a model to see pricing'}
            <br />
            Gemini models offer strong performance with competitive pricing.
          </>
        ) : models.length > 0 && provider === 'opencode-go' ? (
          <>
            💡 Cost: {selectedModelInfo?.cost || 'Go plan'}
            <br />
            Paid models via your OpenCode Go plan. Models marked "Trains on data" may use prompts for training.
          </>
        ) : null}
      </p>
    </div>
  );
};
