import { create } from 'zustand';
import type { ProviderConfig } from '@/lib/providers/providerMode';
import {
  createEmptyProviderFieldValues,
  getProviderOptionDescriptor,
  type ProviderFieldKey,
  type ProviderOption,
} from '@/lib/providers/providerModeFields';

interface ProviderModeState {
  providerOption: ProviderOption;
  values: Record<ProviderFieldKey, string>;

  setProviderOption: (option: ProviderOption) => void;
  setField: (key: ProviderFieldKey, value: string) => void;
  resetFromConfig: (config: ProviderConfig | null) => void;
  toConfig: () => ProviderConfig;
}

export const useProviderModeStore = create<ProviderModeState>((set, get) => ({
  providerOption: 'find-people',
  values: createEmptyProviderFieldValues(),

  setProviderOption: (option) => set({ providerOption: option }),

  setField: (key, value) =>
    set((state) => ({
      values: { ...state.values, [key]: value },
    })),

  resetFromConfig: (config) => {
    const values = createEmptyProviderFieldValues();
    if (!config) {
      set({ providerOption: 'find-people', values });
      return;
    }
    const source = config as unknown as Record<string, unknown>;
    for (const field of getProviderOptionDescriptor(config.option).fields) {
      const value = source[field.key];
      values[field.key] = typeof value === 'string' ? value : '';
    }
    set({ providerOption: config.option, values });
  },

  toConfig: () => {
    const { providerOption, values } = get();
    const config: Record<string, unknown> = { option: providerOption };
    for (const field of getProviderOptionDescriptor(providerOption).fields) {
      config[field.key] = values[field.key] ?? '';
    }
    return config as unknown as ProviderConfig;
  },
}));
