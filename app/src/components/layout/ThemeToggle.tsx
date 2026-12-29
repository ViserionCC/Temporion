import { Monitor, Moon, Sun } from 'lucide-react';
import { toast } from 'sonner';
import type { ThemeMode } from '@azb/shared';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem,
  DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useTheme } from '@/providers/ThemeProvider';
import { useAuth } from '@/providers/AuthProvider';
import { useUpdateSettings } from '@/hooks/useSettings';
import { errorMessage } from '@/lib/api';

export const THEME_LABELS: Record<ThemeMode, string> = { light: 'Hell', dark: 'Dunkel', system: 'System' };

export function ThemeToggle() {
  const { theme, resolvedTheme, setTheme } = useTheme();
  const { user } = useAuth();
  const update = useUpdateSettings();

  const change = (mode: ThemeMode) => {
    setTheme(mode);
    if (user) {
      update.mutate({ theme: mode }, {
        onError: (e) => toast.error('Darstellung konnte nicht gespeichert werden', { description: errorMessage(e) }),
      });
    }
  };

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon" aria-label={`Farbschema: ${THEME_LABELS[theme]}`}>
          {resolvedTheme === 'dark' ? <Moon /> : <Sun />}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent className="min-w-40">
        <DropdownMenuLabel className="text-xs text-muted-foreground">Farbschema</DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuRadioGroup value={theme} onValueChange={(v) => change(v as ThemeMode)}>
          <DropdownMenuRadioItem value="light"><Sun /> Hell</DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="dark"><Moon /> Dunkel</DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="system"><Monitor /> System</DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
