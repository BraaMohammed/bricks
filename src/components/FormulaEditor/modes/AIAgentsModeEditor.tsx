import { Group, EditPencil, UserBadgeCheck, Sparks } from 'iconoir-react';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from '@/components/ui/card';
import { Switch } from '@/components/ui/switch';
import { Slider } from '@/components/ui/slider';
import { ColumnBadges } from '@/components/FormulaEditor/ColumnBadges';
import { toast } from 'sonner';

import { useDataStore } from '@/stores/useDataStore';
import { useAIAgentsStore } from '@/stores/editor/useAIAgentsStore';
import { useUIStore } from '@/stores/editor/useUIStore';
import { useBackendStatus } from '@/hooks/useBackendStatus';
import { useProviderStatus } from '@/hooks/useProviderStatus';
import {
  resolveDefaultModel,
  useProviderModelOptions,
} from '@/hooks/useProviderModels';
import { getProviderModels, type AIProvider } from '@/lib/constants/aiModels';
import { resolveRowTagsPreview } from '@/lib/aiAgents';
import { RetryNotice } from '@/components/deepResearch/RetryNotice';
import { ProviderSelector } from '../ProviderSelector';
import { ModelSelector } from '../ModelSelector';

export const AIAgentsModeEditor = () => {
  const { headers, rows } = useDataStore();
  const firstRow = rows && rows.length > 0 ? rows[0] : null;

  const {
    creatorProvider,
    setCreatorProvider: onCreatorProviderChange,
    roleplayProvider,
    setRoleplayProvider: onRoleplayProviderChange,
    messageCreatorModel,
    setMessageCreatorModel: onMessageCreatorModelChange,
    messageCreatorThinking,
    setMessageCreatorThinking: onMessageCreatorThinkingChange,
    messageCreatorInstructions,
    setMessageCreatorInstructions: onMessageCreatorInstructionsChange,
    leadRoleplayModel,
    setLeadRoleplayModel: onLeadRoleplayModelChange,
    leadRoleplayThinking,
    setLeadRoleplayThinking: onLeadRoleplayThinkingChange,
    leadRoleplayInstructions,
    setLeadRoleplayInstructions: onLeadRoleplayInstructionsChange,
    maxIterations,
    setMaxIterations: onMaxIterationsChange,
    roleplayEnabled,
    setRoleplayEnabled: onRoleplayEnabledChange,
    roleplayPromptEnabled,
    setRoleplayPromptEnabled: onRoleplayPromptEnabledChange
  } = useAIAgentsStore();

  const backend = useBackendStatus();
  const providerStatus = useProviderStatus();
  const providerStatusByProvider = providerStatus.providers;
  const { setHasChanges } = useUIStore();

  const creatorModels = useProviderModelOptions(creatorProvider, {
    backendModels: backend.models,
    backendChecking: backend.checking,
    liveModelsFromBackend: true,
    ollamaFromBackend: true,
  });
  const roleplayModels = useProviderModelOptions(roleplayProvider, {
    backendModels: backend.models,
    backendChecking: backend.checking,
    liveModelsFromBackend: true,
    ollamaFromBackend: true,
  });

  const handleInputChange = () => {
    setHasChanges(true);
  };

  const handleColumnClick = (columnName: string) => {
    const insertion = `{${columnName}}`;
    navigator.clipboard.writeText(insertion).then(() => {
      toast.success(`Copied ${insertion} to clipboard!`);
    }).catch(() => {
      toast.error('Failed to copy to clipboard');
    });
  };

  const getProviderConfigHint = (provider: AIProvider): string | null => {
    if (provider.startsWith('custom:')) {
      return 'Custom providers are not supported by the AI Writer Agent — choose a supported provider.';
    }
    const status = providerStatusByProvider[provider];
    if (!status || status.configured) {
      return null;
    }
    if (provider === 'waterfall' || !status.envVar) {
      return provider === 'waterfall'
        ? 'Configure at least one waterfall provider key in api/bricks-api/.env.local.'
        : "Backend isn't configured for this provider yet — configure it in api/bricks-api/.env.local.";
    }
    return `Backend isn't configured for this provider yet — set ${status.envVar} in api/bricks-api/.env.local.`;
  };

  const availableCreatorModels = creatorModels.models;
  const availableRoleplayModels = roleplayModels.models;
  const creatorModelsLoading = creatorModels.staleFallbackBlocked;
  const roleplayModelsLoading = roleplayModels.staleFallbackBlocked;

  const creatorModelInfo = availableCreatorModels.find(m => m.id === messageCreatorModel);
  const roleplayModelInfo = availableRoleplayModels.find(m => m.id === leadRoleplayModel);

  const creatorConfigHint = getProviderConfigHint(creatorProvider);
  const roleplayConfigHint = getProviderConfigHint(roleplayProvider);

  const handleCreatorProviderChange = (value: AIProvider) => {
    onCreatorProviderChange(value);
    const nextModel = resolveDefaultModel(value, getProviderModels(value, [], backend.models));
    // Ollama resolves through the backend live list; keep the previous model
    // instead of clearing it to '' while that list is unavailable/loading.
    if (nextModel) onMessageCreatorModelChange(nextModel);
    handleInputChange();
  };

  const handleRoleplayProviderChange = (value: AIProvider) => {
    onRoleplayProviderChange(value);
    const nextModel = resolveDefaultModel(value, getProviderModels(value, [], backend.models));
    if (nextModel) onLeadRoleplayModelChange(nextModel);
    handleInputChange();
  };

  const resolvePreview = (text: string) =>
    firstRow ? resolveRowTagsPreview(text, firstRow) : text;
  const ollamaHint =
    providerStatusByProvider.ollama?.envVar || 'OLLAMA_BASE_URL';

  const creatorPreview = resolvePreview(messageCreatorInstructions);
  const roleplayPromptVisible = roleplayEnabled && roleplayPromptEnabled;
  const roleplayPreview = resolvePreview(leadRoleplayInstructions);
  const showRoleplayPreview = roleplayPromptVisible && Boolean(leadRoleplayInstructions);

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Group className="h-5 w-5" />
          AI Writer Agent Configuration
        </CardTitle>
        <CardDescription>
          The Writer Agent and Roleplay Agent collaborate to create and pressure-test outreach messages through iterative refinement
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">

        {/* Backend provider status failure is relevant to the writer agent,
            which resolves provider keys server-side. */}
        {providerStatus.error && (
          <p className="flex items-center justify-between gap-2 rounded border border-destructive/30 bg-destructive/5 p-2 text-xs text-destructive">
            <span className="break-words">
              Backend provider status unavailable: {providerStatus.error}
            </span>
            <RetryNotice
              onClick={() => void providerStatus.refresh()}
              title="Retry provider status"
              className="h-7 shrink-0 rounded-md border border-input bg-background px-3 font-mono text-[10px] text-foreground shadow-sm transition-colors hover:bg-accent hover:text-accent-foreground"
            >
              Retry
            </RetryNotice>
          </p>
        )}

        {/* Available columns */}
        <ColumnBadges
          headers={headers}
          onColumnClick={handleColumnClick}
          helpText="Click on a column to copy it, then paste it into the custom instructions below to inject row data:"
        />

        {/* Roleplay Agent toggle */}
        <div className="flex items-center justify-between rounded-md border p-3">
          <div className="space-y-0.5">
            <Label htmlFor="roleplay-agent-enabled" className="text-sm font-medium">Enable Roleplay Agent</Label>
            <p className="text-xs text-muted-foreground">
              Adds a reviewer that role-plays the lead and critiques the draft before it is finalized
            </p>
          </div>
          <Switch
            id="roleplay-agent-enabled"
            checked={roleplayEnabled}
            onCheckedChange={(checked) => {
              onRoleplayEnabledChange(checked);
              handleInputChange();
            }}
          />
        </div>

        {/* Agent Configuration Cards */}
        <div className={`grid grid-cols-1 ${roleplayEnabled ? 'md:grid-cols-2' : ''} gap-4`}>
          {/* Writer Agent */}
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-lg">
                <EditPencil className="h-4 w-4" />
                Writer Agent
              </CardTitle>
              <CardDescription>
                Creates and revises outreach messages
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="space-y-1">
                <ProviderSelector
                  provider={creatorProvider}
                  onProviderChange={handleCreatorProviderChange}
                  compact={true}
                  allowWriterAgentOnly={true}
                />
                {creatorConfigHint && (
                  <p className="text-xs text-amber-600">{creatorConfigHint}</p>
                )}
                {creatorProvider === 'ollama' && (
                  <p className="text-xs text-muted-foreground">
                    Writer Agent uses the backend Ollama server ({ollamaHint} in
                    api/bricks-api/.env.local); other modes use the Ollama URL from AI Settings.
                  </p>
                )}
              </div>

              <ModelSelector
                provider={creatorProvider}
                availableModels={availableCreatorModels}
                selectedModel={messageCreatorModel}
                onModelChange={(value) => {
                  onMessageCreatorModelChange(value);
                  handleInputChange();
                }}
                modelsLoading={creatorModelsLoading}
                modelsError={creatorModels.error}
                onRetryModels={() => void creatorModels.refresh()}
                compact={true}
              />

              {/* Thinking Mode Toggle */}
              {creatorModelInfo?.supportsThinking && (
                <div className="flex items-center justify-between">
                  <div className="space-y-0.5">
                    <Label className="text-sm font-medium">Thinking Mode</Label>
                    <p className="text-xs text-muted-foreground">Enable advanced reasoning</p>
                  </div>
                  <Switch
                    checked={messageCreatorThinking}
                    onCheckedChange={(checked) => {
                      onMessageCreatorThinkingChange(checked);
                      handleInputChange();
                    }}
                  />
                </div>
              )}

              <div>
                <Label className="text-sm font-medium">Custom Instructions & Context</Label>
                <Textarea
                  placeholder="Write a short outreach email to {FirstName} about ... You can use {Column Name} tags to inject data."
                  value={messageCreatorInstructions}
                  onChange={(e) => {
                    onMessageCreatorInstructionsChange(e.target.value);
                    handleInputChange();
                  }}
                  rows={5}
                />
              </div>
            </CardContent>
          </Card>

          {/* Roleplay Agent */}
          {roleplayEnabled && (
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-lg">
                  <UserBadgeCheck className="h-4 w-4" />
                  Roleplay Agent
                </CardTitle>
                <CardDescription>
                  Reviews and critiques drafts as the lead
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="space-y-1">
                  <ProviderSelector
                    provider={roleplayProvider}
                    onProviderChange={handleRoleplayProviderChange}
                    compact={true}
                    allowWriterAgentOnly={true}
                  />
                  {roleplayConfigHint && (
                    <p className="text-xs text-amber-600">{roleplayConfigHint}</p>
                  )}
                  {roleplayProvider === 'ollama' && (
                    <p className="text-xs text-muted-foreground">
                      Writer Agent uses the backend Ollama server ({ollamaHint} in
                      api/bricks-api/.env.local); other modes use the Ollama URL from AI Settings.
                    </p>
                  )}
                </div>

                <ModelSelector
                  provider={roleplayProvider}
                  availableModels={availableRoleplayModels}
                  selectedModel={leadRoleplayModel}
                  onModelChange={(value) => {
                    onLeadRoleplayModelChange(value);
                    handleInputChange();
                  }}
                  modelsLoading={roleplayModelsLoading}
                  modelsError={roleplayModels.error}
                  onRetryModels={() => void roleplayModels.refresh()}
                  compact={true}
                />

                {/* Thinking Mode Toggle */}
                {roleplayModelInfo?.supportsThinking && (
                  <div className="flex items-center justify-between">
                    <div className="space-y-0.5">
                      <Label className="text-sm font-medium">Thinking Mode</Label>
                      <p className="text-xs text-muted-foreground">Enable advanced reasoning</p>
                    </div>
                    <Switch
                      checked={leadRoleplayThinking}
                      onCheckedChange={(checked) => {
                        onLeadRoleplayThinkingChange(checked);
                        handleInputChange();
                      }}
                    />
                  </div>
                )}

                <div className="flex items-center justify-between">
                  <div className="space-y-0.5">
                    <Label htmlFor="roleplay-prompt-enabled" className="text-sm font-medium">Add reviewer prompt</Label>
                    <p className="text-xs text-muted-foreground">Give the reviewer a persona or review criteria</p>
                  </div>
                  <Switch
                    id="roleplay-prompt-enabled"
                    checked={roleplayPromptEnabled}
                    onCheckedChange={(checked) => {
                      onRoleplayPromptEnabledChange(checked);
                      handleInputChange();
                    }}
                  />
                </div>

                {roleplayPromptEnabled && (
                  <div>
                    <Label className="text-sm font-medium">Lead Profile & Instructions</Label>
                    <Textarea
                      placeholder="Describe the lead's persona. Use {Column Name} to provide their specific data."
                      value={leadRoleplayInstructions}
                      onChange={(e) => {
                        onLeadRoleplayInstructionsChange(e.target.value);
                        handleInputChange();
                      }}
                      rows={5}
                    />
                  </div>
                )}
              </CardContent>
            </Card>
          )}
        </div>

        {/* Settings */}
        {roleplayEnabled && (
          <Card>
            <CardContent className="pt-6">
              <div className="space-y-4">
                <div className="flex items-center justify-between">
                  <div>
                    <Label className="text-sm font-medium">Max Iterations</Label>
                    <p className="text-xs text-muted-foreground">Prevent infinite loops</p>
                  </div>
                  <div className="flex items-center gap-3">
                    <span className="text-sm text-muted-foreground">{maxIterations}</span>
                    <div className="w-32">
                      <Slider
                        value={[maxIterations]}
                        onValueChange={(value) => {
                          onMaxIterationsChange(value[0]);
                          handleInputChange();
                        }}
                        max={10}
                        min={1}
                        step={1}
                      />
                    </div>
                  </div>
                </div>
              </div>
            </CardContent>
          </Card>
        )}

        {/* Preview */}
        {(messageCreatorInstructions || showRoleplayPreview) && firstRow && (
          <Card className="p-4 bg-muted/50">
            <h4 className="font-semibold mb-3 flex items-center gap-2">
              <Sparks className="h-4 w-4" />
              Instructions Preview (Row 1 Data)
            </h4>
            <div className="space-y-4">
              {messageCreatorInstructions && (
                <div>
                  <p className="text-sm font-medium text-muted-foreground mb-1">Writer Instructions:</p>
                  <span className="font-mono bg-background px-2 py-1.5 rounded text-xs block whitespace-pre-wrap border">
                    {creatorPreview}
                  </span>
                </div>
              )}
              {showRoleplayPreview && (
                <div>
                  <p className="text-sm font-medium text-muted-foreground mb-1">Roleplay Instructions:</p>
                  <span className="font-mono bg-background px-2 py-1.5 rounded text-xs block whitespace-pre-wrap border">
                    {roleplayPreview}
                  </span>
                </div>
              )}
            </div>
          </Card>
        )}

      </CardContent>
    </Card>
  );
};
