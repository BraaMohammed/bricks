/**
 * FormulaEditor Component (Refactored Orchestrator)
 * 
 * Main orchestrator component that coordinates all formula editing modes.
 * This component is intentionally kept small (~300 lines) by delegating
 * to specialized sub-components and custom hooks.
 * 
 * Architecture:
 * - Custom Hooks: Handle state management and business logic
 * - Sub-Components: Handle UI rendering for each mode
 * - This File: Orchestrates everything and manages data flow
 */

import { useState, useEffect, useRef } from 'react';
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetDescription } from '@/components/ui/sheet';
import { Tabs, TabsContent, TabsList } from '@/components/ui/tabs';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { toast } from '@/hooks/use-toast';

// Stores
import { useDataStore } from '@/stores/useDataStore';
import { useUIStore } from '@/stores/editor/useUIStore';
import { useAIModeStore } from '@/stores/editor/useAIModeStore';
import { useFirecrawlStore } from '@/stores/editor/useFirecrawlStore';
import { useAIAgentsStore } from '@/stores/editor/useAIAgentsStore';
import { usePuppeteerStore } from '@/stores/editor/usePuppeteerStore';
import { useAgentStore } from '@/stores/editor/useAgentStore';
import { useEmailFinderStore } from '@/stores/editor/useEmailFinderStore';
import { useProviderModeStore } from '@/stores/editor/useProviderModeStore';
import { decodeAIAgentsFormula } from '@/lib/aiAgents';

// Custom Hooks
import { useAISettings } from '@/hooks/useAISettings';
import { useOllamaConnection } from '@/hooks/useOllamaConnection';
import { useFormulaGeneration } from '@/hooks/useFormulaGeneration';
import { useSavedFormulas } from '@/hooks/useSavedFormulas';
import { useFormulaMode } from '@/hooks/useFormulaMode';

// Sub-Components
import { ModeSelector } from '@/components/FormulaEditor/ModeSelector';
import { CodeModeEditor } from '@/components/FormulaEditor/modes/CodeModeEditor';
import { AIModeEditor } from '@/components/FormulaEditor/modes/AIModeEditor';
import { FirecrawlModeEditor } from '@/components/FormulaEditor/modes/FirecrawlModeEditor';
import { AIAgentsModeEditor } from '@/components/FormulaEditor/modes/AIAgentsModeEditor';
import { PuppeteerModeEditor } from '@/components/FormulaEditor/modes/PuppeteerModeEditor';
import { AgentModeEditor } from '@/components/FormulaEditor/modes/AgentModeEditor';
import { EmailFinderModeEditor } from '@/components/FormulaEditor/modes/EmailFinderModeEditor';
import { ProviderModeEditor } from '@/components/FormulaEditor/modes/ProviderModeEditor';
import { SlashMenu } from '@/components/SlashMenu';

// Utilities
import { validateFormula } from '@/components/FormulaValidator';
import { AIProvider } from '@/lib/constants/aiModels';
import type { FormulaMode } from '@/lib/constants/formulaModes';
import { encodeAgentFormula, decodeAgentFormula } from '@/lib/agents/agentFormula';
import { encodeEmailFinderFormula, decodeEmailFinderFormula } from '@/lib/agents/emailFinderFormula';
import { encodeProviderFormula, decodeProviderFormula, validateProviderConfig } from '@/lib/providers/providerMode';

// Extend window interface for Puppeteer logging
declare global {
  interface Window {
    updatePuppeteerLog?: (message: string) => void;
    setPuppeteerLastResult?: (result: { type: 'success' | 'error', message: string }) => void;
  }
}

interface FormulaEditorProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export const FormulaEditor = ({ open, onOpenChange }: FormulaEditorProps) => {
  // ============================================================
  // STORE & DATA ACCESS
  // ============================================================
  const { activeColumn, getFormula, setFormula, removeColumn, headers, rows } = useDataStore();

  // ============================================================
  // CUSTOM HOOKS - Business Logic & State Management
  // ============================================================
  const ollamaConnection = useOllamaConnection();
  const aiSettings = useAISettings(ollamaConnection.models);
  const formulaModeHook = useFormulaMode('code');
  const savedFormulasHook = useSavedFormulas();
  const formulaGenerators = useFormulaGeneration();

  // ============================================================
  // LOCAL COMPONENT STATE - UI State Only
  // ============================================================
  const [formula, setFormulaText] = useState('');
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const { hasChanges, setHasChanges, showSlashMenu, slashMenuPosition, showRemoveDialog, formulaName, showAdvancedSettings, setShowSlashMenu, setSlashMenuPosition, setShowRemoveDialog, setFormulaName, setShowAdvancedSettings } = useUIStore();

  // Mode-specific state (AI mode)
  const { aiPrompt, aiMessage, setAiPrompt, setAiMessage } = useAIModeStore();

  // Mode-specific state (Firecrawl mode)
  const { firecrawlUrl, setFirecrawlUrl } = useFirecrawlStore();

  // Mode-specific state (AI Agents mode)
  const {
    creatorProvider,
    roleplayProvider,
    messageCreatorModel,
    leadRoleplayModel,
    messageCreatorThinking,
    leadRoleplayThinking,
    messageCreatorInstructions,
    leadRoleplayInstructions,
    maxIterations,
    roleplayEnabled,
    roleplayPromptEnabled,
    setCreatorProvider,
    setRoleplayProvider,
    setMessageCreatorModel,
    setLeadRoleplayModel,
    setMessageCreatorThinking,
    setLeadRoleplayThinking,
    setMessageCreatorInstructions,
    setLeadRoleplayInstructions,
    setMaxIterations,
    setRoleplayEnabled,
    setRoleplayPromptEnabled,
  } = useAIAgentsStore();

  // Mode-specific state (Puppeteer mode)
  const { puppeteerCode, puppeteerTimeout, puppeteerHeadless, puppeteerExecutionLog, puppeteerLastResult, setPuppeteerCode, setPuppeteerTimeout, setPuppeteerHeadless, setPuppeteerExecutionLog, setPuppeteerLastResult } = usePuppeteerStore();

  // Mode-specific state (Agent mode)
  const { agentProvider, agentModel, agentMaxSteps, agentTemperature, agentThinkingMode, agentInstruction, setAgentProvider, setAgentModel, setAgentMaxSteps, setAgentTemperature, setAgentThinkingMode, setAgentInstruction } = useAgentStore();

  // Mode-specific state (Email Finder mode)
  const { emailProvider, emailModel, emailMaxSteps, emailTemperature, emailThinkingMode, emailContext, setEmailProvider, setEmailModel, setEmailMaxSteps, setEmailTemperature, setEmailThinkingMode, setEmailContext } = useEmailFinderStore();

  // Mode-specific state (Provider mode)
  const { resetFromConfig: resetProviderFromConfig, toConfig: getProviderConfig } = useProviderModeStore();

  // ============================================================
  // COMPUTED VALUES
  // ============================================================
  const firstRow = rows && rows.length > 0 ? rows[0] : null;

  // ============================================================
  // EFFECTS
  // ============================================================

  // Initialize Ollama connection on mount so Ollama models are available 
  // across all modes (AI Agents, AI Web Research Agent, etc.)
  useEffect(() => {
    ollamaConnection.checkConnection();
  }, [ollamaConnection.checkConnection]);

  // Expose Puppeteer logging functions to window
  useEffect(() => {
    if (typeof window !== 'undefined') {
      window.updatePuppeteerLog = (message: string) => {
        const timestamp = new Date().toLocaleTimeString();
        setPuppeteerExecutionLog(prev => [...prev, `${timestamp}: ${message}`]);
      };
      window.setPuppeteerLastResult = (result: { type: 'success' | 'error', message: string }) => {
        setPuppeteerLastResult(result);
      };
    }

    return () => {
      if (typeof window !== 'undefined') {
        delete window.updatePuppeteerLog;
        delete window.setPuppeteerLastResult;
      }
    };
  }, []);

  // Load existing formula when column changes
  useEffect(() => {
    if (activeColumn) {
      const existingFormula = getFormula(activeColumn);
      setFormulaText(existingFormula);
      setHasChanges(false);

      // Detect mode from formula
      const detectedMode = formulaModeHook.detectModeFromFormula(existingFormula);
      formulaModeHook.setMode(detectedMode);

      // Parse agent config if in agent mode
      if (detectedMode === 'agent') {
        const agentConfig = decodeAgentFormula(existingFormula);
        if (agentConfig) {
          setAgentProvider(agentConfig.provider as AIProvider);
          setAgentModel(agentConfig.model);
          setAgentMaxSteps(agentConfig.maxSteps);
          if (agentConfig.temperature !== undefined) setAgentTemperature(agentConfig.temperature);
          if (agentConfig.thinkingMode !== undefined) setAgentThinkingMode(agentConfig.thinkingMode);
          setAgentInstruction(agentConfig.instruction);
        }
      }

      // Parse email finder config
      if (detectedMode === 'email-finder') {
        const emailConfig = decodeEmailFinderFormula(existingFormula);
        if (emailConfig) {
          setEmailProvider(emailConfig.provider as AIProvider);
          setEmailModel(emailConfig.model);
          setEmailMaxSteps(emailConfig.maxSteps);
          if (emailConfig.temperature !== undefined) setEmailTemperature(emailConfig.temperature);
          setEmailContext(emailConfig.context);
        }
      }

      // Parse provider mode config
      if (detectedMode === 'provider') {
        resetProviderFromConfig(decodeProviderFormula(existingFormula));
      }

      // Parse AI Writer Agent config (including legacy runAIAgents formulas)
      if (detectedMode === 'ai-agents') {
        const agentsConfig = decodeAIAgentsFormula(existingFormula);
        if (agentsConfig) {
          setCreatorProvider(agentsConfig.creatorProvider as AIProvider);
          setRoleplayProvider(agentsConfig.roleplayProvider as AIProvider);
          setMessageCreatorModel(agentsConfig.messageCreatorModel);
          setLeadRoleplayModel(agentsConfig.leadRoleplayModel);
          setMessageCreatorThinking(agentsConfig.messageCreatorThinking);
          setLeadRoleplayThinking(agentsConfig.leadRoleplayThinking);
          setMessageCreatorInstructions(agentsConfig.messageCreatorInstructions);
          setLeadRoleplayInstructions(agentsConfig.leadRoleplayInstructions);
          setMaxIterations(agentsConfig.maxIterations);
          setRoleplayEnabled(agentsConfig.roleplayEnabled !== false);
          setRoleplayPromptEnabled(
            typeof agentsConfig.roleplayPromptEnabled === 'boolean'
              ? agentsConfig.roleplayPromptEnabled
              : Boolean(agentsConfig.leadRoleplayInstructions?.trim())
          );
        }
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeColumn]);

  // ============================================================
  // HELPER FUNCTIONS
  // ============================================================

  const handleAIInputChange = () => {
    setHasChanges(true);
  };

  const handleSlashMenuTrigger = (position: { top: number, left: number }) => {
    setSlashMenuPosition(position);
    setShowSlashMenu(true);
  };

  // ============================================================
  // MAIN SAVE HANDLER - Orchestrates formula generation
  // ============================================================

  const handleSave = () => {
    if (!activeColumn) return;

    let finalFormula = '';
    const mode = formulaModeHook.mode;

    try {
      switch (mode) {
        case 'code': {
          // Validate formula syntax
          const validation = validateFormula(formula, headers);
          if (!validation.isValid) {
            toast({
              title: "Validation Error",
              description: "Please fix the formula errors before saving.",
              variant: "destructive",
            });
            return;
          }
          finalFormula = formula;
          break;
        }

        case 'ai': {
          // Validate AI inputs
          if (!aiPrompt.trim()) {
            toast({
              title: "Validation Error",
              description: "Please enter a prompt for the AI.",
              variant: "destructive",
            });
            return;
          }

          // Generate AI formula using the hook
          finalFormula = formulaGenerators.generateAIFormula({
            prompt: aiPrompt,
            message: aiMessage,
            model: aiSettings.model,
            provider: aiSettings.aiProvider,
            temperature: aiSettings.temperature,
            maxTokens: aiSettings.maxTokens,
            topK: aiSettings.topK,
            thinkingMode: aiSettings.thinkingMode,
            ollamaBaseUrl: aiSettings.ollamaBaseUrl
          });
          break;
        }

        case 'firecrawl': {
          // Validate Firecrawl inputs
          if (!firecrawlUrl.trim()) {
            toast({
              title: "Validation Error",
              description: "Please enter a URL template for Firecrawl.",
              variant: "destructive",
            });
            return;
          }

          finalFormula = formulaGenerators.generateFirecrawlFormula(firecrawlUrl);
          break;
        }

        case 'ai-agents': {
          // Validate AI Writer Agent inputs
          if (!messageCreatorInstructions || !messageCreatorInstructions.trim()) {
            toast({
              title: "Validation Error",
              description: "Please enter instructions for the Writer Agent.",
              variant: "destructive",
            });
            return;
          }

          finalFormula = formulaGenerators.generateAIAgentsFormula({
            creatorProvider,
            roleplayProvider,
            messageCreatorModel,
            leadRoleplayModel,
            messageCreatorThinking,
            leadRoleplayThinking,
            messageCreatorInstructions,
            leadRoleplayInstructions: roleplayEnabled && roleplayPromptEnabled ? leadRoleplayInstructions : '',
            maxIterations,
            roleplayEnabled,
            roleplayPromptEnabled
          });
          break;
        }

        case 'puppeteer': {
          finalFormula = formulaGenerators.generatePuppeteerFormula({
            code: puppeteerCode,
            timeout: puppeteerTimeout,
            headless: puppeteerHeadless
          });
          break;
        }

        case 'agent': {
          if (!agentInstruction.trim()) {
            toast({
              title: 'Validation Error',
              description: 'Please enter a research instruction for the AI Agent.',
              variant: 'destructive',
            });
            return;
          }
          finalFormula = encodeAgentFormula({
            provider: agentProvider,
            model: agentModel,
            maxSteps: agentMaxSteps,
            temperature: agentTemperature,
            thinkingMode: agentThinkingMode,
            instruction: agentInstruction,
          });
          break;
        }

        case 'email-finder': {
          if (!emailContext.trim()) {
            toast({
              title: 'Validation Error',
              description: 'Please enter lead context for the Email Finder.',
              variant: 'destructive',
            });
            return;
          }
          finalFormula = encodeEmailFinderFormula({
            provider: emailProvider,
            model: emailModel,
            maxSteps: emailMaxSteps,
            temperature: emailTemperature,
            context: emailContext,
          });
          break;
        }

        case 'provider': {
          const providerConfig = getProviderConfig();
          const validationError = validateProviderConfig(providerConfig);
          if (validationError) {
            toast({
              title: 'Validation Error',
              description: validationError,
              variant: 'destructive',
            });
            return;
          }
          finalFormula = encodeProviderFormula(providerConfig);
          break;
        }

        default:
          console.error('Unknown mode:', mode);
          return;
      }

      // Save the formula
      setFormula(activeColumn, finalFormula);
      onOpenChange(false);

      toast({
        title: "Formula Saved",
        description: `Formula for "${activeColumn}" has been saved.`,
      });

    } catch (error) {
      console.error('Error saving formula:', error);
      toast({
        title: "Error",
        description: error instanceof Error ? error.message : "Failed to save formula",
        variant: "destructive",
      });
    }
  };

  const handleRemoveColumn = () => {
    if (activeColumn) {
      removeColumn(activeColumn);
      setShowRemoveDialog(false);
      onOpenChange(false);
      toast({
        title: "Column Removed",
        description: `Column "${activeColumn}" has been removed.`,
      });
    }
  };

  // ============================================================
  // JSX RENDER - Clean orchestration of sub-components
  // ============================================================

  return (
    <>
      <Sheet open={open} onOpenChange={onOpenChange}>
        <SheetContent className="w-full sm:max-w-[800px] overflow-y-auto">
          <SheetHeader>
            <SheetTitle>Edit Formula: {activeColumn}</SheetTitle>
            <SheetDescription>
              Write JavaScript formulas, use AI to generate content, or automate with Puppeteer
            </SheetDescription>
          </SheetHeader>

          <div className="mt-6">
            <Tabs value={formulaModeHook.mode} onValueChange={(value) => formulaModeHook.setMode(value as FormulaMode)}>
              <ModeSelector
                mode={formulaModeHook.mode}
                onModeChange={(mode) => formulaModeHook.setMode(mode)}
              />

              <TabsContent value="code" className="space-y-4">
                <CodeModeEditor
                  formula={formula}
                  headers={headers}
                  savedFormulas={savedFormulasHook.savedFormulas}
                  formulaName={formulaName}
                  onFormulaChange={(value) => {
                    setFormulaText(value);
                    setHasChanges(true);
                  }}
                  onFormulaNameChange={setFormulaName}
                  onSaveFormula={() => {
                    savedFormulasHook.saveFormula(formulaName, formula);
                    setFormulaName('');
                  }}
                  onLoadFormula={(savedFormula) => {
                    setFormulaText(savedFormula.code);
                    setHasChanges(true);
                  }}
                  onDeleteFormula={savedFormulasHook.deleteFormula}
                  onClearFormula={() => {
                    setFormulaText('');
                    setFormulaName('');
                    setHasChanges(true);
                  }}
                  onSlashMenuTrigger={handleSlashMenuTrigger}
                />
              </TabsContent>

              <TabsContent value="ai" className="space-y-4">
                <AIModeEditor />
              </TabsContent>

              <TabsContent value="firecrawl" className="space-y-4">
                <FirecrawlModeEditor />
              </TabsContent>

              <TabsContent value="ai-agents" className="space-y-4">
                <AIAgentsModeEditor />
              </TabsContent>

              <TabsContent value="puppeteer" className="space-y-4">
                <PuppeteerModeEditor />
              </TabsContent>

              <TabsContent value="agent" className="space-y-4">
                <AgentModeEditor />
              </TabsContent>

              <TabsContent value="email-finder" className="space-y-4">
                <EmailFinderModeEditor />
              </TabsContent>

              <TabsContent value="provider" className="space-y-4">
                <ProviderModeEditor />
              </TabsContent>
            </Tabs>

            {/* Footer Actions */}
            <div className="flex justify-between items-center mt-6 pt-4 border-t">
              <Button
                variant="destructive"
                onClick={() => setShowRemoveDialog(true)}
              >
                Remove Column
              </Button>

              <div className="flex gap-2">
                <Button variant="outline" onClick={() => onOpenChange(false)}>
                  Cancel
                </Button>
                <Button onClick={handleSave} disabled={!hasChanges && formulaModeHook.mode === 'code'}>
                  Save Formula
                </Button>
              </div>
            </div>
          </div>
        </SheetContent>
      </Sheet>

      {/* Slash Menu for Code Mode */}
      <SlashMenu
        isVisible={showSlashMenu}
        position={slashMenuPosition}
        onClose={() => setShowSlashMenu(false)}
        onSelect={(value) => {
          if (textareaRef.current) {
            const start = textareaRef.current.selectionStart;
            const newFormula = formula.substring(0, start - 1) + value + formula.substring(start);
            setFormulaText(newFormula);
            setHasChanges(true);
          }
          setShowSlashMenu(false);
        }}
        availableColumns={headers}
      />

      {/* Remove Column Confirmation Dialog */}
      <AlertDialog open={showRemoveDialog} onOpenChange={setShowRemoveDialog}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove Column?</AlertDialogTitle>
            <AlertDialogDescription>
              Are you sure you want to remove the column "{activeColumn}"? This action cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={handleRemoveColumn}>
              Remove
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
};
