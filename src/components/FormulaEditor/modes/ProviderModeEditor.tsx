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
import { buildProviderRequest, type ProviderOption } from '@/lib/providers/providerMode';

type CapabilityKey = 'findPeople' | 'findEmail' | 'findPhone' | 'verifyEmail';

const OPTION_META: Array<{
  value: ProviderOption;
  label: string;
  capabilityKey: CapabilityKey;
}> = [
  { value: 'find-people', label: 'Find People', capabilityKey: 'findPeople' },
  { value: 'find-email', label: 'Find Email', capabilityKey: 'findEmail' },
  { value: 'find-phone', label: 'Find Phone Number', capabilityKey: 'findPhone' },
  { value: 'verify-email', label: 'Verify Email', capabilityKey: 'verifyEmail' },
];

type TemplateField =
  | 'jobTitle'
  | 'company'
  | 'companyDomain'
  | 'companyLinkedinId'
  | 'location'
  | 'keyword'
  | 'advancedQuery'
  | 'firstname'
  | 'lastname'
  | 'domainOrCompany'
  | 'lookup'
  | 'verifyEmail';

const FIELD_LABELS: Record<TemplateField, string> = {
  jobTitle: 'Job title',
  company: 'Company',
  companyDomain: 'Company domain',
  companyLinkedinId: 'Company LinkedIn / ID',
  location: 'Location',
  keyword: 'Keyword',
  advancedQuery: 'Advanced Query JSON',
  firstname: 'First name',
  lastname: 'Last name',
  domainOrCompany: 'Domain or company',
  lookup: 'Email or profile URL',
  verifyEmail: 'Email',
};

function fieldsForOption(option: ProviderOption): TemplateField[] {
  switch (option) {
    case 'find-email':
      return ['firstname', 'lastname', 'domainOrCompany'];
    case 'find-phone':
      return ['lookup'];
    case 'verify-email':
      return ['verifyEmail'];
    case 'find-people':
    default:
      return [
        'jobTitle',
        'company',
        'companyDomain',
        'companyLinkedinId',
        'location',
        'keyword',
        'advancedQuery',
      ];
  }
}

interface TemplateFieldInputProps {
  label: string;
  value: string;
  onChange: (value: string) => void;
  onFocus: () => void;
  placeholder?: string;
  hint?: string;
}

const TemplateFieldInput = ({
  label,
  value,
  onChange,
  onFocus,
  placeholder,
  hint,
}: TemplateFieldInputProps) => (
  <div className="space-y-1.5">
    <Label className="text-sm font-medium">{label}</Label>
    <Input
      value={value}
      onChange={(e) => onChange(e.target.value)}
      onFocus={onFocus}
      placeholder={placeholder}
      className="font-mono text-sm"
    />
    {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
  </div>
);

export const ProviderModeEditor = () => {
  const { headers, rows } = useDataStore();
  const firstRow = rows && rows.length > 0 ? rows[0] : null;

  const {
    providerOption,
    jobTitle,
    company,
    companyDomain,
    companyLinkedinId,
    location,
    keyword,
    advancedQuery,
    firstname,
    lastname,
    domainOrCompany,
    lookup,
    verifyEmail,
    setProviderOption,
    setJobTitle,
    setCompany,
    setCompanyDomain,
    setCompanyLinkedinId,
    setLocation,
    setKeyword,
    setAdvancedQuery,
    setFirstname,
    setLastname,
    setDomainOrCompany,
    setLookup,
    setVerifyEmail,
    toConfig,
  } = useProviderModeStore();

  const { capabilities, loading: capabilitiesLoading, error: capabilitiesError } = useProviderCapabilities();
  const { setHasChanges } = useUIStore();

  const [activeField, setActiveField] = useState<TemplateField>(() => fieldsForOption(providerOption)[0]);

  useEffect(() => {
    const fields = fieldsForOption(providerOption);
    if (!fields.includes(activeField)) {
      setActiveField(fields[0]);
    }
  }, [providerOption, activeField]);

  const handleInputChange = () => {
    setHasChanges(true);
  };

  const handleOptionChange = (value: string) => {
    const nextOption = value as ProviderOption;
    setProviderOption(nextOption);
    setActiveField(fieldsForOption(nextOption)[0]);
    handleInputChange();
  };

  const appendPlaceholder = (column: string) => {
    const token = `{${column}}`;
    const append = (current: string, setter: (value: string) => void) => {
      setter(current + token);
      handleInputChange();
    };

    switch (activeField) {
      case 'jobTitle':
        append(jobTitle, setJobTitle);
        break;
      case 'company':
        append(company, setCompany);
        break;
      case 'companyDomain':
        append(companyDomain, setCompanyDomain);
        break;
      case 'companyLinkedinId':
        append(companyLinkedinId, setCompanyLinkedinId);
        break;
      case 'location':
        append(location, setLocation);
        break;
      case 'keyword':
        append(keyword, setKeyword);
        break;
      case 'advancedQuery':
        append(advancedQuery, setAdvancedQuery);
        break;
      case 'firstname':
        append(firstname, setFirstname);
        break;
      case 'lastname':
        append(lastname, setLastname);
        break;
      case 'domainOrCompany':
        append(domainOrCompany, setDomainOrCompany);
        break;
      case 'lookup':
        append(lookup, setLookup);
        break;
      case 'verifyEmail':
        append(verifyEmail, setVerifyEmail);
        break;
    }
  };

  const currentMeta = OPTION_META.find((option) => option.value === providerOption) ?? OPTION_META[0];
  const isAvailable = capabilities[currentMeta.capabilityKey] === true;

  const hasAnyInput = (() => {
    switch (providerOption) {
      case 'find-people':
        return [
          jobTitle,
          company,
          companyDomain,
          companyLinkedinId,
          location,
          keyword,
          advancedQuery,
        ].some((value) => value.trim().length > 0);
      case 'find-email':
        return [firstname, lastname, domainOrCompany].some((value) => value.trim().length > 0);
      case 'find-phone':
        return lookup.trim().length > 0;
      case 'verify-email':
        return verifyEmail.trim().length > 0;
    }
  })();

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
              Target: {FIELD_LABELS[activeField]}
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
              {OPTION_META.map((option) => (
                <SelectItem key={option.value} value={option.value}>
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

      {providerOption === 'find-people' && (
        <>
          <div className="grid grid-cols-2 gap-4">
            <TemplateFieldInput
              label="Job title"
              value={jobTitle}
              onChange={(value) => { setJobTitle(value); handleInputChange(); }}
              onFocus={() => setActiveField('jobTitle')}
              placeholder="{Job Title}"
              hint="Maps to the currentJobTitle include filter."
            />
            <TemplateFieldInput
              label="Company"
              value={company}
              onChange={(value) => { setCompany(value); handleInputChange(); }}
              onFocus={() => setActiveField('company')}
              placeholder="{Company}"
              hint="Maps to the currentCompanyName include filter."
            />
            <TemplateFieldInput
              label="Company domain"
              value={companyDomain}
              onChange={(value) => { setCompanyDomain(value); handleInputChange(); }}
              onFocus={() => setActiveField('companyDomain')}
              placeholder="{Company Domain}"
              hint="Maps to the currentCompanyWebsite include filter."
            />
            <TemplateFieldInput
              label="Company LinkedIn / ID"
              value={companyLinkedinId}
              onChange={(value) => { setCompanyLinkedinId(value); handleInputChange(); }}
              onFocus={() => setActiveField('companyLinkedinId')}
              placeholder="{Company LinkedIn}"
              hint="Maps to the currentCompanyId include filter. Icypeas accepts a company website/domain, LinkedIn company URL, URN, or vanity name — pass through as-is; no regex needed."
            />
            <TemplateFieldInput
              label="Location"
              value={location}
              onChange={(value) => { setLocation(value); handleInputChange(); }}
              onFocus={() => setActiveField('location')}
              placeholder="{Location}"
              hint="Maps to the location include filter."
            />
            <TemplateFieldInput
              label="Keyword"
              value={keyword}
              onChange={(value) => { setKeyword(value); handleInputChange(); }}
              onFocus={() => setActiveField('keyword')}
              placeholder="{Keyword}"
              hint="Maps to the keyword include filter."
            />
          </div>

          <div className="space-y-1.5">
            <Label className="text-sm font-medium">Advanced Query JSON</Label>
            <Textarea
              value={advancedQuery}
              onChange={(e) => { setAdvancedQuery(e.target.value); handleInputChange(); }}
              onFocus={() => setActiveField('advancedQuery')}
              placeholder={'{"currentCompany.headcount":{"<=":50}}'}
              className="min-h-[100px] font-mono text-sm resize-y"
            />
            <p className="text-xs text-muted-foreground">
              Simple fields above are include filters. Advanced JSON accepts the full Icypeas filter schema
              and is merged with simple fields. Use{' '}
              <code className="bg-muted px-1 rounded">{'{ColumnName}'}</code> placeholders inside string values.
              Leave blank to use simple fields only.
            </p>
          </div>
        </>
      )}

      {providerOption === 'find-email' && (
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <TemplateFieldInput
            label="First name"
            value={firstname}
            onChange={(value) => { setFirstname(value); handleInputChange(); }}
            onFocus={() => setActiveField('firstname')}
            placeholder="{First Name}"
          />
          <TemplateFieldInput
            label="Last name"
            value={lastname}
            onChange={(value) => { setLastname(value); handleInputChange(); }}
            onFocus={() => setActiveField('lastname')}
            placeholder="{Last Name}"
          />
          <TemplateFieldInput
            label="Domain or company"
            value={domainOrCompany}
            onChange={(value) => { setDomainOrCompany(value); handleInputChange(); }}
            onFocus={() => setActiveField('domainOrCompany')}
            placeholder="{Company Domain}"
            hint="Domain (e.g. acme.com) or company name."
          />
        </div>
      )}

      {providerOption === 'find-phone' && (
        <div className="space-y-1.5">
          <TemplateFieldInput
            label="Email or profile URL"
            value={lookup}
            onChange={(value) => { setLookup(value); handleInputChange(); }}
            onFocus={() => setActiveField('lookup')}
            placeholder="{Email or LinkedIn URL}"
            hint="Auto-detected by @: values containing @ are sent as email, everything else as a profile URL."
          />
        </div>
      )}

      {providerOption === 'verify-email' && (
        <div className="space-y-1.5">
          <TemplateFieldInput
            label="Email"
            value={verifyEmail}
            onChange={(value) => { setVerifyEmail(value); handleInputChange(); }}
            onFocus={() => setActiveField('verifyEmail')}
            placeholder="{Email}"
            hint="Returns valid, invalid, catch_all, or service_error."
          />
        </div>
      )}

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
