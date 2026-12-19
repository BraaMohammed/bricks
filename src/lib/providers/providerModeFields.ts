/**
 * Provider Mode field descriptors.
 *
 * One table describes every provider option: its fields (labels, placeholders,
 * hints, input kind), simple Find People filter mapping, validation rules, and
 * request shape. Config keys stay identical to the public ProviderConfig
 * interfaces; the store, editor, validation, and request builder all derive
 * their behavior from this table.
 *
 * Kept free of path aliases and React imports so pure logic can be tested with
 * tsx / node:test.
 */

import type { ProviderCapabilities } from './providerCapabilities';

export type ProviderOption = 'find-people' | 'find-email' | 'find-phone' | 'verify-email';

export type ProviderRoute = '/api/find-email' | '/api/find-phone' | '/api/find-people' | '/api/validate-email';

export type ProviderFieldKey =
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
  | 'email';

export type ProviderFieldInputKind = 'input' | 'textarea';

export interface ProviderFieldDescriptor {
  readonly key: ProviderFieldKey;
  readonly label: string;
  readonly placeholder: string;
  readonly hint?: string;
  readonly inputKind: ProviderFieldInputKind;
  /** Include-filter key used when a simple Find People field is non-empty. */
  readonly simpleFilterKey?: string;
}

export type ProviderFieldRule =
  | { readonly kind: 'required'; readonly key: ProviderFieldKey; readonly message: string }
  | { readonly kind: 'at-least-one'; readonly keys: readonly ProviderFieldKey[]; readonly message: string };

export interface ProviderValidationDescriptor {
  readonly advancedQuery?: {
    readonly key: ProviderFieldKey;
    readonly invalidJsonMessage: string;
    readonly notObjectMessage: string;
  };
  readonly rules: readonly ProviderFieldRule[];
}

export type ProviderRequestDescriptor =
  | { readonly kind: 'people-query' }
  | { readonly kind: 'fields' }
  | {
      readonly kind: 'lookup';
      readonly key: ProviderFieldKey;
      readonly emailBodyKey: string;
      readonly profileBodyKey: string;
      readonly emptyMessage: string;
    }
  | {
      readonly kind: 'required-field';
      readonly key: ProviderFieldKey;
      readonly bodyKey: string;
      readonly emptyMessage: string;
    };

export interface ProviderOptionDescriptor {
  readonly option: ProviderOption;
  readonly label: string;
  readonly capabilityKey: keyof ProviderCapabilities;
  readonly route: ProviderRoute;
  readonly fields: readonly ProviderFieldDescriptor[];
  readonly gridClassName: string;
  readonly validation: ProviderValidationDescriptor;
  readonly request: ProviderRequestDescriptor;
}

export const PROVIDER_OPTION_DESCRIPTORS: readonly ProviderOptionDescriptor[] = [
  {
    option: 'find-people',
    label: 'Find People',
    capabilityKey: 'findPeople',
    route: '/api/find-people',
    gridClassName: 'grid grid-cols-2 gap-4',
    fields: [
      {
        key: 'jobTitle',
        label: 'Job title',
        placeholder: '{Job Title}',
        hint: 'Maps to the currentJobTitle include filter.',
        inputKind: 'input',
        simpleFilterKey: 'currentJobTitle',
      },
      {
        key: 'company',
        label: 'Company',
        placeholder: '{Company}',
        hint: 'Maps to the currentCompanyName include filter.',
        inputKind: 'input',
        simpleFilterKey: 'currentCompanyName',
      },
      {
        key: 'companyDomain',
        label: 'Company domain',
        placeholder: '{Company Domain}',
        hint: 'Maps to the currentCompanyWebsite include filter.',
        inputKind: 'input',
        simpleFilterKey: 'currentCompanyWebsite',
      },
      {
        key: 'companyLinkedinId',
        label: 'Company LinkedIn / ID',
        placeholder: '{Company LinkedIn}',
        hint: 'Maps to the currentCompanyId include filter. Icypeas accepts a company website/domain, LinkedIn company URL, URN, or vanity name — pass through as-is; no regex needed.',
        inputKind: 'input',
        simpleFilterKey: 'currentCompanyId',
      },
      {
        key: 'location',
        label: 'Location',
        placeholder: '{Location}',
        hint: 'Maps to the location include filter.',
        inputKind: 'input',
        simpleFilterKey: 'location',
      },
      {
        key: 'keyword',
        label: 'Keyword',
        placeholder: '{Keyword}',
        hint: 'Maps to the keyword include filter.',
        inputKind: 'input',
        simpleFilterKey: 'keyword',
      },
      {
        key: 'advancedQuery',
        label: 'Advanced Query JSON',
        placeholder: '{"currentCompany.headcount":{"<=":50}}',
        hint: 'Simple fields above are include filters. Advanced JSON accepts the full Icypeas filter schema and is merged with simple fields. Use {ColumnName} placeholders inside string values. Leave blank to use simple fields only.',
        inputKind: 'textarea',
      },
    ],
    validation: {
      advancedQuery: {
        key: 'advancedQuery',
        invalidJsonMessage: 'Advanced query must be valid JSON',
        notObjectMessage: 'Advanced query must be a JSON object',
      },
      rules: [
        {
          kind: 'at-least-one',
          keys: [
            'jobTitle',
            'company',
            'companyDomain',
            'companyLinkedinId',
            'location',
            'keyword',
            'advancedQuery',
          ],
          message: 'Find people requires at least one filter',
        },
      ],
    },
    request: { kind: 'people-query' },
  },
  {
    option: 'find-email',
    label: 'Find Email',
    capabilityKey: 'findEmail',
    route: '/api/find-email',
    gridClassName: 'grid grid-cols-1 sm:grid-cols-3 gap-4',
    fields: [
      {
        key: 'firstname',
        label: 'First name',
        placeholder: '{First Name}',
        inputKind: 'input',
      },
      {
        key: 'lastname',
        label: 'Last name',
        placeholder: '{Last Name}',
        inputKind: 'input',
      },
      {
        key: 'domainOrCompany',
        label: 'Domain or company',
        placeholder: '{Company Domain}',
        hint: 'Domain (e.g. acme.com) or company name.',
        inputKind: 'input',
      },
    ],
    validation: {
      rules: [
        {
          kind: 'required',
          key: 'domainOrCompany',
          message: 'Find Email requires a domain or company',
        },
        {
          kind: 'at-least-one',
          keys: ['firstname', 'lastname'],
          message: 'Find Email requires a first name or last name',
        },
      ],
    },
    request: { kind: 'fields' },
  },
  {
    option: 'find-phone',
    label: 'Find Phone Number',
    capabilityKey: 'findPhone',
    route: '/api/find-phone',
    gridClassName: 'space-y-1.5',
    fields: [
      {
        key: 'lookup',
        label: 'Email or profile URL',
        placeholder: '{Email or LinkedIn URL}',
        hint: 'Auto-detected by @: values containing @ are sent as email, everything else as a profile URL.',
        inputKind: 'input',
      },
    ],
    validation: {
      rules: [
        {
          kind: 'required',
          key: 'lookup',
          message: 'Find Phone Number requires an email or profile URL',
        },
      ],
    },
    request: {
      kind: 'lookup',
      key: 'lookup',
      emailBodyKey: 'email',
      profileBodyKey: 'profileUrl',
      emptyMessage: 'Find Phone Number requires an email or profile URL',
    },
  },
  {
    option: 'verify-email',
    label: 'Verify Email',
    capabilityKey: 'verifyEmail',
    route: '/api/validate-email',
    gridClassName: 'space-y-1.5',
    fields: [
      {
        key: 'email',
        label: 'Email',
        placeholder: '{Email}',
        hint: 'Returns valid, invalid, catch_all, or service_error.',
        inputKind: 'input',
      },
    ],
    validation: {
      rules: [
        {
          kind: 'required',
          key: 'email',
          message: 'Verify Email requires an email address',
        },
      ],
    },
    request: {
      kind: 'required-field',
      key: 'email',
      bodyKey: 'email',
      emptyMessage: 'Verify Email requires an email address',
    },
  },
];

const DESCRIPTOR_BY_OPTION = new Map<ProviderOption, ProviderOptionDescriptor>(
  PROVIDER_OPTION_DESCRIPTORS.map((descriptor) => [descriptor.option, descriptor]),
);

export function isProviderOption(value: string): value is ProviderOption {
  return DESCRIPTOR_BY_OPTION.has(value as ProviderOption);
}

export function getProviderOptionDescriptor(option: ProviderOption): ProviderOptionDescriptor {
  const descriptor = DESCRIPTOR_BY_OPTION.get(option);
  if (!descriptor) throw new Error(`Unknown provider option: ${String(option)}`);
  return descriptor;
}

export function getProviderOptionFields(option: ProviderOption): readonly ProviderFieldDescriptor[] {
  return getProviderOptionDescriptor(option).fields;
}

export function createEmptyProviderFieldValues(): Record<ProviderFieldKey, string> {
  const values = {} as Record<ProviderFieldKey, string>;
  for (const descriptor of PROVIDER_OPTION_DESCRIPTORS) {
    for (const field of descriptor.fields) {
      values[field.key] = '';
    }
  }
  return values;
}
