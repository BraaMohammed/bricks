import { useEffect, useState } from 'react';
import { Database, WarningTriangle } from 'iconoir-react';
import { Label } from '@/components/ui/label';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Card } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { ColumnBadges } from '@/components/FormulaEditor/ColumnBadges';

import { useDataStore } from '@/stores/useDataStore';
import { useProviderModeStore } from '@/stores/editor/useProviderModeStore';
import { useUIStore } from '@/stores/editor/useUIStore';
import { useProviderCapabilities } from '@/hooks/useProviderCapabilities';
import { buildProviderRequest } from '@/lib/providers/providerMode';
import {
  PROVIDER_OPTION_DESCRIPTORS,
  getProviderOptionDescriptor,
  type ProviderFieldDescriptor,
  type ProviderFieldKey,
  type ProviderOption,
} from '@/lib/providers/providerModeFields';

interface ProviderFieldInputProps {
  field: ProviderFieldDescriptor;
  value: string;
  onChange: (value: string) => void;
  onFocus: () => void;
}

const ProviderFieldInput = ({ field, value, onChange, onFocus }: ProviderFieldInputProps) => (
  <div className="space-y-1.5">
    <Label className="text-sm font-medium">{field.label}</Label>
    <Input
      value={value}
      onChange={(e) => onChange(e.target.value)}
      onFocus={onFocus}
      placeholder={field.placeholder}
      className="font-mono text-sm"
    />
    {field.hint && <p className="text-xs text-muted-foreground">{field.hint}</p>}
  </div>
);

export const ProviderModeEditor = () => {
  const { headers, rows } = useDataStore();
  const firstRow = rows && rows.length > 0 ? rows[0] : null;

  const {
    providerOption,
    values,
    setProviderOption,
    setField,
    toConfig,
  } = useProviderModeStore();

  const { capabilities, loading: capabilitiesLoading, error: capabilitiesError } = useProviderCapabilities();
  const { setHasChanges } = useUIStore();

  const descriptor = getProviderOptionDescriptor(providerOption);
  const fields = descriptor.fields;
  const inputFields = fields.filter((field) => field.inputKind === 'input');
  const textareaFields = fields.filter((field) => field.inputKind === 'textarea');

  const [activeField, setActiveField] = useState<ProviderFieldKey>(
    () => fields[0]?.key ?? 'jobTitle',
  );

  useEffect(() => {
    if (!fields.some((field) => field.key === activeField)) {
      setActiveField(fields[0]?.key ?? activeField);
    }
  }, [providerOption, activeField, fields]);

  const handleInputChange = () => {
    setHasChanges(true);
  };

  const handleOptionChange = (value: string) => {
    const nextOption = value as ProviderOption;
    setProviderOption(nextOption);
    setActiveField(getProviderOptionDescriptor(nextOption).fields[0]?.key ?? 'jobTitle');
    handleInputChange();
  };

  const handleFieldChange = (key: ProviderFieldKey, value: string) => {
    setField(key, value);
    handleInputChange();
  };

  const appendPlaceholder = (column: string) => {
    const token = `{${column}}`;
    setField(activeField, `${values[activeField] ?? ''}${token}`);
    handleInputChange();
  };

  const isAvailable = capabilities[descriptor.capabilityKey] === true;
  const activeFieldLabel =
    fields.find((field) => field.key === activeField)?.label ?? fields[0]?.label ?? '';

  const hasAnyInput = fields.some((field) => (values[field.key] ?? '').trim().length > 0);

  let preview: { route: string; body: string } | null = null;
  let previewError: string | null = null;
  if (hasAnyInput) {
    try {
      const request = buildProviderRequest(toConfig(), (firstRow ?? {}) as Record<string, unknown>);
      preview = { route: request.route, body: JSON.stringify(request.body, null, 2) };
    } catch (err) {
      previewError = err instanceof Error ? err.message : String(err);
    }
  }

  return (
    <div className="space-y-5">
      <Card className="p-4 bg-muted/30 border-dashed">
        <div className="flex gap-3 items-start">
          <Database className="h-5 w-5 text-primary mt-0.5 shrink-0" />
          <div className="space-y-1">
            <p className="text-sm font-medium">Provider Mode</p>
            <p className="text-xs text-muted-foreground">
              Call configured data providers row by row using{' '}
              <code className="bg-muted px-1 rounded">{'{ColumnName}'}</code> placeholders.
              Provider API keys are managed on the backend and never exposed to the browser.
            </p>
          </div>
        </div>
      </Card>

      {headers.length > 0 && (
        <div className="space-y-2">
          <ColumnBadges
            headers={headers}
            onColumnClick={appendPlaceholder}
            helpText="Click a column to append its placeholder to the focused field:"
          />
          <div className="flex justify-end">
            <Badge variant="outline" className="text-[11px]">
              Target: {activeFieldLabel}
            </Badge>
          </div>
        </div>
      )}

      <div className="space-y-2">
        <Label htmlFor="provider-option" className="text-sm font-medium">Provider action</Label>
        <div className="flex items-center gap-2">
          <Select value={providerOption} onValueChange={handleOptionChange}>
            <SelectTrigger id="provider-option" className="flex-1">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {PROVIDER_OPTION_DESCRIPTORS.map((option) => (
                <SelectItem key={option.option} value={option.option}>
                  {option.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>

          {capabilitiesLoading ? (
            <Badge variant="secondary" className="shrink-0">Checking…</Badge>
          ) : isAvailable ? (
            <Badge className="shrink-0 bg-green-600 hover:bg-green-600">Available</Badge>
          ) : (
            <Badge variant="destructive" className="shrink-0">Unavailable</Badge>
          )}
        </div>
      </div>

      {!capabilitiesLoading && !isAvailable && (
        <Card className="p-3 border-destructive/40 bg-destructive/5">
          <div className="flex gap-2 items-start">
            <WarningTriangle className="h-4 w-4 text-destructive mt-0.5 shrink-0" />
            <div className="space-y-1">
              <p className="text-xs font-medium">This provider action is currently unavailable</p>
              <p className="text-xs text-muted-foreground">
                The action is disabled or no provider API key is configured on the backend
                {capabilitiesError ? ` (${capabilitiesError})` : ''}. You can still save this formula,
                but executing it will return <span className="font-mono">service_error</span>.
              </p>
            </div>
          </div>
        </Card>
      )}

      <div className={descriptor.gridClassName} key={providerOption}>
        {inputFields.map((field) => (
          <ProviderFieldInput
            key={field.key}
            field={field}
            value={values[field.key] ?? ''}
            onChange={(value) => handleFieldChange(field.key, value)}
            onFocus={() => setActiveField(field.key)}
          />
        ))}
      </div>

      {textareaFields.map((field) => (
        <div key={field.key} className="space-y-1.5">
          <Label className="text-sm font-medium">{field.label}</Label>
          <Textarea
            value={values[field.key] ?? ''}
            onChange={(e) => handleFieldChange(field.key, e.target.value)}
            onFocus={() => setActiveField(field.key)}
            placeholder={field.placeholder}
            className="min-h-[100px] font-mono text-sm resize-y"
          />
          {field.hint && <p className="text-xs text-muted-foreground">{field.hint}</p>}
        </div>
      ))}

      {hasAnyInput && (
        <Card className="p-3 bg-muted/20">
          <p className="text-xs font-medium text-muted-foreground mb-1">Preview (row 1):</p>
          {previewError ? (
            <p className="text-sm text-destructive break-words">{previewError}</p>
          ) : preview ? (
            <div className="space-y-1">
              <p className="text-xs text-muted-foreground">
                POST <span className="font-mono">{preview.route}</span>
              </p>
              <pre className="text-xs font-mono text-foreground/80 whitespace-pre-wrap break-words">
                {preview.body}
              </pre>
            </div>
          ) : null}
        </Card>
      )}
    </div>
  );
};
