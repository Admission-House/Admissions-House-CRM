/** Shapes the API returns, as the screens use them. */

export interface Page<T> {
  items: T[];
  nextCursor: string | null;
}

export interface StatusRef {
  id: string;
  name: string;
  queue: string;
  isOpen: boolean;
}

export interface LeadListItem {
  id: string;
  leadNo: string;
  name: string;
  phone: string;
  email: string | null;
  intent: 'hot' | 'warm' | 'cold' | null;
  studyMode: 'online' | 'regular' | null;
  status: StatusRef;
  queue: string;
  /** Missing for someone who may not see where leads come from. */
  source: { id: string; name: string } | null;
  assignedTo: { id: string; name: string } | null;
  nextFollowupAt: string | null;
  expectedClosureOn: string | null;
  interestNote: string | null;
  course: string | null;
  region: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface Queues {
  queues: Record<string, number>;
  unassigned: number;
  dueToday: number;
  /** Leads held by a Super Admin: taken back and waiting to be handed out. */
  dump?: number;
  total: number;
}

export interface StatusOption {
  id: string;
  name: string;
  queue: string;
  isOpen: boolean;
  requiresFollowup?: boolean;
  /** A reason (sub-status) must be chosen when a lead is moved to this status. */
  requiresSubstatus?: boolean;
  /** Offered when disposing a lead; false for a status the system uses or an older one. */
  selectable?: boolean;
  isActive?: boolean;
  /** Moving a lead here means the student took admission. */
  isWon?: boolean;
  substatuses?: { id: string; name: string; requiresComment?: boolean }[];
}

export interface SourceOption {
  id: string;
  name: string;
  isActive?: boolean;
}

export interface UserOption {
  id: string;
  name: string;
}
