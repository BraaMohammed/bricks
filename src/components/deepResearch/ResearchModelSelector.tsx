import { useMemo } from 'react';
import { Refresh } from 'iconoir-react';
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { useBackendStatus } from '@/hooks/useBackendStatus';
import { RetryNotice } from '@/components/deepResearch/RetryNotice';
import { useOpenCodeGoModels } from '@/hooks/useOpenCodeGoModels';
import { useStaleModelFallback } from '@/hooks/useStaleModelFallback';
import { isModelListLoading } from '@/lib/providers/modelFallback';
import { useDeepResearchStore } from '@/stores/useDeepResearchStore';
import {
  DEFAULT_OPENCODE_GO_MODEL,
  waterfallModels,
  type ModelDefinition,
} from '@/lib/constants/aiModels';
import { isOpenCodeGoModel, stripOpenCodeGoPrefix } from '@/lib/providers/opencodeGo';

const GO_LABELS: Record<string, string> = {
  contributor: 'Trains on data',
  free: 'Free',
  'region-limited': 'Region-limited',
  preview: 'Preview',
};

const toFriendlyName = (id: string): string =>
  stripOpenCodeGoPrefix(id)
    .replace(/[-_.]+/g, ' ')
    .split(' ')
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');

const GoLabels = ({ labels }: { labels?: string[] }) => {
  if (!labels || labels.length === 0) return null;
  return (
    <>
      {labels.map((label) => (
        <span
          key={label}
          className="rounded-full border border-border px-1.5 py-0.5 font-mono text-[9px] uppercase tracking-[0.08em] text-muted-foreground"
        >
          {GO_LABELS[label] ?? label}
        </span>
      ))}
    </>
  );
};

interface ResearchModelSelectorProps {
  variant?: 'card' | 'composer';
}

export const ResearchModelSelector = ({ variant = 'card' }: ResearchModelSelectorProps) => {
  const model = useDeepResearchStore((s) => s.model);
  const setModel = useDeepResearchStore((s) => s.setModel);
  const { models: backendModels, checking: backendChecking } = useBackendStatus();
  const {
    models: goModels,
    configured,
    loading: goLoading,
    error: goError,
    refresh: refreshGoModels,
  } = useOpenCodeGoModels();

  const freeModels = useMemo<ModelDefinition[]>(() => {
    const source = backendModels.length > 0 ? backendModels : waterfallModels;
    const staticById = new Map(waterfallModels.map((entry) => [entry.id, entry]));
    return source
      .filter((entry) => !isOpenCodeGoModel(entry.id))
      .map((entry) => {
        const known = staticById.get(entry.id);
        return known ? { ...entry, name: known.name } : entry;
      });
  }, [backendModels]);

  const selectedInGoList = isOpenCodeGoModel(model);
  useStaleModelFallback({
    provider: selectedInGoList ? 'opencode-go' : 'waterfall',
    selectedModel: model,
    models: selectedInGoList ? goModels : freeModels,
    loading: isModelListLoading(selectedInGoList ? 'opencode-go' : 'waterfall', {
      backendChecking,
      goLoading,
      goError: Boolean(goError),
    }),
    preferredDefault: selectedInGoList ? DEFAULT_OPENCODE_GO_MODEL : undefined,
    onModelChange: setModel,
  });

  const selectedInFree = freeModels.some((entry) => entry.id === model);
  const selectedInGo = goModels.some((entry) => entry.id === model);
  const missingSelected =
    !selectedInFree && !selectedInGo
      ? {
          id: model,
          name: toFriendlyName(model) || model,
          supportsThinking: false,
          cost: isOpenCodeGoModel(model) ? 'Go plan' : 'Free',
        }
      : null;
  const missingFree = missingSelected && !isOpenCodeGoModel(missingSelected.id) ? missingSelected : null;
  const missingGo = missingSelected && isOpenCodeGoModel(missingSelected.id) ? missingSelected : null;

  const selectedName =
    freeModels.find((entry) => entry.id === model)?.name ??
    goModels.find((entry) => entry.id === model)?.name ??
    missingSelected?.name ??
    model;

  const retryNoticeClassName =
    variant === 'composer'
      ? 'w-56 text-left font-mono text-[9px] leading-snug text-destructive/90 hover:text-destructive'
      : 'mt-2 text-left font-mono text-[9px] text-destructive/90 hover:text-destructive';
  const retryNotice = goError && !goLoading ? (
    <RetryNotice
      onClick={() => void refreshGoModels()}
      className={retryNoticeClassName}
    >
      Could not refresh OpenCode Go models — retry
    </RetryNotice>
  ) : null;

  const selectContent = (
    <SelectContent>
      <SelectGroup>
        <SelectLabel className="pl-2 font-mono text-[9px] uppercase tracking-[0.18em] text-muted-foreground">
          Free — Bricks Gateway
        </SelectLabel>
        {missingFree && (
          <SelectItem value={missingFree.id}>
            <span className="flex items-center gap-1.5">{missingFree.name}</span>
          </SelectItem>
        )}
        {freeModels.map((entry) => (
          <SelectItem
            key={entry.id}
            value={entry.id}
            data-model-id={entry.id}
            data-model-state="available"
          >
            <span className="flex items-center gap-1.5">{entry.name}</span>
          </SelectItem>
        ))}
      </SelectGroup>
      <SelectSeparator />
      <SelectGroup>
        <SelectLabel className="pl-2 font-mono text-[9px] uppercase tracking-[0.18em] text-muted-foreground">
          OpenCode Go — Paid
        </SelectLabel>
        {missingGo && (
          <SelectItem value={missingGo.id}>
            <span className="flex flex-wrap items-center gap-1.5">{missingGo.name}</span>
          </SelectItem>
        )}
        {goModels.map((entry) => (
          <SelectItem
            key={entry.id}
            value={entry.id}
            disabled={configured === false}
            data-model-id={entry.id}
            data-model-state={configured === false ? 'disabled-no-key' : 'available'}
          >
            <div className="flex flex-wrap items-center gap-1.5">
              <span>{entry.name}</span>
              <GoLabels labels={entry.labels} />
            </div>
          </SelectItem>
        ))}
      </SelectGroup>
    </SelectContent>
  );

  if (variant === 'composer') {
    return (
      <div className="flex min-w-0 flex-col gap-1">
        <Select value={model} onValueChange={setModel}>
          <SelectTrigger
            id="research-model"
            aria-label="Research model"
            className="h-9 w-56 rounded-md border-border bg-background font-mono text-[11px]"
          >
            <SelectValue placeholder="Select a research model">
              <span className="block truncate">{selectedName}</span>
            </SelectValue>
          </SelectTrigger>
          {selectContent}
        </Select>
        {configured === false && !goLoading && (
          <p className="w-56 font-mono text-[9px] leading-snug text-muted-foreground/70">
            Set <code className="font-mono">OPENCODE_GO_API_KEY</code> on the backend to enable
            paid models
          </p>
        )}
        {retryNotice}
      </div>
    );
  }

  return (
    <div className="rounded-xl border border-border bg-card/60 p-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <p className="font-mono text-[10px] uppercase tracking-[0.2em] text-muted-foreground">
            {'// research model'}
          </p>
          <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
            Runs the Orchestrator chat and every Search Sub-Agent in this Deep Research Run.
          </p>
        </div>

        <Select value={model} onValueChange={setModel}>
          <SelectTrigger
            id="research-model"
            className="h-9 w-full rounded-md border-border bg-background font-mono text-[11px] sm:w-[320px]"
          >
            <SelectValue placeholder="Select a research model">
              <span className="block truncate">{selectedName}</span>
            </SelectValue>
          </SelectTrigger>
          {selectContent}
        </Select>
      </div>

      {goLoading && (
        <p className="mt-2 flex items-center gap-1.5 font-mono text-[9px] uppercase tracking-[0.14em] text-muted-foreground">
          <Refresh className="animate-spin text-[11px]" />
          Loading OpenCode Go models…
        </p>
      )}
      {!goLoading && configured === false && (
        <p className="mt-2 text-[11px] leading-relaxed text-muted-foreground">
          Set <code className="font-mono text-[10px]">OPENCODE_GO_API_KEY</code> on the backend to
          enable paid models.
        </p>
      )}
      {retryNotice}
    </div>
  );
};
