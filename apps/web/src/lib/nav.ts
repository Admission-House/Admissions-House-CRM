import {
  Archive,
  BarChart3,
  CalendarCheck,
  CalendarClock,
  CheckCircle2,
  Clock3,
  FileSpreadsheet,
  GraduationCap,
  LayoutDashboard,
  PhoneCall,
  PhoneMissed,
  Settings,
  Sparkles,
  Users,
  Video,
  Wallet,
  type LucideIcon,
} from 'lucide-react';

export interface NavItem {
  label: string;
  /** A group has no address of its own; it opens to show its children. */
  href?: string;
  icon: LucideIcon;
  /** The item shows when the person has any of these permissions. */
  any: string[];
  /** Which count from /leads/queues to show beside it. */
  count?: 'total' | 'fresh' | 'missed' | 'followup' | 'counselled' | 'fee_paid' | 'admitted';
  children?: NavItem[];
  /** Shown only once a calling provider is connected (the phone screens do nothing without one). */
  needsPhone?: boolean;
}

/**
 * The menu. Lead queues sit under "Leads" as a drop-down, the way the team works: fresh leads, missed
 * leads, follow-up (call-backs), counselled leads (prospects) and application fee paid
 * (registrations). What each person sees is decided by the permissions the API gives them, so a new
 * role needs no change here. An entry appears only once its screen exists.
 */
const ALL: NavItem[] = [
  { label: 'Dashboard', href: '/dashboard', icon: LayoutDashboard, any: ['dashboard.read'] },
  {
    label: 'Leads',
    icon: Users,
    any: ['lead.read'],
    children: [
      {
        label: 'Fresh leads',
        href: '/leads?queue=fresh',
        icon: Sparkles,
        any: ['lead.read'],
        count: 'fresh',
      },
      {
        label: 'Missed leads',
        href: '/leads?queue=missed',
        icon: PhoneMissed,
        any: ['lead.read'],
        count: 'missed',
      },
      {
        label: 'Follow-up leads',
        href: '/leads?queue=followup',
        icon: CalendarClock,
        any: ['lead.read'],
        count: 'followup',
      },
      {
        label: 'Counselled leads',
        href: '/leads?queue=counselled',
        icon: Clock3,
        any: ['lead.read'],
        count: 'counselled',
      },
      {
        label: 'Application fee paid',
        href: '/leads?queue=fee_paid',
        icon: CheckCircle2,
        any: ['lead.read'],
        count: 'fee_paid',
      },
      {
        label: 'Admissions done',
        href: '/leads?queue=admitted',
        icon: GraduationCap,
        any: ['lead.read'],
        count: 'admitted',
      },
      { label: 'All leads', href: '/leads', icon: Users, any: ['lead.read'], count: 'total' },
      // Leads taken back from counsellors, waiting in a Super Admin's name to be handed out again.
      { label: 'Lead dump', href: '/leads?assignedTo=dump', icon: Archive, any: ['lead.dump'] },
    ],
  },
  { label: 'Colleges', href: '/colleges', icon: GraduationCap, any: ['master.read'] },
  { label: 'Calls and meetings', href: '/communications', icon: Video, any: ['video.host'] },
  {
    label: 'Calling',
    icon: PhoneCall,
    needsPhone: true,
    any: ['call.read', 'call.place'],
    children: [
      { label: 'Call history', href: '/calls', icon: PhoneCall, any: ['call.read'] },
      { label: 'Auto dialer', href: '/dialer', icon: PhoneCall, any: ['dialer.use'] },
    ],
  },
  {
    label: 'People',
    icon: CalendarCheck,
    any: [
      'attendance.self',
      'attendance.read',
      'leave.request',
      'leave.read',
      'leave.settings',
      'salary.read',
      'salary.read_own',
    ],
    children: [
      {
        label: 'Attendance',
        href: '/attendance',
        icon: CalendarCheck,
        any: ['attendance.self', 'attendance.read'],
      },
      {
        label: 'Leave',
        href: '/leave',
        icon: CalendarCheck,
        any: ['leave.request', 'leave.read', 'leave.settings'],
      },
      { label: 'Salary', href: '/salary', icon: Wallet, any: ['salary.read', 'salary.read_own'] },
    ],
  },
  { label: 'Reports', href: '/reports', icon: BarChart3, any: ['report.read'] },
  {
    label: 'Import and export',
    href: '/imports',
    icon: FileSpreadsheet,
    any: ['lead.import', 'lead.export', 'master.manage'],
  },
  {
    label: 'Settings',
    icon: Settings,
    any: [
      'settings.manage',
      'user.read',
      'user.manage',
      'role.manage',
      'branch.read',
      'device.approve',
      'integration.manage',
      'audit.read',
      'recording.manage',
    ],
    children: [
      {
        label: 'Company and logo',
        href: '/settings/company',
        icon: Settings,
        any: ['settings.manage'],
      },
      { label: 'Users', href: '/settings/users', icon: Users, any: ['user.read', 'user.manage'] },
      { label: 'Security', href: '/settings/security', icon: Settings, any: ['settings.manage'] },
      { label: 'Roles', href: '/settings/roles', icon: Settings, any: ['role.manage'] },
      {
        label: 'Branches',
        href: '/settings/branches',
        icon: Settings,
        any: ['branch.read', 'branch.manage'],
      },
      { label: 'Lead settings', href: '/settings/leads', icon: Settings, any: ['settings.manage'] },
      {
        label: 'Integrations',
        href: '/settings/integrations',
        icon: Settings,
        any: ['integration.manage'],
      },
      {
        label: 'Telephony',
        href: '/settings/telephony',
        icon: Settings,
        any: ['integration.manage'],
      },
      {
        label: 'Call recording',
        href: '/settings/recording',
        icon: Settings,
        any: ['recording.manage'],
      },
      { label: 'Sign-ins', href: '/settings/sessions', icon: Settings, any: ['user.manage'] },
      { label: 'Audit log', href: '/settings/audit', icon: Settings, any: ['audit.read'] },
      { label: 'Devices', href: '/settings/devices', icon: Settings, any: ['device.approve'] },
    ],
  },
];

/** Screens that exist so far (the part of the address before "?"). */
const BUILT = new Set([
  '/dashboard',
  '/colleges',
  '/settings/security',
  '/imports',
  '/settings/integrations',
  '/settings/telephony',
  '/settings/recording',
  '/settings/sessions',
  '/settings/audit',
  '/settings/company',
  '/account',
  '/notifications',
  '/settings/devices',
  '/salary',
  '/leave',
  '/attendance',
  '/reports',
  '/calls',
  '/dialer',
  '/leads',
  '/communications',
  '/settings/users',
  '/settings/roles',
  '/settings/branches',
  '/settings/leads',
]);

const built = (href?: string) => !!href && BUILT.has(href.split('?')[0]!);

export const NAV: NavItem[] = ALL.map((item) =>
  item.children ? { ...item, children: item.children.filter((c) => built(c.href)) } : item,
).filter((item) => (item.children ? item.children.length > 0 : built(item.href)));

/**
 * The permissions a screen needs, read from the menu so there is one list and it cannot drift: the most specific menu
 * entry whose address the page falls under. null means no particular permission (the person's own account, the bell).
 * The API is what really protects the data; this only stops a screen from opening, and calling the API, for someone
 * who has no business there (for example a counsellor typing /settings/roles).
 */
export function permissionsForPath(pathname: string): string[] | null {
  const items = NAV.flatMap((i) => [i, ...(i.children ?? [])]);
  if (pathname === '/settings') return NAV.find((i) => i.label === 'Settings')?.any ?? null;
  let best: NavItem | undefined;
  let length = -1;
  for (const i of items) {
    if (!i.href) continue;
    const base = i.href.split('?')[0]!;
    if ((pathname === base || pathname.startsWith(base + '/')) && base.length > length) {
      best = i;
      length = base.length;
    }
  }
  return best ? best.any : null;
}
