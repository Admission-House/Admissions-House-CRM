import {
  buildPayload,
  checkChoices,
  nationalMobile,
  partnerByKey,
  PARTNERS,
  readAnswer,
  wireBody,
  withoutSecret,
} from './partners.registry.js';

const uau = partnerByKey('universal-ai')!;
const ok = {
  course: 'MBA Single Specialization',
  specialization: 'Marketing',
  state: 'Delhi',
  city: 'Central Delhi',
};

describe("the college's own lists", () => {
  it('are loaded in full from its document', () => {
    expect(uau.programs.length).toBe(7);
    expect(uau.programs.flatMap((p) => p.specializations)).toHaveLength(18);
    expect(Object.keys(uau.locations!)).toHaveLength(37);
    expect(Object.values(uau.locations!).flat()).toHaveLength(7552);
    for (const p of uau.programs) expect(p.specializations.length).toBeGreaterThan(0);
    for (const [state, cities] of Object.entries(uau.locations!))
      expect(cities.length, state).toBeGreaterThan(0);
  });

  it('offer the dual specialization course with one specialization, as the university asked', () => {
    const dual = uau.programs.find((p) => /dual/i.test(p.course))!;
    expect(dual.course).toBe('MBA with Ai Dual Specialization (Major & Minor - any combination )');
    expect(dual.specializations).toEqual([
      'Business Analytics & AI',
      'Marketing',
      'Finance',
      'Operations & Supply Chain',
    ]);
    expect(
      checkChoices(uau, {
        course: dual.course,
        specialization: 'Finance',
        state: 'Delhi',
        city: 'Central Delhi',
      }),
    ).toEqual({ campus: 'PG' });
  });

  it('have one entry per key', () => {
    expect(new Set(PARTNERS.map((p) => p.key)).size).toBe(PARTNERS.length);
  });
});

describe('nationalMobile', () => {
  it('drops the country code the CRM keeps in front', () => {
    expect(nationalMobile('919876543210')).toBe('9876543210');
    expect(nationalMobile('9876543210')).toBe('9876543210');
    expect(nationalMobile('+91 98765 43210')).toBe('9876543210');
  });
  it('leaves other lengths alone', () => {
    expect(nationalMobile('447911123456')).toBe('447911123456');
  });
});

describe('checkChoices', () => {
  it('accepts a course, a specialization of it, and a state with one of its cities, and returns the campus', () => {
    const state = Object.keys(uau.locations!)[0]!;
    const city = uau.locations![state]![0]!;
    expect(checkChoices(uau, { ...ok, state, city })).toEqual({ campus: 'PG' });
  });
  it('refuses a course the college does not offer', () => {
    expect(checkChoices(uau, { ...ok, course: 'B.Tech' })).toMatchObject({ field: 'course' });
  });
  it('refuses a specialization that belongs to a different course', () => {
    expect(checkChoices(uau, { ...ok, specialization: 'International Business' })).toMatchObject({
      field: 'specialization',
    });
  });
  it('refuses an unknown state, and a city that is not in the chosen state', () => {
    expect(checkChoices(uau, { ...ok, state: 'Atlantis', city: 'x' })).toMatchObject({
      field: 'state',
    });
    const [first, second] = Object.keys(uau.locations!);
    const cityOfSecond = uau.locations![second!]![0]!;
    expect(checkChoices(uau, { ...ok, state: first!, city: cityOfSecond })).toMatchObject({
      field: 'city',
    });
  });
});

describe('buildPayload', () => {
  const lead = {
    name: 'Asha Verma',
    email: 'asha@example.com',
    phone: '919876543210',
    sourceName: 'Google Ads',
  };
  const state = Object.keys(uau.locations!)[0]!;
  const city = uau.locations![state]![0]!;
  const payload = buildPayload(uau, 'SECRET-123456', lead, { ...ok, state, city }, 'PG');

  it('carries exactly the fields in the college document', () => {
    expect(Object.keys(payload).sort()).toEqual([
      'campaign',
      'campus',
      'city',
      'college_id',
      'course',
      'email',
      'medium',
      'mobile',
      'name',
      'secret_key',
      'source',
      'specialization',
      'state',
    ]);
    expect(payload).toMatchObject({
      source: 'admissions_house',
      college_id: '382',
      name: 'Asha Verma',
      email: 'asha@example.com',
      mobile: '9876543210',
      campus: 'PG',
      medium: 'CRM',
      campaign: 'Google Ads',
    });
  });

  it('keeps the secret out of what is stored', () => {
    const kept = withoutSecret(payload);
    expect(kept).not.toHaveProperty('secret_key');
    expect(JSON.stringify(kept)).not.toContain('SECRET-123456');
  });
});

describe('readAnswer', () => {
  it('accepts a success status and a body that does not say it failed', () => {
    expect(readAnswer(200, '{"status":true,"message":"Lead created"}')).toEqual({
      ok: true,
      message: 'Lead created',
    });
    expect(readAnswer(200, 'OK')).toMatchObject({ ok: true });
    expect(readAnswer(201, '')).toMatchObject({ ok: true });
  });
  it('refuses a body that says it failed, even with a 200', () => {
    expect(readAnswer(200, '{"status":false,"message":"Duplicate lead"}')).toEqual({
      ok: false,
      message: 'Duplicate lead',
    });
    expect(readAnswer(200, '{"status":"error","message":"Bad mobile"}')).toMatchObject({
      ok: false,
    });
    expect(readAnswer(200, '{"error":"Invalid secret"}')).toEqual({
      ok: false,
      message: 'Invalid secret',
    });
    expect(readAnswer(200, '{"success":false}')).toMatchObject({ ok: false });
  });
  it('refuses an error status and says which', () => {
    expect(readAnswer(401, '{}')).toEqual({
      ok: false,
      message: 'The college did not accept it (HTTP 401)',
    });
    expect(readAnswer(500, 'oops')).toMatchObject({ ok: false });
  });
});

describe('colleges that give plain courses and no state or city list', () => {
  const cgc = partnerByKey('cgc-university')!;
  const iifm = partnerByKey('iifm')!;
  const choice = { course: 'BCA', specialization: '', state: 'Delhi', city: 'New Delhi' };

  it('are loaded in full from the document', () => {
    expect(cgc.programs).toHaveLength(179);
    expect(new Set(cgc.programs.map((p) => p.course)).size).toBe(179);
    expect(iifm.programs.map((p) => p.course)).toEqual([
      'Post Graduate Diploma in Forestry Management',
      'Post Graduate Diploma in Sustainability Management',
    ]);
    for (const p of [...cgc.programs, ...iifm.programs]) expect(p.specializations).toEqual([]);
    expect(cgc.locations).toBeNull();
    expect([cgc.collegeId, iifm.collegeId]).toEqual(['6764', '629']);
  });

  it('accept a listed course with any state and city, and refuse one that is not listed', () => {
    expect(checkChoices(cgc, choice)).toEqual({ campus: '' });
    expect(checkChoices(cgc, { ...choice, state: 'Punjab', city: 'Mohali' })).toEqual({
      campus: '',
    });
    expect(checkChoices(cgc, { ...choice, course: 'BCA (not a course)' })).toMatchObject({
      field: 'course',
    });
    expect(checkChoices(iifm, { ...choice, course: 'BCA' })).toMatchObject({ field: 'course' });
  });

  it('send no campus and no specialization', () => {
    const body = buildPayload(
      cgc,
      'secret-secret',
      { name: 'Amit', email: 'a@b.co', phone: '919876543210', sourceName: 'Website' },
      choice,
      '',
    );
    expect(body).toEqual({
      secret_key: 'secret-secret',
      source: 'admissions_house',
      college_id: '6764',
      name: 'Amit',
      email: 'a@b.co',
      mobile: '9876543210',
      state: 'Delhi',
      city: 'New Delhi',
      course: 'BCA',
      medium: 'CRM',
      campaign: 'Website',
    });
  });

  it('read the key and address from their own settings', () => {
    const env = { PARTNER_CGC_SECRET_KEY: 'abcdefgh' } as never;
    expect(cgc.credentials(env)).toEqual({
      secret: 'abcdefgh',
      url: 'https://api.in4.nopaperforms.com/dataporting/6764/admissions_house',
    });
    expect(iifm.credentials({} as never).secret).toBeUndefined();
  });
});

describe('Chandigarh University (LeadSquared)', () => {
  const cu = partnerByKey('chandigarh-university')!;
  const lead = {
    name: 'Bret Lee',
    email: 'bret@x.co',
    phone: '919876543210',
    sourceName: 'Website',
  };

  it('takes only contact details, so any course, state and city are accepted and not sent', () => {
    expect(cu.contactOnly).toBe(true);
    expect(checkChoices(cu, { course: '', specialization: '', state: '', city: '' })).toEqual({
      campus: '',
    });
  });

  it('sends the four contact fields and the source as {Attribute, Value} pairs', () => {
    const body = buildPayload(
      cu,
      'tok',
      lead,
      { course: '', specialization: '', state: '', city: '' },
      '',
    );
    expect(body).toEqual({
      FirstName: 'Bret',
      LastName: 'Lee',
      EmailAddress: 'bret@x.co',
      Phone: '9876543210',
      Source: 'admissionshouse',
    });
    expect(JSON.stringify(withoutSecret(body))).not.toContain('tok');
    expect(wireBody(cu, body)).toEqual([
      { Attribute: 'FirstName', Value: 'Bret' },
      { Attribute: 'LastName', Value: 'Lee' },
      { Attribute: 'EmailAddress', Value: 'bret@x.co' },
      { Attribute: 'Phone', Value: '9876543210' },
      { Attribute: 'Source', Value: 'admissionshouse' },
    ]);
  });

  it('leaves out the last name for a one-word name', () => {
    const body = buildPayload(
      cu,
      'tok',
      { ...lead, name: 'Pushpendra' },
      { course: '', specialization: '', state: '', city: '' },
      '',
    );
    expect(body).not.toHaveProperty('LastName');
  });

  it('puts the token in the address only, and is not set up without it', () => {
    expect(cu.credentials({} as never).secret).toBeUndefined();
    const c = cu.credentials({ PARTNER_CU_TOKEN: 'abc-12345' } as never);
    expect(c.url).toBe(`${cu.defaultUrl}?token=abc-12345`);
  });

  it("reads LeadSquared's capitalised answers", () => {
    expect(readAnswer(200, '{"Status":"Success","Message":{"Id":"1"}}').ok).toBe(true);
    expect(readAnswer(200, '{"Status":"Error","ExceptionMessage":"Duplicate"}')).toEqual({
      ok: false,
      message: 'Duplicate',
    });
  });
});
