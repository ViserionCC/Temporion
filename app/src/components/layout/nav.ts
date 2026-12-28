import { CalendarDays, Clock, FileSpreadsheet, LayoutDashboard, Settings, Shield, TableProperties, type LucideIcon } from 'lucide-react';

export interface NavItem {
  to: string;
  label: string;
  icon: LucideIcon;
  end?: boolean;
  adminOnly?: boolean;
}

export const NAV_ITEMS: NavItem[] = [
  { to: '/', label: 'Dashboard', icon: LayoutDashboard, end: true },
  { to: '/erfassen', label: 'Zeit erfassen', icon: Clock },
  { to: '/kalender', label: 'Kalender', icon: CalendarDays },
  { to: '/monat', label: 'Monatsübersicht', icon: TableProperties },
  { to: '/export', label: 'Export & Import', icon: FileSpreadsheet },
  { to: '/einstellungen', label: 'Einstellungen', icon: Settings },
  { to: '/admin', label: 'Administration', icon: Shield, adminOnly: true },
];
