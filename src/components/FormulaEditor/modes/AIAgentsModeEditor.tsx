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
import { useOllamaConnection } from '@/hooks/useOllamaConnection';
import { useBackendStatus } from '@/hooks/useBackendStatus';
import { useOpenCodeGoModels } from '@/hooks/useOpenCodeGoModels';
import { isModelListLoading } from '@/lib/providers/modelFallback';
import { useProviderStatus } from '@/hooks/useProviderStatus';
import { getAvailableModels, useAISettingsStore } from '@/stores/useAISettingsStore';
import type { AIProvider } from '@/lib/constants/aiModels';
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

  const {
    models: ollamaModelsRaw,
    connected: ollamaConnected,
    checking: ollamaChecking,
  } = useOllamaConnection();
  const backend = useBackendStatus();
  const creatorGo = useOpenCodeGoModels(creatorProvider === 'opencode-go');
  const roleplayGo = useOpenCodeGoModels(roleplayProvider === 'opencode-go');
  const providerStatusResult = useProviderStatus();
  const providerStatusByProvider = providerStatusResult?.providers ?? {};
  const { setHasChanges } = useUIStore();
  const ollamaModels = ollamaModelsRaw || [];
  const { customProviders } = useAISettingsStore();

  const customCreatorProvider = creatorProvider.startsWith('custom:')
    ? customProviders.find(p => p.id === creatorProvider)
    : undefined;

  const customRoleplayProvider = roleplayProvider.startsWith('custom:')
    ? customProviders.find(p => p.id === roleplayProvider)
    : undefined;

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
    const status = providerStatusByProvider?.[provider];
    if (!status || status.configured !== false) {
      return null;
    }
    const envVar = status.envVar || provider;
    return `Backend isn't configured for this provider yet — set ${envVar} in api/bricks-api/.env.local.`;
  };

  const availableCreatorModels =
    creatorProvider === 'opencode-go'
      ? creatorGo.models
      : getAvailableModels(creatorProvider, ollamaModels, backend.models);
  const availableRoleplayModels =
    roleplayProvider === 'opencode-go'
      ? roleplayGo.models
      : getAvailableModels(roleplayProvider, ollamaModels, backend.models);
  const creatorModelsLoading = isModelListLoading(creatorProvider, {
    backendChecking: backend.checking,
    ollamaChecking,
    goLoading: creatorGo.loading,
    goError: Boolean(creatorGo.error),
  });
  const roleplayModelsLoading = isModelListLoading(roleplayProvider, {
    backendChecking: backend.checking,
    ollamaChecking,
    goLoading: roleplayGo.loading,
    goError: Boolean(roleplayGo.error),
  });

  const creatorModelInfo = availableCreatorModels.find(m => m.id === messageCreatorModel);
  const roleplayModelInfo = availableRoleplayModels.find(m => m.id === leadRoleplayModel);

  const creatorConfigHint = getProviderConfigHint(creatorProvider);
  const roleplayConfigHint = getProviderConfigHint(roleplayProvider);

  const resolvePreview = (text: string) => {
    if (!text || !firstRow) return text;
    return text.replace(/\{([^}]+)\}/g, (match, columnName) => {
      const value = firstRow[columnName.trim()];
      return value ? String(value) : match;
    });
  };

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
                  customProviders={customProviders}
                  onProviderChange={(value: AIProvider) => {
                    onCreatorProviderChange(value);
                    handleInputChange();
                  }}
                  compact={true}
                  allowWriterAgentOnly={true}
                />
                {creatorConfigHint && (
                  <p className="text-xs text-amber-600">{creatorConfigHint}</p>
                )}
              </div>

              <ModelSelector
                provider={creatorProvider}
                customProvider={customCreatorProvider}
                availableModels={availableCreatorModels}
                selectedModel={messageCreatorModel}
                onModelChange={(value) => {
                  onMessageCreatorModelChange(value);
                  handleInputChange();
                }}
                modelsLoading={creatorModelsLoading}
                compact={true}
              />
              {creatorProvider === 'ollama' && !ollamaConnected && (
                <p className="text-xs text-red-500">Ollama not running</p>
              )}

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
                    customProviders={customProviders}
                    onProviderChange={(value: AIProvider) => {
                      onRoleplayProviderChange(value);
                      handleInputChange();
                    }}
                    compact={true}
                    allowWriterAgentOnly={true}
                  />
                  {roleplayConfigHint && (
                    <p className="text-xs text-amber-600">{roleplayConfigHint}</p>
                  )}
                </div>

                <ModelSelector
                  provider={roleplayProvider}
                  customProvider={customRoleplayProvider}
                  availableModels={availableRoleplayModels}
                  selectedModel={leadRoleplayModel}
                  onModelChange={(value) => {
                    onLeadRoleplayModelChange(value);
                    handleInputChange();
                  }}
                  modelsLoading={roleplayModelsLoading}
                  compact={true}
                />
                {roleplayProvider === 'ollama' && !ollamaConnected && (
                  <p className="text-xs text-red-500">Ollama not running</p>
                )}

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
