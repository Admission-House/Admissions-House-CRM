import type { Env } from '../config/env.js';
import { CGC_COURSES } from './cgc.data.js';
import { IIFM_COURSES } from './iifm.data.js';
import { UNIVERSAL_AI_LOCATIONS, UNIVERSAL_AI_PROGRAMS } from './universal-ai.data.js';

export interface PartnerProgram {
  campus: string;
  course: string;
  specializations: string[];
}

/** A college that takes a lead through its own API. What the college gave us is here; the secret key is not (it is read from the settings). */
export interface Partner {
  key: string;
  name: string;
  /** Where the college's API lives, unless the settings say otherwise. */
  defaultUrl: string;
  collegeId: string;
  source: string;
  programs: PartnerProgram[];
  /**
   * state -> cities, exactly as the college lists them. `null` when the college gave no list (it only shows a sample): the counsellor
   * then types the state and city, and the college's own answer says if it does not accept them.
   */
  locations: Record<string, string[]> | null;
  /**
   * 'leadsquared': the college takes a list of {Attribute, Value} pairs with its token in the address, not a flat form.
   * Absent: a NoPaperForms-style flat JSON body with the secret key inside.
   */
  format?: 'leadsquared';
  /** The college takes only the student's name, email and mobile: no course, state or city is asked for or sent. */
  contactOnly?: boolean;
  /** Reads the secret key and address for this college from the settings. */
  credentials(env: Env): { secret: string | undefined; url: string };
}

/**
 * The dual specialization MBA. The document lists its Major and Minor options but not how to send both. The university said (20 Nov 2026)
 * that one specialization is enough: the aim is to pass on the student's email and number first, and the course can be changed later.
 * So it is offered with one specialization, any of the options the document names for either part, sent as that plain name.
 */
const UNIVERSAL_AI_DUAL: PartnerProgram = {
  campus: 'PG',
  course: 'MBA with Ai Dual Specialization (Major & Minor - any combination )',
  specializations: ['Business Analytics & AI', 'Marketing', 'Finance', 'Operations & Supply Chain'],
};

/** Universal AI University, through NoPaperForms. The values are the ones in its API document for this company. */
const UNIVERSAL_AI: Partner = {
  key: 'universal-ai',
  name: 'Universal AI University',
  defaultUrl: 'https://api.nopaperforms.com/dataporting/382/admissions_house',
  collegeId: '382',
  source: 'admissions_house',
  programs: [...UNIVERSAL_AI_PROGRAMS, UNIVERSAL_AI_DUAL],
  locations: UNIVERSAL_AI_LOCATIONS,
  credentials: (env) => ({
    secret: env.PARTNER_UAU_SECRET_KEY,
    url: env.PARTNER_UAU_URL ?? 'https://api.nopaperforms.com/dataporting/382/admissions_house',
  }),
};

/** Courses of a college that takes only a course (no campus, no specialization): one program each, as the college lists them. */
const plainPrograms = (courses: string[]): PartnerProgram[] =>
  courses.map((course) => ({ campus: '', course, specializations: [] }));

/** CGC University, Mohali, through NoPaperForms. Its document gives the address, college id, source and 179 course values, and no state or city list. */
const CGC: Partner = {
  key: 'cgc-university',
  name: 'CGC University, Mohali',
  defaultUrl: 'https://api.in4.nopaperforms.com/dataporting/6764/admissions_house',
  collegeId: '6764',
  source: 'admissions_house',
  programs: plainPrograms(CGC_COURSES),
  locations: null,
  credentials: (env) => ({
    secret: env.PARTNER_CGC_SECRET_KEY,
    url:
      env.PARTNER_CGC_URL ?? 'https://api.in4.nopaperforms.com/dataporting/6764/admissions_house',
  }),
};

/** Indian Institute of Forest Management, through NoPaperForms (the address and source in its document are the ones for the careers360 listing). */
const IIFM: Partner = {
  key: 'iifm',
  name: 'Indian Institute of Forest Management',
  defaultUrl: 'https://api.nopaperforms.com/dataporting/629/careers360',
  collegeId: '629',
  source: 'careers360',
  programs: plainPrograms(IIFM_COURSES),
  locations: null,
  credentials: (env) => ({
    secret: env.PARTNER_IIFM_SECRET_KEY,
    url: env.PARTNER_IIFM_URL ?? 'https://api.nopaperforms.com/dataporting/629/careers360',
  }),
};

/**
 * Chandigarh University ("CU Regular API"), through LeadSquared. The college's document gives ONE address and takes only the first name,
 * last name, email and mobile; it has no course, state, city or campus field, and no separate address for Lucknow or Mohali.
 * The address ID is not secret; the token is, and lives in the settings (PARTNER_CU_TOKEN).
 */
const CU: Partner = {
  key: 'chandigarh-university',
  name: 'Chandigarh University',
  defaultUrl: 'https://publisherapi.customui.leadsquared.com/api/leadCapture/NzA4MjM=/',
  collegeId: '',
  // The document: "Source should be 'admissionshouse'".
  source: 'admissionshouse',
  programs: [],
  locations: null,
  format: 'leadsquared',
  contactOnly: true,
  credentials: (env) => {
    const base =
      env.PARTNER_CU_URL ??
      'https://publisherapi.customui.leadsquared.com/api/leadCapture/NzA4MjM=/';
    const token = env.PARTNER_CU_TOKEN;
    return {
      secret: token,
      url: token
        ? `${base}${base.includes('?') ? '&' : '?'}token=${encodeURIComponent(token)}`
        : base,
    };
  },
};

export const PARTNERS: readonly Partner[] = [UNIVERSAL_AI, CGC, IIFM, CU];

export const partnerByKey = (key: string): Partner | undefined =>
  PARTNERS.find((p) => p.key === key);

/** The student's mobile as the college wants it: the ten digits, without the country code the CRM keeps in front. */
export function nationalMobile(phone: string): string {
  const digits = phone.replace(/\D/g, '');
  return digits.length === 12 && digits.startsWith('91') ? digits.slice(2) : digits;
}

export interface SendFields {
  course: string;
  specialization: string;
  state: string;
  city: string;
}

/**
 * Checks the choices against the college's own lists and returns the program's campus. Anything not on a list is refused here,
 * before a student's details leave the CRM, rather than being left for the college to reject.
 */
export function checkChoices(
  partner: Partner,
  f: SendFields,
): { campus: string } | { field: keyof SendFields; message: string } {
  if (partner.contactOnly) return { campus: '' };
  if (!f.state.trim()) return { field: 'state', message: "Add the student's state" };
  if (!f.city.trim()) return { field: 'city', message: "Add the student's city" };
  const program = partner.programs.find((p) => p.course === f.course);
  if (!program) return { field: 'course', message: `${partner.name} does not offer this course` };
  // A course with no specializations is sent as it is; whatever specialization was typed is not sent.
  if (program.specializations.length > 0 && !program.specializations.includes(f.specialization))
    return {
      field: 'specialization',
      message: 'This specialization is not offered with the chosen course',
    };
  // A college that gave no state and city list: any non-empty text is passed on (the form already insists on both).
  if (partner.locations === null) return { campus: program.campus };
  const cities = partner.locations[f.state];
  if (!cities) return { field: 'state', message: `${partner.name} does not accept this state` };
  if (!cities.includes(f.city))
    return {
      field: 'city',
      message: "This city is not in the chosen state, on the college's list",
    };
  return { campus: program.campus };
}

export interface LeadFacts {
  name: string;
  email: string;
  phone: string;
  sourceName: string;
}

/** What is sent to the college. */
export function buildPayload(
  partner: Partner,
  secret: string,
  lead: LeadFacts,
  f: SendFields,
  campus: string,
): Record<string, string> {
  if (partner.format === 'leadsquared') {
    const [first = '', ...rest] = lead.name.trim().split(/\s+/);
    const last = rest.join(' ');
    return {
      FirstName: first,
      ...(last ? { LastName: last } : {}),
      EmailAddress: lead.email,
      Phone: nationalMobile(lead.phone),
      Source: partner.source,
    };
  }
  return {
    secret_key: secret,
    source: partner.source,
    college_id: partner.collegeId,
    name: lead.name,
    email: lead.email,
    mobile: nationalMobile(lead.phone),
    state: f.state,
    city: f.city,
    // Only what the college's document has: a college with plain courses is sent no campus and no specialization.
    ...(campus ? { campus } : {}),
    course: f.course,
    ...(f.specialization ? { specialization: f.specialization } : {}),
    // The document leaves these to us ("as per the publisher"): the channel is this CRM, and the campaign is where the lead came from.
    medium: 'CRM',
    campaign: lead.sourceName,
  };
}

/** The body as the college wants it on the wire: LeadSquared takes a list of {Attribute, Value}; the others take the object as it is. */
export const wireBody = (partner: Partner, payload: Record<string, string>): unknown =>
  partner.format === 'leadsquared'
    ? Object.entries(payload).map(([Attribute, Value]) => ({ Attribute, Value }))
    : payload;

/** The same payload without the secret, which is what is kept in the history. */
export const withoutSecret = (payload: Record<string, string>): Record<string, string> => {
  const { secret_key: _omitted, ...rest } = payload;
  void _omitted;
  return rest;
};

/** Reads the college's answer: accepted when the HTTP status is a success and the body does not say it failed. */
export function readAnswer(status: number, text: string): { ok: boolean; message: string } {
  let body: unknown = null;
  try {
    body = JSON.parse(text);
  } catch {
    // not JSON: judged by the HTTP status alone
  }
  const o = (body && typeof body === 'object' ? (body as Record<string, unknown>) : {}) as Record<
    string,
    unknown
  >;
  // LeadSquared answers with capitalised keys: {"Status":"Success","Message":{...}} or {"Status":"Error","ExceptionMessage":"..."}.
  const answerStatus = o.status ?? o.Status;
  const said =
    typeof o.message === 'string'
      ? o.message
      : typeof o.Message === 'string'
        ? o.Message
        : typeof o.ExceptionMessage === 'string'
          ? o.ExceptionMessage
          : typeof o.error === 'string'
            ? o.error
            : '';
  const failed =
    answerStatus === false ||
    (typeof answerStatus === 'string' && /^(error|fail|failed|false)$/i.test(answerStatus)) ||
    (typeof o.error === 'string' && o.error !== '') ||
    o.success === false;
  const ok = status >= 200 && status < 300 && !failed;
  return {
    ok,
    message:
      said || (ok ? 'Accepted by the college' : `The college did not accept it (HTTP ${status})`),
  };
}
