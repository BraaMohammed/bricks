import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { MODES, type FormulaMode } from '@/lib/constants/formulaModes';

interface ModeSelectorProps {
  mode: FormulaMode;
  onModeChange: (mode: FormulaMode) => void;
}

export const ModeSelector = ({ mode, onModeChange }: ModeSelectorProps) => {
  return (
    <Tabs value={mode} onValueChange={onModeChange} className="w-full">
      <TabsList className="grid w-full grid-cols-8 h-auto gap-1 p-1">
        {MODES.map((modeConfig) => {
          const Icon = modeConfig.icon;
          return (
            <TabsTrigger
              key={modeConfig.id}
              value={modeConfig.id}
              className="flex flex-col items-center justify-center gap-1 px-1 py-1.5 text-[11px] leading-tight whitespace-normal text-center"
            >
              <Icon className="h-4 w-4 shrink-0" />
              {modeConfig.name}
            </TabsTrigger>
          );
        })}
      </TabsList>
    </Tabs>
  );
};
