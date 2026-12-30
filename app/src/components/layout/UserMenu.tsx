import { useNavigate } from '@/lib/router';
import { ChevronDown, LogOut, Settings, Shield } from 'lucide-react';
import { toast } from 'sonner';
import { ROLE_LABELS } from '@azb/shared';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useAuth } from '@/providers/AuthProvider';
import { errorMessage } from '@/lib/api';

const SOURCE_LABEL = { local: 'Lokal', ldap: 'LDAP', ad: 'Active Directory' } as const;

export function UserMenu() {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  if (!user) return null;
  const initials = user.username.slice(0, 2).toUpperCase();

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          className="flex items-center gap-2 rounded-md py-1 pl-1 pr-2 text-sm hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          aria-label={`Benutzermenü für ${user.username}`}
        >
          <span className="flex size-7 items-center justify-center rounded-full bg-accent-soft text-xs font-semibold text-accent-text">
            {initials}
          </span>
          <span className="hidden max-w-36 truncate font-medium sm:inline">{user.username}</span>
          <ChevronDown className="size-3.5 text-muted-foreground" aria-hidden />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent className="w-56">
        <DropdownMenuLabel>
          <p className="truncate font-medium">{user.username}</p>
          <p className="truncate text-xs font-normal text-muted-foreground">{user.email || 'Keine E-Mail hinterlegt'}</p>
          <p className="mt-1 text-[11px] font-normal text-subtle-foreground">
            {ROLE_LABELS[user.role]} · {SOURCE_LABEL[user.authSource]}
          </p>
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => navigate('/einstellungen')}><Settings /> Einstellungen</DropdownMenuItem>
        {user.role !== 'user' && (
          <DropdownMenuItem onSelect={() => navigate('/admin')}><Shield /> Administration</DropdownMenuItem>
        )}
        <DropdownMenuSeparator />
        <DropdownMenuItem
          destructive
          onSelect={async () => {
            try {
              await logout();
              toast.success('Sie wurden abgemeldet.');
              navigate('/login', { replace: true });
            } catch (e) {
              toast.error(errorMessage(e));
            }
          }}
        >
          <LogOut /> Abmelden
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
