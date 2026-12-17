import { useEffect, useRef } from 'react';
import type { ModelDefinition } from '@/lib/constants/aiModels';
import { resolveStaleModelSelection } from '@/lib/providers/modelFallback';
import { toast } from '@/hooks/use-toast';

export interface StaleModelFallbackOptions {
  provider: string;
  selectedModel: string;
  models: ModelDefinition[];
  loading?: boolean;
  preferredDefault?: string;
  onModelChange: (model: string) => void;
}

/**
 * Applies provider-wide stale-model fallback and a single deduped toast per
 * hook instance. The dedupe key resets once the stale state clears.
 */
export function useStaleModelFallback({
  provider,
  selectedModel,
  models,
  loading = false,
  preferredDefault,
  onModelChange,
}: StaleModelFallbackOptions): void {
  const modelKey = models.map((model) => model.id).join('|');
  const lastToastKeyRef = useRef('');
  useEffect(() => {
    const resolution = resolveStaleModelSelection({
      provider,
      selectedModel,
      models,
      loading,
      preferredDefault,
    });
    if (!resolution) {
      lastToastKeyRef.current = '';
      return;
    }
    if (resolution.model === selectedModel) {
      lastToastKeyRef.current = '';
      return;
    }
    onModelChange(resolution.model);
    if (!resolution.fellBack) {
      lastToastKeyRef.current = '';
      return;
    }
    const key = `${provider}:${selectedModel}:${resolution.model}`;
    if (lastToastKeyRef.current !== key) {
      lastToastKeyRef.current = key;
      toast({
        title: 'Model unavailable',
        description: `Model ${selectedModel} is no longer available — switched to ${resolution.model}.`,
        variant: 'destructive',
      });
    }
    // modelKey stands in for the models array identity without rerunning per render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [provider, selectedModel, modelKey, loading, preferredDefault, onModelChange]);
}
