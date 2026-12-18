import { create } from 'zustand';
import type { ProviderConfig, ProviderOption } from '@/lib/providers/providerMode';

interface ProviderModeState {
  providerOption: ProviderOption;

  // Find People
  jobTitle: string;
  company: string;
  companyDomain: string;
  companyLinkedinId: string;
  location: string;
  keyword: string;
  advancedQuery: string;

  // Find Email
  firstname: string;
  lastname: string;
  domainOrCompany: string;

  // Find Phone Number
  lookup: string;

  // Verify Email
  verifyEmail: string;

  setProviderOption: (option: ProviderOption) => void;
  setJobTitle: (value: string) => void;
  setCompany: (value: string) => void;
  setCompanyDomain: (value: string) => void;
  setCompanyLinkedinId: (value: string) => void;
  setLocation: (value: string) => void;
  setKeyword: (value: string) => void;
  setAdvancedQuery: (value: string) => void;
  setFirstname: (value: string) => void;
  setLastname: (value: string) => void;
  setDomainOrCompany: (value: string) => void;
  setLookup: (value: string) => void;
  setVerifyEmail: (value: string) => void;
  resetFromConfig: (config: ProviderConfig | null) => void;
  toConfig: () => ProviderConfig;
}

const emptyFields = {
  jobTitle: '',
  company: '',
  companyDomain: '',
  companyLinkedinId: '',
  location: '',
  keyword: '',
  advancedQuery: '',
  firstname: '',
  lastname: '',
  domainOrCompany: '',
  lookup: '',
  verifyEmail: '',
};

export const useProviderModeStore = create<ProviderModeState>((set, get) => ({
  providerOption: 'find-people',
  ...emptyFields,

  setProviderOption: (option) => set({ providerOption: option }),
  setJobTitle: (value) => set({ jobTitle: value }),
  setCompany: (value) => set({ company: value }),
  setCompanyDomain: (value) => set({ companyDomain: value }),
  setCompanyLinkedinId: (value) => set({ companyLinkedinId: value }),
  setLocation: (value) => set({ location: value }),
  setKeyword: (value) => set({ keyword: value }),
  setAdvancedQuery: (value) => set({ advancedQuery: value }),
  setFirstname: (value) => set({ firstname: value }),
  setLastname: (value) => set({ lastname: value }),
  setDomainOrCompany: (value) => set({ domainOrCompany: value }),
  setLookup: (value) => set({ lookup: value }),
  setVerifyEmail: (value) => set({ verifyEmail: value }),

  resetFromConfig: (config) => {
    if (!config) {
      set({ providerOption: 'find-people', ...emptyFields });
      return;
    }
    const base = { providerOption: config.option, ...emptyFields };
    switch (config.option) {
      case 'find-people':
        set({
          ...base,
          jobTitle: config.jobTitle,
          company: config.company,
          companyDomain: config.companyDomain,
          companyLinkedinId: config.companyLinkedinId,
          location: config.location,
          keyword: config.keyword,
          advancedQuery: config.advancedQuery,
        });
        break;
      case 'find-email':
        set({
          ...base,
          firstname: config.firstname,
          lastname: config.lastname,
          domainOrCompany: config.domainOrCompany,
        });
        break;
      case 'find-phone':
        set({ ...base, lookup: config.lookup });
        break;
      case 'verify-email':
        set({ ...base, verifyEmail: config.email });
        break;
    }
  },

  toConfig: () => {
    const state = get();
    switch (state.providerOption) {
      case 'find-email':
        return {
          option: 'find-email',
          firstname: state.firstname,
          lastname: state.lastname,
          domainOrCompany: state.domainOrCompany,
        };
      case 'find-phone':
        return { option: 'find-phone', lookup: state.lookup };
      case 'verify-email':
        return { option: 'verify-email', email: state.verifyEmail };
      case 'find-people':
      default:
        return {
          option: 'find-people',
          jobTitle: state.jobTitle,
          company: state.company,
          companyDomain: state.companyDomain,
          companyLinkedinId: state.companyLinkedinId,
          location: state.location,
          keyword: state.keyword,
          advancedQuery: state.advancedQuery,
        };
    }
  },
}));
